// Synthesizes (and SHA-256 caches) ElevenLabs narration clips for the flagship video.
// Uses informative narration settings per agent-video-editor voice guide:
//   stability: 0.55, similarity_boost: 0.80, style: 0.05
// Measures duration & integrated loudness (LUFS) per clip via ffmpeg ebur128.
//
// Usage:
//   node --env-file=.env.local scripts/flagship/synthesize-audio.mjs

import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { FLAGSHIP_CUES } from './cues.mjs';

const DEFAULT_FFMPEG = path.join(process.env.USERPROFILE || '', 'Downloads', 'DSA', 'ffmpeg.exe');
const FFMPEG = process.env.FFMPEG_PATH || (existsSync(DEFAULT_FFMPEG) ? DEFAULT_FFMPEG : 'ffmpeg');
if (FFMPEG !== 'ffmpeg' && !existsSync(FFMPEG)) throw new Error(`ffmpeg not found at ${FFMPEG}`);

const API_KEY = process.env.ELEVENLABS_API_KEY;
const VOICE_ID = process.env.ELEVENLABS_VOICE_ID || 'JBFqnCBsd6RMkjVDRZzb'; // George
const MODEL_ID = process.env.ELEVENLABS_MODEL_ID || 'eleven_v4';

const baseOut = path.resolve('storage/demo-videos/flagship');
const cacheDir = path.join(baseOut, '_elevenlabs_cache');
mkdirSync(cacheDir, { recursive: true });

function parseWavDurationMs(filePath) {
  const buf = readFileSync(filePath);
  const fmtIdx = buf.indexOf('fmt ');
  const dataIdx = buf.indexOf('data');
  if (fmtIdx < 0 || dataIdx < 0) throw new Error(`Invalid WAV: ${filePath}`);
  const byteRate = buf.readUInt32LE(fmtIdx + 16);
  const dataSize = buf.readUInt32LE(dataIdx + 4);
  return Math.round((dataSize / byteRate) * 1000);
}

function measureLufs(filePath) {
  const res = spawnSync(FFMPEG, ['-hide_banner', '-i', filePath, '-af', 'ebur128=peak=true', '-f', 'null', '-'], {
    stdio: ['ignore', 'ignore', 'pipe'],
    encoding: 'utf8',
  });
  const stderr = res.stderr || '';
  const m = [...stderr.matchAll(/I:\s+(-?\d+(?:\.\d+)?)\s+LUFS/g)];
  return m.length ? Number(m.at(-1)[1]) : null;
}

const totalChars = FLAGSHIP_CUES.reduce((s, c) => s + c.narration.length, 0);
console.log(`Flagship script: ${FLAGSHIP_CUES.length} cues, ${totalChars} characters total.`);

const manifest = [];
let apiCalls = 0;
let charsSent = 0;

for (const cue of FLAGSHIP_CUES) {
  const hash = createHash('sha256')
    .update(JSON.stringify({ voice: VOICE_ID, model: MODEL_ID, text: cue.narration }))
    .digest('hex')
    .slice(0, 12);
  const mp3Path = path.join(cacheDir, `${cue.id}-${hash}.mp3`);
  const wavPath = path.join(cacheDir, `${cue.id}-${hash}.wav`);

  if (!existsSync(mp3Path)) {
    if (!API_KEY) throw new Error('ELEVENLABS_API_KEY missing in .env.local');
    const url = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(VOICE_ID)}?output_format=mp3_44100_128`;
    const r = await fetch(url, {
      method: 'POST',
      headers: {
        'xi-api-key': API_KEY,
        'Content-Type': 'application/json',
        Accept: 'audio/mpeg',
      },
      body: JSON.stringify({
        text: cue.narration,
        model_id: MODEL_ID,
        voice_settings: {
          stability: 0.55,
          similarity_boost: 0.80,
          style: 0.05,
          use_speaker_boost: true,
        },
      }),
    });
    if (!r.ok) {
      const body = await r.text().catch(() => '');
      throw new Error(`ElevenLabs ${r.status} on ${cue.id}: ${body.slice(0, 300)}`);
    }
    const audio = Buffer.from(await r.arrayBuffer());
    writeFileSync(mp3Path, audio);
    apiCalls++;
    charsSent += cue.narration.length;
    console.log(`  [TTS] ${cue.id} (${cue.narration.length} chars, ${Math.round(audio.length / 1024)} KB)`);
  } else {
    console.log(`  [CACHE] ${cue.id}`);
  }

  if (!existsSync(wavPath)) {
    // Decode once to 48 kHz stereo PCM WAV for frame-locked assembly
    execFileSync(FFMPEG, ['-y', '-hide_banner', '-loglevel', 'error', '-i', mp3Path, '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le', wavPath]);
  }

  const audioMs = parseWavDurationMs(wavPath);
  const lufs = measureLufs(wavPath);
  manifest.push({ ...cue, hash, mp3Path, wavPath, audioMs, lufs });
}

const lufsValues = manifest.map((m) => m.lufs).filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
const medianLufs = lufsValues[Math.floor(lufsValues.length / 2)];
const outliers = manifest.filter((m) => Number.isFinite(m.lufs) && Math.abs(m.lufs - medianLufs) > 4);
const totalAudioSec = (manifest.reduce((s, m) => s + m.audioMs, 0) / 1000).toFixed(1);

writeFileSync(path.join(baseOut, 'audio-manifest.json'), JSON.stringify({
  voiceId: VOICE_ID,
  modelId: MODEL_ID,
  totalClips: manifest.length,
  totalAudioSec: Number(totalAudioSec),
  medianLufs,
  outliers: outliers.map((o) => ({ id: o.id, lufs: o.lufs })),
  cues: manifest,
}, null, 2));

console.log(`Done. API calls: ${apiCalls} (${charsSent} chars sent). Total narration: ${totalAudioSec}s. Median LUFS: ${medianLufs}. Outliers (>4 dB): ${outliers.length}`);
