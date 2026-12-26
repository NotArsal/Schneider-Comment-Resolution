// Syncs ElevenLabs voiceover files (manual MP3/WAV drop-in OR --elevenlabs API mode)
// onto the recorded master video with exact frame-accurate alignment.
//
// Usage:
//   1. Drop MP3/WAV files named <cue-id>.mp3 (e.g. 01-opening.mp3) into:
//      storage/demo-videos/elevenlabs-audio/
//      Then run: node scripts/mux-voiceover.mjs
//
//   2. Or use ElevenLabs eleven_v4 API directly (with SHA-256 cue caching):
//      node --env-file=.env.local scripts/mux-voiceover.mjs --elevenlabs

import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DEMO_CUES } from './demo-cues.mjs';

const outDir = path.resolve('storage/demo-videos');
const masterWebm = path.join(outDir, 'schneider-comment-platform-master.webm');
const timingsPath = path.join(outDir, 'timings.json');
const dropDir = path.join(outDir, 'elevenlabs-audio');
const cacheDir = path.join(outDir, '_elevenlabs_cache');
const workDir = path.join(outDir, '_mux_work');

function findFullFfmpeg() {
  const candidates = [
    process.env.FFMPEG_PATH,
    'ffmpeg',
    path.join(process.env.USERPROFILE || '', 'Downloads', 'DSA', 'ffmpeg.exe'),
  ].filter(Boolean);
  for (const bin of candidates) {
    const res = spawnSync(bin, ['-hide_banner', '-encoders'], { stdio: 'pipe' });
    if (res.status === 0 && res.stdout?.toString().includes('libx264')) return bin;
  }
  throw new Error('Full ffmpeg (with libx264 + aac) not found. Set FFMPEG_PATH.');
}

function parseWav(filePath) {
  const buf = readFileSync(filePath);
  const fmtIdx = buf.indexOf('fmt ');
  const dataIdx = buf.indexOf('data');
  if (fmtIdx < 0 || dataIdx < 0) throw new Error(`Invalid WAV: ${filePath}`);
  const channels = buf.readUInt16LE(fmtIdx + 10);
  const sampleRate = buf.readUInt32LE(fmtIdx + 12);
  const byteRate = buf.readUInt32LE(fmtIdx + 16);
  const bitsPerSample = buf.readUInt16LE(fmtIdx + 22);
  const dataSize = buf.readUInt32LE(dataIdx + 4);
  const pcm = buf.subarray(dataIdx + 8, dataIdx + 8 + dataSize);
  const durationMs = Math.round((dataSize / byteRate) * 1000);
  return { channels, sampleRate, byteRate, bitsPerSample, pcm, durationMs };
}

const fmtSrt = (ms) => {
  const s = Math.max(0, Math.floor(ms));
  const hh = String(Math.floor(s / 3600000)).padStart(2, '0');
  const mm = String(Math.floor((s % 3600000) / 60000)).padStart(2, '0');
  const ss = String(Math.floor((s % 60000) / 1000)).padStart(2, '0');
  const mmm = String(s % 1000).padStart(3, '0');
  return `${hh}:${mm}:${ss},${mmm}`;
};
const fmtVtt = (ms) => fmtSrt(ms).replace(',', '.');
const fmtClock = (ms) => {
  const s = Math.max(0, ms) / 1000;
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${(s % 60).toFixed(1).padStart(4, '0')}`;
};

async function fetchElevenLabs(cues, ffmpeg) {
  const apiKey = process.env.ELEVENLABS_API_KEY;
  if (!apiKey) throw new Error('ELEVENLABS_API_KEY is required when using --elevenlabs.');
  const voiceId = process.env.ELEVENLABS_VOICE_ID || 'JBFqnCBsd6RMkjVDRZzb';
  const modelId = process.env.ELEVENLABS_MODEL_ID || 'eleven_v4';
  mkdirSync(cacheDir, { recursive: true });

  const out = new Map();
  let calls = 0;
  for (const c of cues) {
    const hash = createHash('sha256').update(JSON.stringify({ voice: voiceId, model: modelId, text: c.narration })).digest('hex').slice(0, 12);
    const wavPath = path.join(cacheDir, `${c.id}-${hash}.wav`);
    const mp3Path = path.join(cacheDir, `${c.id}-${hash}.mp3`);
    if (!existsSync(wavPath)) {
      calls++;
      console.log(`Synthesizing [${c.id}] via ElevenLabs ${modelId}...`);
      const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}?output_format=mp3_44100_128`, {
        method: 'POST',
        headers: { 'xi-api-key': apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: c.narration, model_id: modelId, voice_settings: { stability: 0.5, similarity_boost: 0.78, style: 0.15 } }),
      });
      if (!res.ok) throw new Error(`ElevenLabs error (${res.status}): ${await res.text()}`);
      writeFileSync(mp3Path, Buffer.from(await res.arrayBuffer()));
      const r = spawnSync(ffmpeg, ['-y', '-i', mp3Path, '-ar', '44100', '-ac', '1', '-sample_fmt', 's16', wavPath], { stdio: 'pipe' });
      if (r.status !== 0) throw new Error(`ffmpeg decode failed for ${mp3Path}`);
    }
    out.set(c.id, parseWav(wavPath));
  }
  console.log(`ElevenLabs audio ready (${calls} API calls, ${cues.length - calls} cached).`);
  return out;
}

