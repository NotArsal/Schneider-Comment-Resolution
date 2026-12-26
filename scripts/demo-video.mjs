// Continuous end-to-end demonstration video recorder with spotlight highlights,
// live commented PDF import ("Schneider Electric Feedback Project_Commented (1).pdf"),
// ElevenLabs eleven_v4 API integration (with SHA-256 cue caching), and Windows TTS fallback.
//
// Usage:
//   node --env-file=.env.local scripts/demo-video.mjs
//
// Optional environment variables:
//   DEMO_URL=http://127.0.0.1:3000            Target app URL
//   DEMO_PACE=1.0                             Extra pause multiplier
//   DEMO_OVERLAY=compact                      compact | full | 0
//   DEMO_HEADLESS=1                           1 = headless (default), 0 = watch Chromium live
//   DEMO_VOICEOVER=1                          1 = synthesize & mux synced voiceover (default), 0 = off
//   ELEVENLABS_API_KEY=...                    If set, uses ElevenLabs eleven_v4 API with cue caching
//   ELEVENLABS_VOICE_ID=...                   Voice ID (default: JBFqnCBsd6RMkjVDRZzb - George)
//   ELEVENLABS_MODEL_ID=eleven_v4             ElevenLabs model ID
//   DEMO_VOICE="Microsoft Zira Desktop"       Fallback Windows SAPI voice name
//   DEMO_VOICE_RATE=1                         Fallback Windows SAPI speech rate (-10 to 10)
//   FFMPEG_PATH=...                           Path to full ffmpeg binary (H.264/AAC/Opus)

import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DEMO_CUES } from './demo-cues.mjs';

const BASE_URL = (process.env.DEMO_URL || 'http://127.0.0.1:3000').replace(/\/$/, '');
const PACE = Math.max(0.3, Number(process.env.DEMO_PACE || '1.0'));
const OVERLAY_MODE = (process.env.DEMO_OVERLAY || 'compact').toLowerCase();
const HEADLESS = process.env.DEMO_HEADLESS !== '0';
const VOICEOVER = process.env.DEMO_VOICEOVER !== '0';
const ELEVENLABS_API_KEY = process.env.ELEVENLABS_API_KEY || '';
const ELEVENLABS_VOICE_ID = process.env.ELEVENLABS_VOICE_ID || 'JBFqnCBsd6RMkjVDRZzb';
const ELEVENLABS_MODEL_ID = process.env.ELEVENLABS_MODEL_ID || 'eleven_v4';
const VOICE_NAME = process.env.DEMO_VOICE || 'Microsoft Zira Desktop';
const VOICE_RATE = Number.isFinite(Number(process.env.DEMO_VOICE_RATE)) ? Number(process.env.DEMO_VOICE_RATE) : 1;
const DEMO_PASSWORD = process.env.DEMO_PASSWORD;

if (!DEMO_PASSWORD) {
  console.error('DEMO_PASSWORD must be set (run with: node --env-file=.env.local scripts/demo-video.mjs).');
  process.exit(1);
}

async function loadPlaywright() {
  try {
    return await import('playwright');
  } catch {
    const candidates = [
      process.env.PLAYWRIGHT_MODULE_PATH,
      path.join(process.env.APPDATA || '', 'npm', 'node_modules', '@playwright', 'mcp', 'node_modules', 'playwright', 'index.mjs'),
      path.join(process.env.APPDATA || '', 'npm', 'node_modules', 'playwright', 'index.mjs'),
    ].filter(Boolean);
    for (const p of candidates) {
      if (existsSync(p)) return await import(pathToFileURL(p).href);
    }
    throw new Error('Could not locate Playwright. Install playwright or set PLAYWRIGHT_MODULE_PATH.');
  }
}

function findChromiumExecutable() {
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  const msPw = path.join(process.env.LOCALAPPDATA || '', 'ms-playwright');
  if (!existsSync(msPw)) return undefined;
  const dirs = readdirSync(msPw).filter((d) => d.startsWith('chromium-')).sort().reverse();
  for (const d of dirs) {
    const exe = path.join(msPw, d, 'chrome-win64', 'chrome.exe');
    if (existsSync(exe)) return exe;
  }
  return undefined;
}

export function findFullFfmpeg() {
  const candidates = [
    process.env.FFMPEG_PATH,
    'ffmpeg',
    path.join(process.env.USERPROFILE || '', 'Downloads', 'DSA', 'ffmpeg.exe'),
  ].filter(Boolean);
  for (const bin of candidates) {
    const res = spawnSync(bin, ['-hide_banner', '-encoders'], { stdio: 'pipe' });
    if (res.status === 0 && res.stdout?.toString().includes('libx264')) return bin;
  }
  return null;
}

function findAnyFfmpeg() {
  const full = findFullFfmpeg();
  if (full) return full;
  const msPw = path.join(process.env.LOCALAPPDATA || '', 'ms-playwright');
  if (existsSync(msPw)) {
    for (const dir of ['ffmpeg-1013', 'ffmpeg-1011']) {
      const exe = path.join(msPw, dir, 'ffmpeg-win64.exe');
      if (existsSync(exe)) return exe;
    }
  }
  return null;
}

function parseWav(filePath) {
  const buf = readFileSync(filePath);
  const fmtIdx = buf.indexOf('fmt ');
  const dataIdx = buf.indexOf('data');
  if (fmtIdx < 0 || dataIdx < 0) throw new Error(`Invalid WAV file: ${filePath}`);
  const channels = buf.readUInt16LE(fmtIdx + 10);
  const sampleRate = buf.readUInt32LE(fmtIdx + 12);
  const byteRate = buf.readUInt32LE(fmtIdx + 16);
  const bitsPerSample = buf.readUInt16LE(fmtIdx + 22);
  const dataSize = buf.readUInt32LE(dataIdx + 4);
  const pcm = buf.subarray(dataIdx + 8, dataIdx + 8 + dataSize);
  const durationMs = Math.round((dataSize / byteRate) * 1000);
  return { channels, sampleRate, byteRate, bitsPerSample, pcm, durationMs };
}

