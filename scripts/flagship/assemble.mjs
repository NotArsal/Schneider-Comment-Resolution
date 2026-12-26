// Assembles the flagship 1080p 30fps master video (`flagship-master.mp4`) from:
//   - Animated intro, 6 chapter cards, and outro card (`cards/*.mp4`)
//   - Recorded live chapter clips (`_raw_chapters/chX/*.webm`) trimmed by `chX-marks.json`
//   - ElevenLabs 48 kHz WAV narration clips (`audio-manifest.json`)
//
// Mastering specs (from agent-video-editor audio-and-sfx.md & graphics-and-text.md):
//   - 1920x1080 @ 30 fps, H.264 yuv420p, BT.709 color tags
//   - Audio 48 kHz stereo AAC, TWO-PASS loudnorm to -14 LUFS integrated / <= -1 dBTP peak
//   - Clean Netflix-style captions (<= 42 chars/line, <= 2 lines, .srt + .vtt + mov_text)
//   - NO `-shortest` flag (prevents ffmpeg 2026-06-01 mux deadlock!)
//   - Also outputs 5 standalone pillar cutdown MP4s + docs/flagship-demo-chapters.md
//
// Usage:
//   node scripts/flagship/assemble.mjs

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { CHAPTER_CARDS } from './cues.mjs';

const DEFAULT_FFMPEG = path.join(process.env.USERPROFILE || '', 'Downloads', 'DSA', 'ffmpeg.exe');
const FFMPEG = process.env.FFMPEG_PATH || (existsSync(DEFAULT_FFMPEG) ? DEFAULT_FFMPEG : 'ffmpeg');
if (FFMPEG !== 'ffmpeg' && !existsSync(FFMPEG)) throw new Error(`ffmpeg not found at ${FFMPEG}`);

const baseOut = path.resolve('storage/demo-videos/flagship');
const segDir = path.join(baseOut, '_segments');
const cardsDir = path.join(baseOut, 'cards');
rmSync(segDir, { recursive: true, force: true });
mkdirSync(segDir, { recursive: true });

const audioManifest = JSON.parse(readFileSync(path.join(baseOut, 'audio-manifest.json'), 'utf8'));
const cueById = new Map(audioManifest.cues.map((c) => [c.id, c]));

const CHAPTER_ORDER = ['ch1', 'ch2', 'ch3', 'ch4', 'ch5', 'ch6'];
const marksByChapter = new Map();
for (const ch of CHAPTER_ORDER) {
  marksByChapter.set(ch, JSON.parse(readFileSync(path.join(baseOut, `${ch}-marks.json`), 'utf8')));
}

function ff(args) {
  execFileSync(FFMPEG, ['-y', '-hide_banner', '-loglevel', 'error', ...args], { stdio: 'inherit' });
}

