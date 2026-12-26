// Frame-accurate scene assembler for `full-workflow-v2.mp4`:
//   - Measures true WebM duration via ffmpeg (eliminates wall-clock drift)
//   - Extracts ONLY each cue's clean visual segment (no dead login/setup gaps!)
//   - Locks ElevenLabs audio clip `i` to the EXACT start of video segment `i`
//   - Pads short segments cleanly with cloned last frame (`tpad`) so narration NEVER
//     spills into the next scene, and leaves readable multi-step segments at 1.0x
//   - Muxes H.264 yuv420p + AAC 128k + embedded English `mov_text` subtitles
//     (no `-shortest` hang!)
//
// Usage:
//   node scripts/assemble-demo.mjs

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const outDir = path.resolve('storage/demo-videos/full-workflow');
const manifestPath = path.join(outDir, 'timeline-v2.json');
const workDir = path.join(outDir, '_assemble_v2');
if (!existsSync(manifestPath)) throw new Error('Run scripts/full-demo-video-v2.mjs first.');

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
  throw new Error('Full ffmpeg (with libx264) not found.');
}

function getDurationMs(ffmpeg, filePath) {
  const r = spawnSync(ffmpeg, ['-i', filePath], { stdio: 'pipe' });
  const text = `${r.stdout?.toString() ?? ''}${r.stderr?.toString() ?? ''}`;
  const m = text.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  if (!m) throw new Error(`Could not determine duration of ${filePath}`);
  return Math.round((Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 1000);
}

function parseWav(filePath) {
  const buf = readFileSync(filePath);
  const fmtIdx = buf.indexOf('fmt ');
  const dataIdx = buf.indexOf('data');
  if (fmtIdx < 0 || dataIdx < 0) throw new Error(`Invalid WAV: ${filePath}`);
  const byteRate = buf.readUInt32LE(fmtIdx + 16);
  const dataSize = buf.readUInt32LE(dataIdx + 4);
  return { pcm: buf.subarray(dataIdx + 8, dataIdx + 8 + dataSize), durationMs: Math.round((dataSize / byteRate) * 1000) };
}

function writeWav(filePath, chunks, sampleRate = 44100, channels = 1, bitsPerSample = 16) {
  const data = Buffer.concat(chunks);
  const byteRate = sampleRate * channels * (bitsPerSample / 8);
  const blockAlign = channels * (bitsPerSample / 8);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  writeFileSync(filePath, Buffer.concat([header, data]));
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

const ffmpeg = findFullFfmpeg();
const { rawWebm, wallTotalMs, segments } = JSON.parse(readFileSync(manifestPath, 'utf8'));
const actualWebmMs = getDurationMs(ffmpeg, rawWebm);
const scale = actualWebmMs / wallTotalMs;
console.log(`WebM actual=${(actualWebmMs / 1000).toFixed(2)}s wall=${(wallTotalMs / 1000).toFixed(2)}s scale=${scale.toFixed(4)}`);

rmSync(workDir, { recursive: true, force: true });
mkdirSync(workDir, { recursive: true });

const sampleRate = 44100;
const bytesPerMs = (sampleRate * 2) / 1000;
const audioChunks = [];
const concatList = [];
const finalCues = [];
let outCursorMs = 0;

const GAP_BEFORE_AUDIO_MS = 250;
const TAIL_AFTER_AUDIO_MS = 450;

function cutClipFrom(srcFile, srcStartS, srcDurS, outPath, padEndMs = 0) {
  const vf = padEndMs > 50
    ? `tpad=stop_mode=clone:stop_duration=${(padEndMs / 1000).toFixed(3)},fps=25,format=yuv420p`
    : 'fps=25,format=yuv420p';
  const r = spawnSync(ffmpeg, [
    '-y', '-ss', Math.max(0, srcStartS).toFixed(3), '-t', Math.max(0.25, srcDurS).toFixed(3), '-i', srcFile,
    '-an', '-vf', vf,
    '-c:v', 'libx264', '-preset', 'fast', '-crf', '21', '-g', '25',
    outPath,
  ], { stdio: 'pipe' });
  if (r.status !== 0) throw new Error(`Failed cutting clip ${outPath}: ${r.stderr?.toString().slice(-400)}`);
  return getDurationMs(ffmpeg, outPath);
}

function cutClip(srcStartMs, srcEndMs, outPath, padEndMs = 0) {
  return cutClipFrom(rawWebm, Math.max(0, srcStartMs * scale) / 1000, Math.max(0.25, (srcEndMs - srcStartMs) * scale / 1000), outPath, padEndMs);
}

const fourEyesDir = path.join(outDir, '_raw_foureyes');
const fourEyesWebm = existsSync(fourEyesDir)
  ? readdirSync(fourEyesDir).filter((f) => f.endsWith('.webm')).sort().map((f) => path.join(fourEyesDir, f))[0] ?? null
  : null;

for (let i = 0; i < segments.length; i++) {
  const seg = segments[i];
  const wav = parseWav(seg.wavPath);
  // Trim the 3 accidental 75s locator-timeout waits down to their exact active visuals:
  let mainStartMs = seg.startMs;
  let mainEndMs = seg.endMs;
  let extra = seg.extraClip ? { ...seg.extraClip } : null;
  let thirdClip = null;
  if (seg.id === '15-evidence-reject' && extra && extra.endMs - extra.startMs > 20000) {
    // Clean 3-beat Scene 15: v1 rejected (5.7s) -> v2 replaced v1 (5.2s) -> live four-eyes guard (5.5s)!
    extra = { startMs: extra.startMs, endMs: extra.startMs + 5200 };
    if (fourEyesWebm) thirdClip = { file: fourEyesWebm, startS: 0.7, durS: 5.5 };
  }
  if (seg.id === '17-close-library' && mainEndMs - mainStartMs > 25000) {
    // First 11.2s = 8 green checks + Closed status; last 5.0s = /knowledge showing Draft badge
    mainEndMs = mainStartMs + 11200;
    extra = { startMs: seg.endMs - 26000, endMs: seg.endMs - 21000 };
  }
  if (seg.id === '19-audit-reopen' && extra && extra.endMs - extra.startMs > 20000) {
    // First 5.5s of extraClip = /knowledge showing Retired badge after reopening
    extra = { startMs: extra.startMs, endMs: extra.startMs + 5500 };
  }

  const mainDurMs = Math.max(250, Math.round((mainEndMs - mainStartMs) * scale));
  const extraDurMs = extra ? Math.max(250, Math.round((extra.endMs - extra.startMs) * scale)) : 0;
  const thirdDurMs = thirdClip ? Math.round(thirdClip.durS * 1000) : 0;
  const minVisualMs = GAP_BEFORE_AUDIO_MS + wav.durationMs + TAIL_AFTER_AUDIO_MS;
  const padMs = Math.max(0, minVisualMs - (mainDurMs + extraDurMs + thirdDurMs));

  const mainPath = path.join(workDir, `${String(i + 1).padStart(2, '0')}-${seg.id}.mp4`);
  const actualMainMs = cutClip(mainStartMs, mainEndMs, mainPath, !extra && !thirdClip ? padMs : 0);
  concatList.push(`file '${mainPath.replace(/'/g, "'\\''")}'`);

  let segTotalMs = actualMainMs;
  if (extra) {
    const extraPath = path.join(workDir, `${String(i + 1).padStart(2, '0')}-${seg.id}-extra.mp4`);
    segTotalMs += cutClip(extra.startMs, extra.endMs, extraPath, !thirdClip ? padMs : 0);
    concatList.push(`file '${extraPath.replace(/'/g, "'\\''")}'`);
  }
  if (thirdClip) {
    const thirdPath = path.join(workDir, `${String(i + 1).padStart(2, '0')}-${seg.id}-foureyes.mp4`);
    segTotalMs += cutClipFrom(thirdClip.file, thirdClip.startS, thirdClip.durS, thirdPath, padMs);
    concatList.push(`file '${thirdPath.replace(/'/g, "'\\''")}'`);
  }

  // Exact audio aligned strictly inside THIS scene's window!
  const audioStartMs = outCursorMs + GAP_BEFORE_AUDIO_MS;
  audioChunks.push(Buffer.alloc(Math.round(GAP_BEFORE_AUDIO_MS * bytesPerMs) & ~1));
  audioChunks.push(wav.pcm);
  const audioTailMs = Math.max(0, segTotalMs - GAP_BEFORE_AUDIO_MS - wav.durationMs);
  if (audioTailMs > 0) audioChunks.push(Buffer.alloc(Math.round(audioTailMs * bytesPerMs) & ~1));

  finalCues.push({
    id: seg.id,
    scene: seg.scene,
    role: seg.role,
    caption: seg.caption,
    narration: seg.narration,
    startMs: audioStartMs,
    endMs: audioStartMs + wav.durationMs,
    sceneStartMs: outCursorMs,
    sceneDurationMs: segTotalMs,
    paddedMs: padMs,
  });
  console.log(`[${seg.id}] scene=${(segTotalMs / 1000).toFixed(1)}s audio=${(wav.durationMs / 1000).toFixed(1)}s pad=${(padMs / 1000).toFixed(1)}s @${(outCursorMs / 1000).toFixed(1)}s`);
  outCursorMs += segTotalMs;
}

const concatFile = path.join(workDir, 'concat.txt');
writeFileSync(concatFile, concatList.join('\n'));
const mergedVideo = path.join(workDir, 'merged-video.mp4');
const catRes = spawnSync(ffmpeg, ['-y', '-f', 'concat', '-safe', '0', '-i', concatFile, '-c', 'copy', mergedVideo], { stdio: 'pipe' });
if (catRes.status !== 0) throw new Error(`Video concat failed: ${catRes.stderr?.toString().slice(-400)}`);

const voiceWav = path.join(outDir, 'full-workflow-v2-elevenlabs.wav');
writeWav(voiceWav, audioChunks);

const srtPath = path.join(outDir, 'full-workflow-v2.srt');
const vttPath = path.join(outDir, 'full-workflow-v2.vtt');
writeFileSync(srtPath, finalCues.map((c, i) => `${i + 1}\n${fmtSrt(c.startMs)} --> ${fmtSrt(c.endMs)}\n${c.narration}\n`).join('\n'));
writeFileSync(vttPath, 'WEBVTT\n\n' + finalCues.map((c) => `${fmtVtt(c.startMs)} --> ${fmtVtt(c.endMs)}\n${c.narration}\n`).join('\n'));
writeFileSync(path.join(outDir, 'timings-v2.json'), JSON.stringify({ totalMs: outCursorMs, cues: finalCues }, null, 2));

const finalMp4 = path.join(outDir, 'full-workflow-v2.mp4');
const muxRes = spawnSync(ffmpeg, [
  '-y', '-i', mergedVideo, '-i', voiceWav, '-i', srtPath,
  '-map', '0:v:0', '-map', '1:a:0', '-map', '2:s:0',
  '-c:v', 'copy', '-c:a', 'aac', '-b:a', '128k',
  '-c:s', 'mov_text', '-metadata:s:s:0', 'language=eng',
  '-movflags', '+faststart',
  finalMp4,
], { stdio: 'pipe' });
if (muxRes.status !== 0) throw new Error(`Final mux failed: ${muxRes.stderr?.toString().slice(-400)}`);

console.log('FINAL V2 VIDEO READY:', finalMp4, `(${(outCursorMs / 1000).toFixed(1)}s)`);