async function synthesizeElevenLabsCues(cues, cacheDir, fullFfmpeg) {
  if (!fullFfmpeg) throw new Error('Full ffmpeg is required to decode ElevenLabs MP3 audio into PCM WAV.');
  mkdirSync(cacheDir, { recursive: true });
  const meta = new Map();
  let apiCalls = 0;

  for (const c of cues) {
    const hash = createHash('sha256')
      .update(JSON.stringify({ voice: ELEVENLABS_VOICE_ID, model: ELEVENLABS_MODEL_ID, text: c.narration }))
      .digest('hex')
      .slice(0, 12);
    const wavPath = path.join(cacheDir, `${c.id}-${hash}.wav`);
    const mp3Path = path.join(cacheDir, `${c.id}-${hash}.mp3`);

    if (!existsSync(wavPath)) {
      apiCalls++;
      console.log(`Calling ElevenLabs ${ELEVENLABS_MODEL_ID} for ${c.id} (${c.narration.length} chars)...`);
      const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${ELEVENLABS_VOICE_ID}?output_format=mp3_44100_128`, {
        method: 'POST',
        headers: {
          'xi-api-key': ELEVENLABS_API_KEY,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          text: c.narration,
          model_id: ELEVENLABS_MODEL_ID,
          voice_settings: { stability: 0.5, similarity_boost: 0.78, style: 0.15 },
        }),
      });
      if (!res.ok) {
        throw new Error(`ElevenLabs API error (${res.status}) on ${c.id}: ${await res.text()}`);
      }
      writeFileSync(mp3Path, Buffer.from(await res.arrayBuffer()));
      const conv = spawnSync(fullFfmpeg, ['-y', '-i', mp3Path, '-ar', '44100', '-ac', '1', '-sample_fmt', 's16', wavPath], { stdio: 'pipe' });
      if (conv.status !== 0) throw new Error(`ffmpeg decode failed for ${mp3Path}`);
    }
    meta.set(c.id, { wavPath, ...parseWav(wavPath) });
  }
  console.log(`ElevenLabs ready (${apiCalls} API calls made, ${cues.length - apiCalls} loaded from cache).`);
  return meta;
}

function synthesizeWindowsCues(cues, ttsDir) {
  mkdirSync(ttsDir, { recursive: true });
  const manifestPath = path.join(ttsDir, 'tts-manifest.json');
  const manifest = cues.map((c) => ({
    id: c.id,
    text: c.narration,
    out: path.join(ttsDir, `${c.id}.wav`),
  }));
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

  const psScriptPath = path.join(ttsDir, 'synthesize.ps1');
  const psScript = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
$voices = $synth.GetInstalledVoices() | ForEach-Object { $_.VoiceInfo.Name }
if ($voices -contains '${VOICE_NAME.replace(/'/g, "''")}') {
  $synth.SelectVoice('${VOICE_NAME.replace(/'/g, "''")}')
}
$synth.Rate = ${VOICE_RATE}
$items = Get-Content -Raw -Encoding UTF8 '${manifestPath.replace(/'/g, "''")}' | ConvertFrom-Json
foreach ($item in $items) {
  $synth.SetOutputToWaveFile($item.out)
  $synth.Speak($item.text)
}
$synth.SetOutputToNull()
$synth.Dispose()
`;
  writeFileSync(psScriptPath, psScript, 'utf8');
  console.log(`Synthesizing ${cues.length} preview voiceover cues (${VOICE_NAME}, rate ${VOICE_RATE})...`);
  const res = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psScriptPath], { stdio: 'pipe' });
  if (res.status !== 0) {
    throw new Error(`TTS synthesis failed: ${res.stderr?.toString() || res.stdout?.toString()}`);
  }

  const meta = new Map();
  for (const item of manifest) meta.set(item.id, { wavPath: item.out, ...parseWav(item.out) });
  return meta;
}

function mixVoiceoverWav(timings, wavMeta, totalDurationMs, outWavPath) {
  const first = [...wavMeta.values()][0];
  const { channels, sampleRate, byteRate, bitsPerSample } = first;
  const blockAlign = channels * (bitsPerSample / 8);
  const totalBytes = Math.ceil((totalDurationMs / 1000) * byteRate);
  const alignedBytes = totalBytes - (totalBytes % blockAlign) + blockAlign;
  const mix = Buffer.alloc(alignedBytes);

  for (const t of timings) {
    const w = wavMeta.get(t.id);
    if (!w) continue;
    let byteOffset = Math.round((t.syncedStartMs / 1000) * byteRate);
    byteOffset -= byteOffset % blockAlign;
    for (let i = 0; i + 1 < w.pcm.length && byteOffset + i + 1 < mix.length; i += 2) {
      const mixed = mix.readInt16LE(byteOffset + i) + w.pcm.readInt16LE(i);
      mix.writeInt16LE(Math.max(-32768, Math.min(32767, mixed)), byteOffset + i);
    }
  }

  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + mix.length, 4);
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
  header.writeUInt32LE(mix.length, 40);
  writeFileSync(outWavPath, Buffer.concat([header, mix]));
}