function loadDroppedAudio(cues, ffmpeg) {
  if (!existsSync(dropDir)) throw new Error(`Drop folder not found: ${dropDir}`);
  mkdirSync(workDir, { recursive: true });
  const out = new Map();
  for (const c of cues) {
    const src = ['.mp3', '.wav', '.m4a', '.ogg'].map((ext) => path.join(dropDir, `${c.id}${ext}`)).find((p) => existsSync(p));
    if (!src) throw new Error(`Missing audio file for cue "${c.id}" in ${dropDir} (expected ${c.id}.mp3 or ${c.id}.wav)`);
    const wavPath = path.join(workDir, `${c.id}.wav`);
    const r = spawnSync(ffmpeg, ['-y', '-i', src, '-ar', '44100', '-ac', '1', '-sample_fmt', 's16', wavPath], { stdio: 'pipe' });
    if (r.status !== 0) throw new Error(`Could not decode ${src}`);
    out.set(c.id, parseWav(wavPath));
  }
  return out;
}

if (!existsSync(masterWebm) || !existsSync(timingsPath)) {
  console.error('Run scripts/demo-video.mjs first so schneider-comment-platform-master.webm and timings.json exist.');
  process.exit(1);
}

const ffmpeg = findFullFfmpeg();
const useApi = process.argv.includes('--elevenlabs');
const timingsData = JSON.parse(readFileSync(timingsPath, 'utf8'));
const baseCues = timingsData.cues;

rmSync(workDir, { recursive: true, force: true });
mkdirSync(workDir, { recursive: true });

const audioMap = useApi ? await fetchElevenLabs(DEMO_CUES, ffmpeg) : loadDroppedAudio(DEMO_CUES, ffmpeg);

// Build timeline with automatic freeze-frame padding if any ElevenLabs clip exceeds its original slot
const segments = [];
let shiftMs = 0;
const finalCues = [];

for (let i = 0; i < baseCues.length; i++) {
  const c = baseCues[i];
  const origStart = c.syncedStartMs;
  const origEnd = i + 1 < baseCues.length ? baseCues[i + 1].syncedStartMs : timingsData.actualVideoMs;
  const origSlotMs = Math.max(500, origEnd - origStart);
  const newAudioMs = audioMap.get(c.id).durationMs;
  const neededMs = newAudioMs + 350;
  const padMs = Math.max(0, neededMs - origSlotMs);

  const finalStartMs = origStart + shiftMs;
  segments.push({ startMs: origStart, endMs: origEnd, padMs });
  finalCues.push({
    ...c,
    audioMs: newAudioMs,
    syncedStartMs: finalStartMs,
    syncedEndMs: finalStartMs + Math.max(origSlotMs, neededMs),
  });
  shiftMs += padMs;
}

const totalFinalMs = timingsData.actualVideoMs + shiftMs;

// Mix PCM WAV at finalStartMs offsets
const firstWav = [...audioMap.values()][0];
const { channels, sampleRate, byteRate, bitsPerSample } = firstWav;
const blockAlign = channels * (bitsPerSample / 8);
const totalBytes = Math.ceil((totalFinalMs / 1000) * byteRate);
const mix = Buffer.alloc(totalBytes - (totalBytes % blockAlign) + blockAlign);