function probeDurationSec(filePath) {
  const res = spawnSync(FFMPEG, ['-hide_banner', '-i', filePath], { encoding: 'utf8' });
  const m = (res.stderr || '').match(/Duration:\s*(\d+):(\d+):(\d+\.\d+)/);
  if (!m) throw new Error(`Could not probe duration of ${filePath}`);
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

function makeSilentSegment(videoIn, durSec, outMp4) {
  ff([
    '-i', videoIn,
    '-f', 'lavfi', '-t', durSec.toFixed(3), '-i', 'anullsrc=r=48000:cl=stereo',
    '-vf', 'fps=30,scale=1920:1080:flags=lanczos,format=yuv420p',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '18',
    '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
    '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2',
    '-t', durSec.toFixed(3),
    outMp4,
  ]);
}

function makeNarratedCard(videoIn, wavIn, cardDurSec, outMp4, leadPadSec = 0.45) {
  ff([
    '-i', videoIn,
    '-i', wavIn,
    '-filter_complex',
    `[0:v]fps=30,scale=1920:1080:flags=lanczos,tpad=stop_mode=clone:stop_duration=20,format=yuv420p[v];` +
    `[1:a]adelay=${Math.round(leadPadSec * 1000)}|${Math.round(leadPadSec * 1000)},apad=whole_dur=${cardDurSec.toFixed(3)}[a]`,
    '-map', '[v]', '-map', '[a]',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '18',
    '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
    '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2',
    '-t', cardDurSec.toFixed(3),
    outMp4,
  ]);
}

function makeCueSegment(webmIn, startSec, clipDurSec, wavIn, outDurSec, outMp4, leadPadSec = 0.35) {
  // `-ss` and `-t` on INPUT side so `tpad` safely freezes final result frame if needed!
  ff([
    '-ss', Math.max(0, startSec).toFixed(3),
    '-t', Math.max(0.5, clipDurSec).toFixed(3),
    '-i', webmIn,
    '-i', wavIn,
    '-filter_complex',
    `[0:v]fps=30,scale=1920:1080:flags=lanczos,tpad=stop_mode=clone:stop_duration=25,format=yuv420p[v];` +
    `[1:a]adelay=${Math.round(leadPadSec * 1000)}|${Math.round(leadPadSec * 1000)},apad=whole_dur=${outDurSec.toFixed(3)}[a]`,
    '-map', '[v]', '-map', '[a]',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '18',
    '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
    '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2',
    '-t', outDurSec.toFixed(3),
    outMp4,
  ]);
}

// Wrap a caption into <= 42 chars/line, <= 2 lines per event (Netflix-style!)
function splitCaptionsForCue(text, startSec, audioDurSec) {
  const words = text.replace(/\s+/g, ' ').trim().split(' ');
  const chunks = [];
  let line1 = '';
  let line2 = '';
  const flush = () => {
    const t = line2 ? `${line1}\n${line2}` : line1;
    if (t.trim()) chunks.push(t.trim());
    line1 = '';
    line2 = '';
  };
  for (const w of words) {
    if (!line2 && (line1 ? `${line1} ${w}` : w).length <= 42) {
      line1 = line1 ? `${line1} ${w}` : w;
    } else if ((line2 ? `${line2} ${w}` : w).length <= 42) {
      line2 = line2 ? `${line2} ${w}` : w;
    } else {
      flush();
      line1 = w;
    }
  }
  flush();

  const totalChars = chunks.reduce((s, c) => s + c.replace(/\n/g, ' ').length, 0) || 1;
  const events = [];
  let cursor = startSec;
  for (let i = 0; i < chunks.length; i++) {
    const len = chunks[i].replace(/\n/g, ' ').length;
    const rawDur = (len / totalChars) * audioDurSec;
    const dur = Math.max(0.9, rawDur);
    const end = i === chunks.length - 1 ? startSec + audioDurSec + 0.35 : Math.min(startSec + audioDurSec, cursor + dur);
    events.push({ start: cursor, end: Math.max(cursor + 0.85, end), text: chunks[i] });
    cursor = end + 0.07; // >= 2 frames gap at 30 fps
  }
  return events;
}

const fmtSrt = (sec) => {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const f = ms % 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(f).padStart(3, '0')}`;
};
const fmtVtt = (sec) => fmtSrt(sec).replace(',', '.');
const fmtChapterTime = (sec) => {
  const s = Math.floor(sec);
  const m = Math.floor(s / 60);
  return `${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};

const timeline = [];
const allSegments = [];
const pillarSegments = { ch2: [], ch3: [], ch4: [], ch5: [], ch6: [] };
let clockSec = 0;
const srtEvents = [];

// 1. INTRO (card + narration 00-intro)
{
  const introMeta = cueById.get('00-intro');
  const durSec = Math.max(CHAPTER_CARDS.intro.durationMs / 1000, introMeta.audioMs / 1000 + 1.4);
  const outMp4 = path.join(segDir, '00-intro.mp4');
  console.log(`Building intro (${durSec.toFixed(1)}s)...`);
  makeNarratedCard(path.join(cardsDir, 'intro.mp4'), introMeta.wavPath, durSec, outMp4, 0.45);
  srtEvents.push(...splitCaptionsForCue(introMeta.captionText, clockSec + 0.45, introMeta.audioMs / 1000));
  timeline.push({ label: 'Overview & 5 Built Pillars', startSec: clockSec, chapter: 'intro' });
  allSegments.push(outMp4);
  clockSec += probeDurationSec(outMp4);
}

// 2. CHAPTERS 1-6 (3.2s animated card + trimmed live cue clips)
for (const ch of CHAPTER_ORDER) {
  const cardMeta = CHAPTER_CARDS[ch];
  const cardSeg = path.join(segDir, `${ch}-card.mp4`);
  const cardDur = cardMeta.durationMs / 1000;
  console.log(`Building ${ch} card (${cardDur.toFixed(1)}s)...`);
  makeSilentSegment(path.join(cardsDir, `${ch}.mp4`), cardDur, cardSeg);
  timeline.push({ label: `${cardMeta.num} · ${cardMeta.title}`, startSec: clockSec, chapter: ch });
  allSegments.push(cardSeg);
  if (pillarSegments[ch]) pillarSegments[ch].push(cardSeg);
  clockSec += probeDurationSec(cardSeg);

  const chMarks = marksByChapter.get(ch);
  for (const m of chMarks.marks) {
    const meta = cueById.get(m.id);
    const clipDurSec = (m.endMs - m.startMs) / 1000;
    const outDurSec = Math.max(clipDurSec, m.audioMs / 1000 + 0.95);
    const segMp4 = path.join(segDir, `${m.id}.mp4`);
    console.log(`  Cue ${m.id}: raw ${clipDurSec.toFixed(1)}s, audio ${(m.audioMs / 1000).toFixed(1)}s -> seg ${outDurSec.toFixed(1)}s`);
    makeCueSegment(chMarks.webmPath, m.startMs / 1000, clipDurSec, meta.wavPath, outDurSec, segMp4, 0.35);
    srtEvents.push(...splitCaptionsForCue(meta.captionText, clockSec + 0.35, m.audioMs / 1000));
    allSegments.push(segMp4);
    if (pillarSegments[ch]) pillarSegments[ch].push(segMp4);
    clockSec += probeDurationSec(segMp4);
  }
}

// 3. OUTRO (silent animated summary card after "Thank you for watching.")
{
  const durSec = CHAPTER_CARDS.outro.durationMs / 1000;
  const outMp4 = path.join(segDir, '20-outro.mp4');
  console.log(`Building outro card (${durSec.toFixed(1)}s)...`);
  makeSilentSegment(path.join(cardsDir, 'outro.mp4'), durSec, outMp4);
  timeline.push({ label: 'Summary & Next Milestone', startSec: clockSec, chapter: 'outro' });
  allSegments.push(outMp4);
  clockSec += probeDurationSec(outMp4);
}

// 4. Write SRT & VTT captions
const srtPath = path.join(baseOut, 'flagship-master.srt');
const vttPath = path.join(baseOut, 'flagship-master.vtt');
writeFileSync(srtPath, srtEvents.map((e, i) => `${i + 1}\n${fmtSrt(e.start)} --> ${fmtSrt(e.end)}\n${e.text}\n`).join('\n'), 'utf8');
writeFileSync(vttPath, 'WEBVTT\n\n' + srtEvents.map((e) => `${fmtVtt(e.start)} --> ${fmtVtt(e.end)}\n${e.text}\n`).join('\n'), 'utf8');

// 5. Concat master raw
const concatList = path.join(segDir, 'concat.txt');
writeFileSync(concatList, allSegments.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join('\n'), 'utf8');
const rawMaster = path.join(segDir, 'master-raw.mp4');
console.log(`Concatenating ${allSegments.length} segments...`);
ff(['-f', 'concat', '-safe', '0', '-i', concatList, '-c', 'copy', rawMaster]);

// 6. Two-pass loudnorm to -14 LUFS / <= -1 dBTP + embedded mov_text captions + faststart!
console.log('Measuring loudness (pass 1)...');
const pass1 = spawnSync(FFMPEG, ['-hide_banner', '-i', rawMaster, '-af', 'loudnorm=I=-14:TP=-1:LRA=11:print_format=json', '-f', 'null', '-'], {
  encoding: 'utf8',
});
const jsonMatch = (pass1.stderr || '').match(/\{\s*"input_i"[\s\S]*?\}/);
if (!jsonMatch) throw new Error('loudnorm pass 1 did not emit JSON measurement.');
const ln = JSON.parse(jsonMatch[0]);
console.log('Pass 1 measurement:', ln);

const masterOut = path.join(baseOut, 'flagship-master.mp4');
console.log('Mastering pass 2 (-14 LUFS, 48 kHz AAC, embedded English subtitles)...');
ff([
  '-i', rawMaster,
  '-i', srtPath,
  '-map', '0:v:0', '-map', '0:a:0', '-map', '1:0',
  '-c:v', 'copy',
  '-af', `loudnorm=I=-14:TP=-1:LRA=11:measured_I=${ln.input_i}:measured_TP=${ln.input_tp}:measured_LRA=${ln.input_lra}:measured_thresh=${ln.input_thresh}:offset=${ln.target_offset}:linear=true`,
  '-c:a', 'aac', '-b:a', '256k', '-ar', '48000', '-ac', '2',
  '-c:s', 'mov_text', '-metadata:s:s:0', 'language=eng',
  '-movflags', '+faststart',
  masterOut,
]);

// 7. Export 5 standalone per-pillar MP4 cutdowns (reusing exact mastered segments!)
const PILLAR_FILES = {
  ch2: 'pillar-1-revision-tracking.mp4',
  ch3: 'pillar-2-duplicate-detection.mp4',
  ch4: 'pillar-3-ai-response.mp4',
  ch5: 'pillar-4-workflow-approval.mp4',
  ch6: 'pillar-5-security-audit.mp4',
};
for (const [ch, fname] of Object.entries(PILLAR_FILES)) {
  const listPath = path.join(segDir, `${ch}-concat.txt`);
  writeFileSync(listPath, pillarSegments[ch].map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join('\n'), 'utf8');
  const rawP = path.join(segDir, `${ch}-raw.mp4`);
  ff(['-f', 'concat', '-safe', '0', '-i', listPath, '-c', 'copy', rawP]);
  ff(['-i', rawP, '-c:v', 'copy', '-af', 'loudnorm=I=-14:TP=-1:LRA=11', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-movflags', '+faststart', path.join(baseOut, fname)]);
  console.log(`Exported pillar clip: ${fname}`);
}

// 8. Verify final master loudness & write docs/flagship-demo-chapters.md
const verify = spawnSync(FFMPEG, ['-hide_banner', '-i', masterOut, '-af', 'ebur128=peak=true', '-f', 'null', '-'], { encoding: 'utf8' });
const vErr = verify.stderr || '';
const finalI = [...vErr.matchAll(/I:\s+(-?\d+(?:\.\d+)?)\s+LUFS/g)].at(-1)?.[1];
const finalPk = [...vErr.matchAll(/Peak:\s+(-?\d+(?:\.\d+)?)\s+dBFS/g)].at(-1)?.[1];
const finalDur = probeDurationSec(masterOut);

const chapterDoc = [
  '# Flagship Walkthrough — Chapter Index',
  '',
  `- **Master video:** \`storage/demo-videos/flagship/flagship-master.mp4\` (${finalDur.toFixed(1)}s, \`1920×1080\` @ \`30 fps\`, H.264 + 48 kHz AAC, embedded English subtitles)`,
  `- **Captions:** \`flagship-master.srt\` & \`flagship-master.vtt\``,
  `- **Measured loudness:** \`${finalI ?? 'N/A'} LUFS\` integrated / \`${finalPk ?? 'N/A'} dBFS\` peak`,
  '',
  '## Chapters (YouTube-style timestamps)',
  '',
  ...timeline.map((t) => `- \`${fmtChapterTime(t.startSec)}\` — ${t.label}`),
  '',
  '## Standalone Per-Pillar Clips',
  '',
  '- `pillar-1-revision-tracking.mp4` — Document Revision Tracking & Lineage',
  '- `pillar-2-duplicate-detection.mp4` — Duplicate & Related-Comment Identification',
  '- `pillar-3-ai-response.mp4` — Grounded AI Response Preparation (Offline Mode)',
  '- `pillar-4-workflow-approval.mp4` — Engineering Workflow, Four-Eyes & Closure',
  '- `pillar-5-security-audit.mp4` — Security, RLS, File Screening & SHA-256 Archive',
  '',
  '## Honest Mode Disclosure',
  '',
  '- Zero pre-seeded sample data (`FIRST_ADMIN_EMAIL` blank database `ecp_flagship_demo`, production build with `DEMO_PASSWORD=\'\'`).',
  '- AI runs in **offline mode** (live LLM gateway already wired for Amazon Bedrock, Groq, and Anthropic, awaiting provider approval).',
  '',
].join('\n');
mkdirSync(path.resolve('docs'), { recursive: true });
writeFileSync(path.resolve('docs/flagship-demo-chapters.md'), chapterDoc, 'utf8');

console.log(`\nMASTER READY: ${masterOut} (${fmtChapterTime(finalDur)} / ${finalDur.toFixed(1)}s, ${finalI} LUFS, peak ${finalPk} dBFS)`);