function getMediaDurationMs(ffmpegBin, filePath) {
  if (!ffmpegBin) return null;
  const res = spawnSync(ffmpegBin, ['-i', filePath], { stdio: 'pipe' });
  const text = (res.stderr?.toString() || '') + (res.stdout?.toString() || '');
  const m = text.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  if (!m) return null;
  return Math.round((Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 1000);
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
  const mm = String(Math.floor(s / 60)).padStart(2, '0');
  const ss = (s % 60).toFixed(1).padStart(4, '0');
  return `${mm}:${ss}`;
};

function buildSamplePdf() {
  const lines = [
    'Schneider Electric - Harbor Substation Extension (NG-SUB-02)',
    'Fault Level Verification Summary - 33 kV Switchgear Busbar',
    'Calculated three-phase symmetrical fault current: 36.4 kA',
    'Specified short-time withstand rating (EL-SPE-010 Cl. 4.1): 40 kA for 1 s',
    'Result: Bus Section A & Bus Section B rated 40 kA / 1 s. Compliant.',
  ];
  const esc = (s) => s.replace(/([\\()])/g, '\\$1');
  const stream = ['BT /F1 12 Tf 16 TL 50 770 Td', ...lines.map((l) => `(${esc(l)}) Tj T*`), 'ET'].join('\n');
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [5 0 R] /Count 1 >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents 4 0 R >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objs.map((body, i) => {
    const pos = pdf.length;
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return pos;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) pdf += `${String(off).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(pdf, 'latin1');
}

const outDir = path.resolve('storage/demo-videos');
const rawDir = path.join(outDir, '_raw');
const ttsDir = path.join(outDir, '_tts');
const cacheDir = path.join(outDir, '_elevenlabs_cache');
mkdirSync(outDir, { recursive: true });
rmSync(rawDir, { recursive: true, force: true });
rmSync(ttsDir, { recursive: true, force: true });
mkdirSync(rawDir, { recursive: true });

const samplePdfPath = path.join(outDir, 'demo-fault-calculation.pdf');
writeFileSync(samplePdfPath, buildSamplePdf());

const fullCommentedPdf = path.resolve('Schneider Electric Feedback Project_Commented (1).pdf');
const excerptCommentedPdf = path.join(outDir, 'Schneider_Feedback_Commented_Excerpt.pdf');
if (!existsSync(fullCommentedPdf)) throw new Error(`Missing required PDF: ${fullCommentedPdf}`);
if (!existsSync(excerptCommentedPdf)) throw new Error(`Missing excerpt PDF: ${excerptCommentedPdf}`);

const fullFfmpeg = findFullFfmpeg();
const anyFfmpeg = findAnyFfmpeg();
const cueMap = new Map(DEMO_CUES.map((c) => [c.id, c]));
const wavMeta = !VOICEOVER
  ? new Map()
  : ELEVENLABS_API_KEY
    ? await synthesizeElevenLabsCues(DEMO_CUES, cacheDir, fullFfmpeg)
    : synthesizeWindowsCues(DEMO_CUES, ttsDir);

const { chromium } = await loadPlaywright();
const executablePath = findChromiumExecutable();
const browser = await chromium.launch({ headless: HEADLESS, ...(executablePath ? { executablePath } : {}) });
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  recordVideo: { dir: rawDir, size: { width: 1440, height: 900 } },
});

await context.addInitScript((overlayMode) => {
  window.__demoHudState = window.__demoHudState || { scene: '', role: '', caption: '' };
  window.__spotRect = null;

  const mount = () => {
    if (!document.body) return;
    if (overlayMode !== '0' && !document.getElementById('demo-hud-root')) {
      const root = document.createElement('div');
      root.id = 'demo-hud-root';
      if (overlayMode === 'full') {
        root.style.cssText = 'position:fixed;right:18px;bottom:16px;max-width:640px;background:rgba(13,34,26,0.92);color:#f4f8f5;border:1px solid rgba(61,205,88,0.65);border-left:5px solid #3dcd58;border-radius:6px;padding:10px 16px;font-family:"Segoe UI",system-ui,sans-serif;font-size:13px;line-height:1.4;box-shadow:0 10px 28px rgba(0,0,0,0.28);z-index:2147483647;pointer-events:none;';
        root.innerHTML = '<div style="display:flex;align-items:center;gap:8px;margin-bottom:4px"><span id="demo-hud-scene" style="background:#3dcd58;color:#082016;font-weight:700;font-size:11px;padding:1px 7px;border-radius:999px"></span><span id="demo-hud-role" style="color:#9fe8ae;font-weight:600;font-size:12px"></span></div><div id="demo-hud-caption"></div>';
      } else {
        // Sleek compact chapter pill anchored in bottom-left sidebar margin so workspace content is unobstructed
        root.style.cssText = 'position:fixed;left:12px;bottom:10px;max-width:204px;background:rgba(8,23,17,0.94);color:#eef5f0;border:1px solid rgba(61,205,88,0.6);border-left:4px solid #3dcd58;border-radius:4px;padding:6px 10px;font-family:"Segoe UI",system-ui,sans-serif;font-size:11.5px;line-height:1.3;box-shadow:0 6px 18px rgba(0,0,0,0.28);z-index:2147483647;pointer-events:none;';
        root.innerHTML = '<div style="display:flex;align-items:center;gap:6px;margin-bottom:2px"><span id="demo-hud-scene" style="background:#3dcd58;color:#082016;font-weight:700;font-size:10px;padding:0px 6px;border-radius:999px"></span></div><div id="demo-hud-role" style="color:#9fe8ae;font-weight:600;font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis"></div><div id="demo-hud-caption" style="color:#dce8e1;font-size:10.5px;margin-top:2px"></div>';
      }
      document.body.appendChild(root);
    }
    if (!document.getElementById('demo-spot-ring')) {
      const ring = document.createElement('div');
      ring.id = 'demo-spot-ring';
      ring.style.cssText = 'position:fixed;display:none;border:3px solid #3dcd58;border-radius:6px;box-shadow:0 0 0 6px rgba(61,205,88,0.24);z-index:2147483646;pointer-events:none;transition:all 120ms ease;';
      document.body.appendChild(ring);
    }
    if (window.__renderDemoHud) window.__renderDemoHud();
  };

  window.__renderDemoHud = (s) => {
    if (s) window.__demoHudState = s;
    const st = window.__demoHudState;
    const el = document.getElementById('demo-hud-root');
    if (!el) return;
    el.style.display = st.caption ? 'block' : 'none';
    document.getElementById('demo-hud-scene').textContent = st.scene || '';
    document.getElementById('demo-hud-role').textContent = st.role || '';
    document.getElementById('demo-hud-caption').textContent = st.caption || '';
  };

  window.__setSpot = (rect) => {
    const ring = document.getElementById('demo-spot-ring');
    if (!ring) return;
    if (!rect) { ring.style.display = 'none'; return; }
    ring.style.display = 'block';
    ring.style.left = `${Math.max(2, rect.x - 4)}px`;
    ring.style.top = `${Math.max(2, rect.y - 4)}px`;
    ring.style.width = `${rect.width + 8}px`;
    ring.style.height = `${rect.height + 8}px`;
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
  new MutationObserver(() => mount()).observe(document.documentElement, { childList: true, subtree: true });
}, OVERLAY_MODE);

const page = await context.newPage();
const recordingStartMs = Date.now();
page.setDefaultTimeout(20000);

const pause = (ms) => page.waitForTimeout(Math.round(ms * PACE));
let hudState = { scene: 'Intro', role: 'Sign In', caption: '' };
const timings = [];
let activeCue = null;

async function reapplyHud() {
  if (OVERLAY_MODE === '0') return;
  await page.evaluate((s) => {
    window.__demoHudState = s;
    if (window.__renderDemoHud) window.__renderDemoHud(s);
  }, hudState).catch(() => {});
}

async function spot(locator, holdMs = 550) {
  await locator.scrollIntoViewIfNeeded();
  await pause(180);
  const box = await locator.boundingBox().catch(() => null);
  if (box) {
    await page.evaluate((r) => window.__setSpot && window.__setSpot(r), box).catch(() => {});
    await pause(holdMs);
    await page.evaluate(() => window.__setSpot && window.__setSpot(null)).catch(() => {});
  }
}

async function beginCue(id) {
  if (activeCue) await endCue();
  const cue = cueMap.get(id);
  if (!cue) throw new Error(`Unknown cue id: ${id}`);
  const audioMs = wavMeta.get(id)?.durationMs ?? 3500;
  const now = Date.now();
  activeCue = {
    id: cue.id,
    scene: cue.scene,
    role: cue.role,
    caption: cue.caption,
    narration: cue.narration,
    startWallMs: now,
    startMs: now - recordingStartMs,
    audioMs,
  };
  hudState = { scene: cue.scene, role: cue.role, caption: cue.caption };
  await reapplyHud();
  console.log(`[${cue.scene}] (${cue.role}) [${fmtClock(activeCue.startMs)} | ${(audioMs / 1000).toFixed(1)}s] ${cue.caption}`);
}

async function endCue(extraTailMs = 550) {
  if (!activeCue) return;
  const minEndWall = activeCue.startWallMs + activeCue.audioMs + Math.round(extraTailMs * PACE);
  const remaining = minEndWall - Date.now();
  if (remaining > 0) await page.waitForTimeout(remaining);
  activeCue.endMs = Date.now() - recordingStartMs;
  timings.push({
    id: activeCue.id,
    scene: activeCue.scene,
    role: activeCue.role,
    caption: activeCue.caption,
    narration: activeCue.narration,
    startMs: activeCue.startMs,
    endMs: activeCue.endMs,
    audioMs: activeCue.audioMs,
  });
  activeCue = null;
}

async function smoothScroll(y) {
  await page.evaluate((top) => window.scrollTo({ top, behavior: 'smooth' }), y);
  await pause(700);
}

async function signInButton(buttonLabel, expectedUrlPattern = /\/($|system)/) {
  await page.goto(`${BASE_URL}/login`, { waitUntil: 'networkidle' });
  await reapplyHud();
  const btn = page.getByRole('button', { name: buttonLabel, exact: true });
  await spot(btn, 450);
  await Promise.all([
    page.waitForURL(expectedUrlPattern, { timeout: 15000 }),
    btn.click(),
  ]);
  await page.waitForLoadState('networkidle');
  await reapplyHud();
  await pause(500);
}

async function signInWithPassword(email, password, expectedUrlPattern = /\/($|system)/) {
  await page.goto(`${BASE_URL}/login`, { waitUntil: 'networkidle' });
  await reapplyHud();
  await page.locator('input[name="email"]').fill(email);
  await page.locator('input[name="password"]').fill(password);
  const btn = page.getByRole('button', { name: 'Sign in', exact: true });
  await spot(btn, 400);
  await Promise.all([
    page.waitForURL(expectedUrlPattern, { timeout: 15000 }),
    btn.click(),
  ]);
  await page.waitForLoadState('networkidle');
  await reapplyHud();
  await pause(500);
}

async function signOut() {
  const btn = page.getByRole('button', { name: 'Sign out', exact: true });
  await btn.scrollIntoViewIfNeeded();
  await Promise.all([
    page.waitForURL(/\/login/, { timeout: 15000 }),
    btn.click(),
  ]);
  await page.waitForLoadState('networkidle');
  await reapplyHud();
  await pause(350);
}

async function selectOptionMatching(selectLocator, pattern) {
  const value = await selectLocator.evaluate((el, pat) => {
    const re = new RegExp(pat);
    const opt = [...el.options].find((o) => re.test(o.textContent || ''));
    return opt ? opt.value : '';
  }, pattern.source);
  if (!value) throw new Error(`Option matching ${pattern} not found.`);
  await selectLocator.selectOption(value);
}

const futureDate = (days) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const uniqueRunTag = `Bay ${Math.floor(10 + (Date.now() % 89))}`;
let recordingWallMs = 0;

try {
  // =========================================================================
  // SCENE 1: Opening, PM Dashboard & Project Setup (pm@demo.test)
  // =========================================================================
  await page.goto(`${BASE_URL}/login`, { waitUntil: 'networkidle' });
  await beginCue('01-opening');
  await pause(1200);
  await endCue();

  await beginCue('02-pm-work');
  await signInButton('Project manager');
  await smoothScroll(380);
  const aiPanel = page.locator('section.panel', { hasText: 'AI suggestions' }).first();
  if (await aiPanel.isVisible().catch(() => false)) await spot(aiPanel, 1200);
  await endCue();

  await beginCue('03-pm-project');
  await page.getByRole('link', { name: 'Projects', exact: true }).click();
  await page.waitForURL(/\/projects$/);
  await page.waitForLoadState('networkidle');
  await reapplyHud();
  await spot(page.getByRole('link', { name: 'NG-SUB-02' }), 500);
  await page.getByRole('link', { name: 'NG-SUB-02' }).click();
  await page.waitForURL(/\/projects\/\d+$/);
  await page.waitForLoadState('networkidle');
  await reapplyHud();
  await page.getByRole('link', { name: 'Documents and revisions' }).click();
  await page.waitForURL(/tab=documents/);
  await page.waitForLoadState('networkidle');
  await reapplyHud();
  await smoothScroll(650);
  const inUseTag = page.locator('.tag.good', { hasText: 'In use' }).first();
  if (await inUseTag.isVisible().catch(() => false)) await spot(inUseTag, 1100);
  await page.getByRole('link', { name: 'Reports' }).click();
  await page.waitForURL(/tab=report/);
  await page.waitForLoadState('networkidle');
  await reapplyHud();
  await endCue();

  // =========================================================================
  // SCENE 2: Live PDF Comment Ingestion ("Schneider Electric Feedback Project_Commented (1).pdf")
  // =========================================================================
  await beginCue('04-pdf-guardrail');
  await page.goto(`${BASE_URL}/comments/import`, { waitUntil: 'networkidle' });
  await reapplyHud();
  const importForm = page.locator('#main-content form.panel');
  await selectOptionMatching(importForm.locator('select').nth(0), /^NG-SUB-02,/);
  await importForm.locator('input[type="file"]').setInputFiles(fullCommentedPdf);
  await selectOptionMatching(importForm.locator('select').nth(1), /NG-SUB-02-IC-PHI-003 Rev A/);
  await importForm.locator('select').nth(2).selectOption('Instrumentation & Control');
  await spot(importForm.getByRole('button', { name: 'Check file' }), 450);
  await importForm.getByRole('button', { name: 'Check file' }).click();
  const sizeAlert = importForm.locator('p.alert[role="alert"]');
  await sizeAlert.waitFor({ state: 'visible', timeout: 15000 });
  await spot(sizeAlert, 1500);
  await endCue();

  await beginCue('05-pdf-import');
  await importForm.locator('input[type="file"]').setInputFiles(excerptCommentedPdf);
  await selectOptionMatching(importForm.locator('select').nth(1), /NG-SUB-02-IC-PHI-003 Rev A/);
  await importForm.locator('select').nth(2).selectOption('Instrumentation & Control');
  await importForm.getByRole('button', { name: 'Check file' }).click();
  await page.getByRole('heading', { name: /rows? checked/ }).waitFor({ state: 'visible', timeout: 20000 });
  await reapplyHud();
  await smoothScroll(320);

  // Pick two flagship review comments (rows 4 and 5) regardless of prior duplicate status
  const rowBoxes = page.locator('#main-content table input[type="checkbox"]');
  const totalBoxes = await rowBoxes.count();
  for (let i = 0; i < totalBoxes; i++) {
    const box = rowBoxes.nth(i);
    if (await box.isChecked()) await box.uncheck();
  }
  if (totalBoxes >= 5) {
    await spot(rowBoxes.nth(3), 400);
    await rowBoxes.nth(3).check();
    await spot(rowBoxes.nth(4), 400);
    await rowBoxes.nth(4).check();
  } else if (totalBoxes > 0) {
    await rowBoxes.first().check();
  }
  const importBtn = page.getByRole('button', { name: /^Import \d+ comment/ });
  await spot(importBtn, 600);
  await Promise.all([
    page.waitForURL(/\/comments\?project=\d+/, { timeout: 15000 }),
    importBtn.click(),
  ]);
  await page.waitForLoadState('networkidle');
  await reapplyHud();
  await endCue();
  await signOut();

  // =========================================================================
  // SCENE 3: Customer Scope, Duplicate Guard & Revision-Bound Comment
  // =========================================================================
  await beginCue('06-customer-scope');
  await signInButton('Customer');
  await pause(900);
  await endCue();

  await beginCue('07-customer-duplicate');
  await page.getByRole('link', { name: 'New comment' }).click();
  await page.waitForURL(/\/comments\/new$/);
  await page.waitForLoadState('networkidle');
  await reapplyHud();
  await selectOptionMatching(page.locator('select[name="revisionId"]'), /^NG-SUB-02-EL-SLD-001 Rev A$/);
  await page.locator('textarea[name="text"]').fill(
    'The 33 kV switchgear busbar short-time withstand rating is shown as 31.5 kA, which is lower than the 40 kA fault level study value.'
  );
  await page.locator('select[name="discipline"]').selectOption('Electrical');
  await page.getByRole('button', { name: 'Create comment' }).click();
  const dupsBanner = page.locator('ul.dups');
  await Promise.race([
    dupsBanner.waitFor({ state: 'visible', timeout: 10000 }),
    page.waitForURL(/\/comments\/\d+$/, { timeout: 10000 }),
  ]);
  if (await dupsBanner.isVisible().catch(() => false)) {
    await spot(dupsBanner, 1600);
    await page.locator('textarea[name="text"]').fill(
      `Switchgear Panel ${uniqueRunTag} busbar short-time withstand rating of 31.5 kA is lower than the 40 kA fault level study requirement.`
    );
    await page.locator('textarea[name="proposedResolution"]').fill(
      'Confirm 40 kA for 1 second busbar withstand rating on NG-SUB-02-EL-SLD-001 Rev A and attach the fault level calculation.'
    );
    await page.locator('input[name="location"]').fill(`Sheet 2, ${uniqueRunTag}`);
    await page.locator('input[name="dueDate"]').fill(futureDate(5));
    await page.locator('input[name="packageSystem"]').fill('33 kV Switchgear');
    await page.locator('input[name="commentType"]').fill('Requirement');
    await page.getByRole('button', { name: /Create/ }).click();
    await Promise.race([
      page.waitForURL(/\/comments\/\d+$/, { timeout: 10000 }),
      page.getByRole('button', { name: 'Create anyway' }).waitFor({ state: 'visible', timeout: 10000 }),
    ]);
    if (await page.getByRole('button', { name: 'Create anyway' }).isVisible().catch(() => false)) {
      await Promise.all([
        page.waitForURL(/\/comments\/\d+$/),
        page.getByRole('button', { name: 'Create anyway' }).click(),
      ]);
    }
  }
  await page.waitForLoadState('networkidle');
  await reapplyHud();
  const commentUrl = page.url();
  const commentId = commentUrl.split('/').pop();
  await endCue();
  await signOut();

  // =========================================================================
  // SCENE 4: Project Manager Bulk Triage & Assignment
  // =========================================================================
  await beginCue('08-pm-assign');
  await signInButton('Project manager');
  await page.getByRole('link', { name: 'Comments', exact: true }).click();
  await page.waitForURL(/\/comments/);
  await page.waitForLoadState('networkidle');
  await reapplyHud();
  await selectOptionMatching(page.locator('#main-content select[name="project"]'), /^NG-SUB-02$/);
  await page.getByRole('button', { name: 'Search' }).click();
  await page.waitForURL(/project=\d+/);
  await page.waitForLoadState('networkidle');
  await reapplyHud();
  await page.getByRole('link', { name: 'Unassigned', exact: true }).click();
  await page.waitForURL(/assignee=none/);
  await page.waitForLoadState('networkidle');
  await reapplyHud();
  const pickBox = page.locator(`input[name="pick"][value="${commentId}"]`);
  await spot(pickBox, 500);
  await pickBox.check();
  await selectOptionMatching(page.locator('#bulk select[name="responsibleId"]'), /Demo Engineer/);
  await page.locator('#bulk input[name="dueDate"]').fill(futureDate(4));
  await spot(page.locator('#bulk').getByRole('button', { name: 'Assign' }), 450);
  await page.locator('#bulk').getByRole('button', { name: 'Assign' }).click();
  await page.locator('#bulk .note.good').waitFor({ state: 'visible', timeout: 10000 });
  await endCue();
  await signOut();

  // =========================================================================
  // SCENE 5: Engineer Review, Calibrated AI Classification, Grounded Draft & Clarification
  // =========================================================================
  async function ensureAssistantOpen() {
    const details = page.locator('aside details', { has: page.locator('summary', { hasText: 'AI suggestions' }) }).first();
    await details.scrollIntoViewIfNeeded();
    const isOpen = await details.evaluate((el) => el.hasAttribute('open'));
    if (!isOpen) {
      await details.locator('summary').first().click();
      await pause(300);
    }
  }

  await beginCue('09-eng-classify');
  await signInButton('Engineer');
  await page.goto(`${BASE_URL}/comments/${commentId}`, { waitUntil: 'networkidle' });
  await reapplyHud();
  await spot(page.getByRole('button', { name: 'Start review' }), 450);
  await page.getByRole('button', { name: 'Start review' }).click();
  await page.locator('.title .tag', { hasText: 'In review' }).waitFor({ state: 'visible', timeout: 15000 });

  await ensureAssistantOpen();
  await spot(page.getByRole('button', { name: 'Suggest classification' }), 450);
  await page.getByRole('button', { name: 'Suggest classification' }).click();
  const classifyCard = page.locator('article.ai', { hasText: 'Suggested classification' }).first();
  await classifyCard.waitFor({ state: 'visible', timeout: 30000 });
  await spot(classifyCard, 1100);
  await classifyCard.getByRole('button', { name: 'Accept' }).click();
  await page.locator('.title .tag', { hasText: 'Classified' }).waitFor({ state: 'visible', timeout: 15000 });
  await endCue();

  await beginCue('10-eng-sources');
  await ensureAssistantOpen();
  await page.getByRole('button', { name: 'Find similar cases' }).click();
  const similarCard = page.locator('article.ai', { hasText: 'Similar cases' }).first();
  await similarCard.waitFor({ state: 'visible', timeout: 30000 });
  await spot(similarCard, 700);

  await ensureAssistantOpen();
  await page.getByRole('button', { name: 'Draft a response' }).click();
  const draftCard = page.locator('article.ai', { hasText: 'Suggested response' }).first();
  await draftCard.waitFor({ state: 'visible', timeout: 30000 });
  await draftCard.scrollIntoViewIfNeeded();
  const sourcesToggle = draftCard.locator('details summary', { hasText: 'Sources used' });
  if (await sourcesToggle.isVisible().catch(() => false)) {
    await sourcesToggle.click();
    await spot(draftCard.locator('ul.sources'), 1400);
  }
  await endCue();

  await beginCue('11-eng-edit-clarify');
  const insufficientBtn = draftCard.getByRole('button', { name: 'Dismiss' });
  if (await insufficientBtn.isVisible().catch(() => false)) {
    await insufficientBtn.click();
    await page.locator('aside select[name="disposition"]').selectOption('ACCEPTED');
    await page.locator('aside textarea[name="body"]').fill(
      'Agreed. Per approved specification NG-SUB-02-EL-SPE-010 Clause 4.1, the 33 kV switchgear busbar short-time withstand rating will be updated to 40 kA for 1 second on the single line diagram and verified against the fault level study.'
    );
    await page.getByRole('button', { name: 'Save response' }).click();
  } else {
    await draftCard.locator('select[name="disposition"]').selectOption('ACCEPTED');
    await draftCard.locator('textarea[name="body"]').fill(
      'Agreed. Per NG-SUB-02-EL-SPE-010 Clause 4.1, the short-time withstand rating of every 33 kV busbar shall be at least 40 kA for 1 second and not lower than the approved fault level study. The single line diagram and switchgear datasheet will be updated to 40 kA / 1 s.'
    );
    await spot(draftCard.getByRole('button', { name: /Save modified version|Accept/ }), 500);
    await draftCard.getByRole('button', { name: /Save modified version|Accept/ }).click();
  }
  await page.locator('details.step summary', { hasText: 'Ask for clarification' }).waitFor({ state: 'visible', timeout: 15000 });
  await page.locator('details.step summary', { hasText: 'Ask for clarification' }).click();
  await page.locator('textarea[name="question"]').fill('Please confirm whether the 40 kA short-time withstand rating applies to both Bus Section A and Bus Section B.');
  await page.getByRole('button', { name: 'Send question' }).click();
  await page.locator('.title .tag', { hasText: 'Clarification pending' }).waitFor({ state: 'visible', timeout: 15000 });
  await endCue();
  await signOut();

  // =========================================================================
  // SCENE 6: Second Engineer Email/Password Sign-In & Per-Engineer Queue
  // =========================================================================
  await beginCue('12-eng2-login');
  await signInWithPassword('engineer2@demo.test', DEMO_PASSWORD);
  await smoothScroll(220);
  const eng2Link = page.locator('.todo a[href^="/comments/"]').first();
  if (await eng2Link.isVisible().catch(() => false)) {
    await spot(eng2Link, 550);
    await eng2Link.click();
    await page.waitForURL(/\/comments\/\d+/);
    await page.waitForLoadState('networkidle');
    await reapplyHud();
  }
  await endCue();
  await signOut();

  // =========================================================================
  // SCENE 7: Customer Answers Clarification
  // =========================================================================
  await beginCue('13-customer-clarify');
  await signInButton('Customer');
  await page.goto(`${BASE_URL}/comments/${commentId}`, { waitUntil: 'networkidle' });
  await reapplyHud();
  const answerBox = page.locator('textarea[name="answer"]');
  await spot(answerBox, 450);
  await answerBox.fill('Confirmed: 40 kA for 1 second applies to both Bus Section A and Bus Section B per the project specification.');
  await page.getByRole('button', { name: 'Send answer' }).click();
  await page.getByText('Confirmed: 40 kA for 1 second').waitFor({ state: 'visible', timeout: 15000 });
  await endCue();
  await signOut();

  // =========================================================================
  // SCENE 8: Engineer Skips Optional Stages, Uploads PDF & Hits Four-Eyes Gate
  // =========================================================================
  await beginCue('14-eng-skip');
  await signInButton('Engineer');
  await page.goto(`${BASE_URL}/comments/${commentId}`, { waitUntil: 'networkidle' });
  await reapplyHud();
  const resolveBtn = page.getByRole('button', { name: 'Mark resolved' });
  await resolveBtn.scrollIntoViewIfNeeded();
  await resolveBtn.click();
  await page.getByText('Resolved', { exact: true }).first().waitFor({ state: 'visible', timeout: 15000 });

  const goEvidenceStep = page.locator('aside details.step', { has: page.locator('summary', { hasText: 'Go to evidence' }) });
  await goEvidenceStep.scrollIntoViewIfNeeded();
  await goEvidenceStep.locator('summary').click();
  await goEvidenceStep.locator('input[name="reason"]').fill('Customer confirmed standard specification requirement; no separate decision or follow-up action needed.');
  await spot(goEvidenceStep.getByRole('button', { name: 'Go to evidence' }), 450);
  await goEvidenceStep.getByRole('button', { name: 'Go to evidence' }).click();
  await page.locator('.title .tag', { hasText: 'Evidence pending' }).waitFor({ state: 'visible', timeout: 15000 });
  await smoothScroll(0);
  await spot(page.locator('.line-wrap'), 1400);
  await endCue();

  await beginCue('15-eng-foureyes');
  const fileInput = page.locator('input[type="file"][name="file"]');
  await fileInput.scrollIntoViewIfNeeded();
  await fileInput.setInputFiles(samplePdfPath);
  await page.locator('input[name="evidenceType"]').fill('Fault level calculation');
  await page.getByRole('button', { name: 'Upload' }).click();
  await page.getByRole('button', { name: 'Submit for approval' }).waitFor({ state: 'visible', timeout: 20000 });
  await spot(page.getByRole('button', { name: 'Submit for approval' }), 450);
  await page.getByRole('button', { name: 'Submit for approval' }).click();
  await page.locator('.title .tag', { hasText: 'Approval pending' }).waitFor({ state: 'visible', timeout: 15000 });
  await spot(page.locator('#main-content aside section.panel').first(), 1100);
  await endCue();
  await signOut();

  // =========================================================================
  // SCENE 9: Reviewer Approves, Faces 8-Check Gate, Publishes CRS & Closes
  // =========================================================================
  await beginCue('16-reviewer-gate');
  await signInButton('Reviewer');
  await page.goto(`${BASE_URL}/comments/${commentId}`, { waitUntil: 'networkidle' });
  await reapplyHud();
  await page.locator('input[name="remarks"]').fill('Verified against NG-SUB-02-EL-SPE-010 Clause 4.1 and attached calculation.');
  await spot(page.getByRole('button', { name: 'Approve response' }), 450);
  await page.getByRole('button', { name: 'Approve response' }).click();
  await page.locator('.title .tag', { hasText: 'CRS pending' }).waitFor({ state: 'visible', timeout: 15000 });
  await spot(page.locator('ul.checks'), 1600);
  await endCue();

  await beginCue('17-reviewer-crs');
  await page.getByRole('link', { name: 'Resolution sheets', exact: true }).first().click();
  await page.waitForURL(/\/crs$/);
  await page.waitForLoadState('networkidle');
  await reapplyHud();
  await selectOptionMatching(page.locator('select[name="revisionId"]'), /^NG-SUB-02-EL-SLD-001 Rev A:/);
  await Promise.all([
    page.waitForURL(/\/crs\/\d+$/),
    page.getByRole('button', { name: 'Generate new version' }).click(),
  ]);
  await page.waitForLoadState('networkidle');
  await reapplyHud();
  const crsUrl = page.url();
  await page.getByRole('button', { name: 'Send for review' }).click();
  await page.getByRole('button', { name: 'Approve sheet' }).waitFor({ state: 'visible', timeout: 15000 });
  await page.getByRole('button', { name: 'Approve sheet' }).click();
  await page.getByRole('button', { name: 'Publish sheet' }).waitFor({ state: 'visible', timeout: 15000 });
  await spot(page.getByRole('button', { name: 'Publish sheet' }), 450);
  await page.getByRole('button', { name: 'Publish sheet' }).click();
  await page.getByText('This version is locked.').waitFor({ state: 'visible', timeout: 15000 });
  await spot(page.locator('.title'), 900);
  await endCue();

  await beginCue('18-reviewer-close-lib');
  await page.goto(`${BASE_URL}/comments/${commentId}`, { waitUntil: 'networkidle' });
  await reapplyHud();
  await spot(page.locator('ul.checks'), 750);
  await page.locator('input[name="governingRef"]').fill('NG-SUB-02-EL-SPE-010 Clause 4.1');
  await page.locator('textarea[name="reason"]').fill('40 kA busbar withstand rating confirmed with customer and backed by fault calculation.');
  await page.getByRole('button', { name: 'Close comment' }).click();
  await page.locator('.title .tag', { hasText: 'Closed' }).waitFor({ state: 'visible', timeout: 15000 });

  await page.getByRole('link', { name: 'Library', exact: true }).click();
  await page.waitForURL(/\/knowledge/);
  await page.waitForLoadState('networkidle');
  await reapplyHud();
  await page.locator('.chips a', { hasText: 'Draft' }).click();
  await page.waitForURL(/state=DRAFT/);
  await page.waitForLoadState('networkidle');
  await reapplyHud();
  const markReviewedBtn = page.getByRole('button', { name: 'Mark reviewed' }).first();
  if (await markReviewedBtn.isVisible().catch(() => false)) {
    await spot(markReviewedBtn, 600);
    await markReviewedBtn.click();
  }
  await endCue();
  await signOut();

  // =========================================================================
  // SCENE 10: Customer Views Published CRS
  // =========================================================================
  await beginCue('19-customer-crs');
  await signInButton('Customer');
  await page.goto(crsUrl, { waitUntil: 'networkidle' });
  await reapplyHud();
  await smoothScroll(380);
  await endCue();
  await signOut();

  // =========================================================================
  // SCENE 11: Auditor Inspects Immutable Audit Trail
  // =========================================================================
  await beginCue('20-auditor');
  await signInButton('Auditor');
  await page.getByRole('link', { name: 'Audit log', exact: true }).click();
  await page.waitForURL(/\/audit$/);
  await page.waitForLoadState('networkidle');
  await reapplyHud();
  await spot(page.locator('table').first(), 1000);
  await smoothScroll(450);
  await endCue();
  await signOut();

  // =========================================================================
  // SCENE 12: Administrator & Platform Administrator
  // =========================================================================
  await beginCue('21-admin');
  await signInButton('Administrator');
  await page.getByRole('link', { name: 'Users and roles', exact: true }).click();
  await page.waitForURL(/\/admin$/);
  await page.waitForLoadState('networkidle');
  await reapplyHud();
  await smoothScroll(680);
  await page.getByRole('link', { name: 'Records', exact: true }).click();
  await page.waitForURL(/\/records$/);
  await page.waitForLoadState('networkidle');
  await reapplyHud();
  await smoothScroll(420);
  await endCue();
  await signOut();

  await beginCue('22-platform');
  await signInButton('Platform administrator', /\/system$/);
  await smoothScroll(560);
  await smoothScroll(1180);
  const aiBench = page.locator('section.panel', { hasText: 'AI quality' }).first();
  if (await aiBench.isVisible().catch(() => false)) await spot(aiBench, 1000);
  await page.getByRole('link', { name: 'Records', exact: true }).click();
  await page.waitForURL(/\/records$/);
  await page.waitForLoadState('networkidle');
  await reapplyHud();
  await endCue();
  await signOut();

  // =========================================================================
  // SCENE 13: Cross-Customer Isolation (PostgreSQL RLS)
  // =========================================================================
  await beginCue('23-outsider-rls');
  await signInButton('Engineer, other customer');
  await page.getByRole('link', { name: 'Projects', exact: true }).click();
  await page.waitForURL(/\/projects$/);
  await page.waitForLoadState('networkidle');
  await reapplyHud();
  await spot(page.locator('table').first(), 1200);
  await endCue(900);
  await signOut();
  await pause(500);
} finally {
  if (activeCue) await endCue().catch(() => {});
  recordingWallMs = Date.now() - recordingStartMs;
  const video = page.video();
  await context.close();
  await browser.close();

  if (video) {
    const rawVideoPath = await video.path();
    const masterWebm = path.join(outDir, 'schneider-comment-platform-master.webm');
    rmSync(masterWebm, { force: true });
    renameSync(rawVideoPath, masterWebm);
    rmSync(rawDir, { recursive: true, force: true });
    console.log(`\nSaved clean unvoiced master WebM: ${masterWebm}`);

    const actualVideoMs = getMediaDurationMs(anyFfmpeg, masterWebm) ?? recordingWallMs;
    const scale = recordingWallMs > 0 ? actualVideoMs / recordingWallMs : 1;

    const syncedTimings = timings.map((t) => ({
      ...t,
      syncedStartMs: Math.round(t.startMs * scale),
      syncedEndMs: Math.min(actualVideoMs, Math.round(t.endMs * scale)),
    }));

    const srtText = syncedTimings
      .map((t, i) => `${i + 1}\n${fmtSrt(t.syncedStartMs)} --> ${fmtSrt(t.syncedStartMs + t.audioMs)}\n${t.narration}\n`)
      .join('\n');
    const vttText = 'WEBVTT\n\n' + syncedTimings
      .map((t, i) => `${i + 1}\n${fmtVtt(t.syncedStartMs)} --> ${fmtVtt(t.syncedStartMs + t.audioMs)}\n${t.narration}\n`)
      .join('\n');

    const srtPath = path.join(outDir, 'schneider-comment-platform-demo.srt');
    const vttPath = path.join(outDir, 'schneider-comment-platform-demo.vtt');
    const timingsPath = path.join(outDir, 'timings.json');
    writeFileSync(srtPath, srtText, 'utf8');
    writeFileSync(vttPath, vttText, 'utf8');
    writeFileSync(timingsPath, JSON.stringify({ actualVideoMs, recordingWallMs, scale, cues: syncedTimings }, null, 2), 'utf8');

    const syncMd = [
      '# Time-Synced Voiceover Script (All Users & Live PDF Review)',
      '',
      `Synchronized to the continuous Playwright demonstration recording (**${fmtClock(actualVideoMs)}** total duration, **${DEMO_CUES.reduce((n, c) => n + c.narration.length, 0)}** total characters).`,
      '',
      '- **Clean Unvoiced Master Video (for ElevenLabs drop-in)**: `storage/demo-videos/schneider-comment-platform-master.webm`',
      '- **Final Shareable Voiced MP4 (H.264 + AAC + Subtitles)**: `storage/demo-videos/schneider-comment-platform-final.mp4`',
      '- **Subtitle Tracks**: `storage/demo-videos/schneider-comment-platform-demo.srt` and `.vtt`',
      '',
      '| # | Cue ID | Timecode (Video) | Audio Len | Scene & User | ElevenLabs Voiceover Text |',
      '|---|---|---|---|---|---|',
      ...syncedTimings.map((t, i) => {
        const span = `${fmtClock(t.syncedStartMs)} → ${fmtClock(t.syncedStartMs + t.audioMs)}`;
        const dur = `${(t.audioMs / 1000).toFixed(1)}s`;
        return `| ${i + 1} | \`${t.id}\` | \`${span}\` | ${dur} | **${t.scene}** — ${t.role} | ${t.narration.replace(/\|/g, '\\|')} |`;
      }),
      '',
    ].join('\n');
    writeFileSync(path.resolve('docs/demo-voiceover-sync.md'), syncMd, 'utf8');
    console.log('Generated SRT, VTT, timings.json, and docs/demo-voiceover-sync.md');

    if (VOICEOVER && wavMeta.size > 0) {
      const voiceWavPath = path.join(outDir, 'schneider-comment-platform-voiceover.wav');
      const lastEnd = syncedTimings.at(-1) ? syncedTimings.at(-1).syncedStartMs + syncedTimings.at(-1).audioMs : 0;
      mixVoiceoverWav(syncedTimings, wavMeta, Math.max(actualVideoMs, lastEnd), voiceWavPath);

      if (fullFfmpeg) {
        const finalMp4 = path.join(outDir, 'schneider-comment-platform-final.mp4');
        const mp4Res = spawnSync(fullFfmpeg, [
          '-y',
          '-i', masterWebm,
          '-i', voiceWavPath,
          '-i', srtPath,
          '-map', '0:v:0',
          '-map', '1:a:0',
          '-map', '2:s:0',
          '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-preset', 'fast',
          '-c:a', 'aac', '-b:a', '160k',
          '-c:s', 'mov_text',
          '-movflags', '+faststart',
          finalMp4,
        ], { stdio: 'pipe' });
        if (mp4Res.status === 0) console.log(`Saved voiced MP4 with synced audio & subtitles: ${finalMp4}`);
        else console.warn(`MP4 mux failed: ${mp4Res.stderr?.toString().slice(-400)}`);
      }
    }
    rmSync(ttsDir, { recursive: true, force: true });
  }
}