for (const c of finalCues) {
  const w = audioMap.get(c.id);
  let byteOffset = Math.round((c.syncedStartMs / 1000) * byteRate);
  byteOffset -= byteOffset % blockAlign;
  for (let i = 0; i + 1 < w.pcm.length && byteOffset + i + 1 < mix.length; i += 2) {
    const val = mix.readInt16LE(byteOffset + i) + w.pcm.readInt16LE(i);
    mix.writeInt16LE(Math.max(-32768, Math.min(32767, val)), byteOffset + i);
  }
}

const finalWav = path.join(outDir, 'schneider-comment-platform-elevenlabs-voiceover.wav');
const hdr = Buffer.alloc(44);
hdr.write('RIFF', 0);
hdr.writeUInt32LE(36 + mix.length, 4);
hdr.write('WAVE', 8);
hdr.write('fmt ', 12);
hdr.writeUInt32LE(16, 16);
hdr.writeUInt16LE(1, 20);
hdr.writeUInt16LE(channels, 22);
hdr.writeUInt32LE(sampleRate, 24);
hdr.writeUInt32LE(byteRate, 28);
hdr.writeUInt16LE(blockAlign, 32);
hdr.writeUInt16LE(bitsPerSample, 34);
hdr.write('data', 36);
hdr.writeUInt32LE(mix.length, 40);
writeFileSync(finalWav, Buffer.concat([hdr, mix]));

// Build video filtergraph if any segment needs freeze-frame padding
const anyPad = segments.some((s) => s.padMs > 0);
let videoInputForMux = masterWebm;

if (anyPad) {
  console.log(`Extending ${segments.filter((s) => s.padMs > 0).length} scene slot(s) (+${(shiftMs / 1000).toFixed(1)}s total) for exact lip-tight sync...`);
  const segList = [];
  if (segments[0].startMs > 0) segList.push({ startMs: 0, endMs: segments[0].startMs, padMs: 0 });
  segList.push(...segments);

  const filterParts = [];
  const concatInputs = [];
  segList.forEach((s, idx) => {
    const st = (s.startMs / 1000).toFixed(3);
    const en = (s.endMs / 1000).toFixed(3);
    const pad = (s.padMs / 1000).toFixed(3);
    const padFilter = s.padMs > 0 ? `,tpad=stop_mode=clone:stop_duration=${pad}` : '';
    filterParts.push(`[0:v]trim=start=${st}:end=${en},setpts=PTS-STARTPTS${padFilter}[v${idx}]`);
    concatInputs.push(`[v${idx}]`);
  });
  filterParts.push(`${concatInputs.join('')}concat=n=${segList.length}:v=1:a=0[vout]`);
  const filterScript = path.join(workDir, 'filter.txt');
  writeFileSync(filterScript, filterParts.join(';\n'), 'utf8');

  const paddedMp4 = path.join(workDir, 'padded.mp4');
  const pRes = spawnSync(ffmpeg, ['-y', '-i', masterWebm, '-filter_complex_script', filterScript, '-map', '[vout]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', '-preset', 'fast', paddedMp4], { stdio: 'pipe' });
  if (pRes.status !== 0) throw new Error(`Video padding failed: ${pRes.stderr?.toString().slice(-500)}`);
  videoInputForMux = paddedMp4;
}

const fmtAss = (ms) => {
  const s = Math.max(0, Math.floor(ms));
  const h = Math.floor(s / 3600000);
  const mm = String(Math.floor((s % 3600000) / 60000)).padStart(2, '0');
  const ss = String(Math.floor((s % 60000) / 1000)).padStart(2, '0');
  const cs = String(Math.floor((s % 1000) / 10)).padStart(2, '0');
  return `${h}:${mm}:${ss}.${cs}`;
};

function splitCueIntoPhrases(text, startMs, audioMs, maxChars = 76) {
  const words = text.trim().split(/\s+/);
  const chunks = [];
  let cur = '';
  for (const w of words) {
    if (cur && (cur.length + 1 + w.length) > maxChars) {
      chunks.push(cur);
      cur = w;
    } else {
      cur = cur ? `${cur} ${w}` : w;
    }
  }
  if (cur) chunks.push(cur);

  const totalLen = chunks.reduce((n, c) => n + c.length, 0) || 1;
  let t = startMs;
  return chunks.map((chunk, idx) => {
    const dur = idx === chunks.length - 1
      ? Math.max(200, startMs + audioMs - t)
      : Math.round((chunk.length / totalLen) * audioMs);
    const item = { startMs: t, endMs: t + dur, text: chunk };
    t += dur;
    return item;
  });
}

const phraseSubs = finalCues.flatMap((c) => splitCueIntoPhrases(c.narration, c.syncedStartMs, c.audioMs));

const srtPath = path.join(outDir, 'schneider-comment-platform-demo.srt');
const vttPath = path.join(outDir, 'schneider-comment-platform-demo.vtt');
writeFileSync(srtPath, phraseSubs.map((t, i) => `${i + 1}\n${fmtSrt(t.startMs)} --> ${fmtSrt(t.endMs)}\n${t.text}\n`).join('\n'), 'utf8');
writeFileSync(vttPath, 'WEBVTT\n\n' + phraseSubs.map((t, i) => `${i + 1}\n${fmtVtt(t.startMs)} --> ${fmtVtt(t.endMs)}\n${t.text}\n`).join('\n'), 'utf8');

const assHeader = [
  '[Script Info]',
  'ScriptType: v4.00+',
  'PlayResX: 1440',
  'PlayResY: 900',
  'WrapStyle: 0',
  'ScaledBorderAndShadow: yes',
  '',
  '[V4+ Styles]',
  'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
  'Style: Default,Segoe UI,28,&H00FFFFFF,&H00FFFFFF,&H30081711,&H30081711,0,0,0,0,100,100,0,0,3,10,0,2,255,35,24,1',
  '',
  '[Events]',
  'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
].join('\n');
const assLines = phraseSubs.map((p) => `Dialogue: 0,${fmtAss(p.startMs)},${fmtAss(p.endMs)},Default,,0,0,0,,${p.text.replace(/[{}]/g, '')}`);
const assPath = path.join(workDir, 'subtitles.ass');
writeFileSync(assPath, `${assHeader}\n${assLines.join('\n')}\n`, 'utf8');

const burnSubtitles = process.env.DEMO_BURN_SUBS !== '0';
const finalMp4 = path.join(outDir, 'schneider-comment-platform-final.mp4');
const muxArgs = burnSubtitles
  ? [
      '-y',
      '-i', videoInputForMux,
      '-i', finalWav,
      '-map', '0:v:0',
      '-map', '1:a:0',
      '-vf', 'ass=subtitles.ass',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-preset', 'fast',
      '-c:a', 'aac', '-b:a', '192k',
      '-movflags', '+faststart',
      finalMp4,
    ]
  : [
      '-y',
      '-i', videoInputForMux,
      '-i', finalWav,
      '-i', srtPath,
      '-map', '0:v:0',
      '-map', '1:a:0',
      '-map', '2:s:0',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-preset', 'fast',
      '-c:a', 'aac', '-b:a', '192k',
      '-c:s', 'mov_text',
      '-movflags', '+faststart',
      finalMp4,
    ];
const muxRes = spawnSync(ffmpeg, muxArgs, { stdio: 'pipe', cwd: workDir });
if (muxRes.status !== 0) throw new Error(`Final MP4 mux failed: ${muxRes.stderr?.toString().slice(-500)}`);

const syncMd = [
  '# Time-Synced Voiceover Script (ElevenLabs Final)',
  '',
  `Synchronized to the final video (**${fmtClock(totalFinalMs)}** total duration).`,
  '',
  '- **Final Shareable MP4**: `storage/demo-videos/schneider-comment-platform-final.mp4`',
  '- **Subtitle Tracks**: `storage/demo-videos/schneider-comment-platform-demo.srt` and `.vtt`',
  '',
  '| # | Cue ID | Timecode (Video) | Audio Len | Scene & User | ElevenLabs Voiceover Text |',
  '|---|---|---|---|---|---|',
  ...finalCues.map((t, i) => `| ${i + 1} | \`${t.id}\` | \`${fmtClock(t.syncedStartMs)} → ${fmtClock(t.syncedStartMs + t.audioMs)}\` | ${(t.audioMs / 1000).toFixed(1)}s | **${t.scene}** — ${t.role} | ${t.narration.replace(/\|/g, '\\|')} |`),
  '',
].join('\n');
writeFileSync(path.resolve('docs/demo-voiceover-sync.md'), syncMd, 'utf8');
rmSync(workDir, { recursive: true, force: true });
console.log(`\nDone! Shareable final video ready: ${finalMp4}`);
