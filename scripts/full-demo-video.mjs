// End-to-end, clean-install demonstration video recorder covering the entire workflow
// already coded — including Observation #1 (Rev A vs Rev B comparison view) and
// Observation #2 (cross-revision exact & paraphrased duplicate detection) — with
// ZERO pre-seeded sample data in the frontend, Playwright Chromium recording,
// spotlight highlights, and ElevenLabs eleven_v4 voiceover (SHA-256 cached).
//
// Prerequisites:
//   1. node --env-file=.env.local scripts/setup-clean-demo-db.ts
//   2. Start production server on port 3001 pointed at `ecp_full_demo` with:
//      DATABASE_URL=.../ecp_full_demo DATABASE_OWNER_URL=.../ecp_full_demo
//      STORAGE_DIR=storage/demo-videos/full-workflow/_app_storage
//      with DEMO_PASSWORD, GROQ_API_KEY and ANTHROPIC_API_KEY cleared
//      npx next start -H 127.0.0.1 -p 3001
//
// Run:
//   node --env-file=.env.local scripts/full-demo-video.mjs

import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { FULL_DEMO_CUES } from './full-demo-cues.mjs';

const BASE_URL = (process.env.DEMO_URL || 'http://127.0.0.1:3001').replace(/\/$/, '');
const PACE = Math.max(0.4, Number(process.env.DEMO_PACE || '1.0'));
const OVERLAY_MODE = (process.env.DEMO_OVERLAY || 'compact').toLowerCase();
const HEADLESS = process.env.DEMO_HEADLESS !== '0';
const VOICEOVER = process.env.DEMO_VOICEOVER !== '0';
const ELEVENLABS_API_KEY = process.env.ELEVENLABS_API_KEY || '';
const ELEVENLABS_VOICE_ID = process.env.ELEVENLABS_VOICE_ID || 'JBFqnCBsd6RMkjVDRZzb';
const ELEVENLABS_MODEL_ID = process.env.ELEVENLABS_MODEL_ID || 'eleven_v4';
const PW = process.env.CLEAN_DEMO_PASSWORD || process.env.DEMO_PASSWORD;
if (!PW || PW.length < 12) throw new Error('DEMO_PASSWORD (min 12 chars) required in .env.local.');

const outDir = path.resolve('storage/demo-videos/full-workflow');
const rawDir = path.join(outDir, '_raw');
const cacheDir = path.join(outDir, '_elevenlabs_cache');
const inputDir = path.join(outDir, 'inputs');
const fullPdf = path.resolve('Schneider Electric Feedback Project_Commented (1).pdf');
const excerptPdf = path.resolve('storage/demo-videos/Schneider_Feedback_Commented_Excerpt.pdf');
const specPdf = path.join(inputDir, 'SUB-01-EL-SPE-010-RevA.pdf');
const calcV1Pdf = path.join(inputDir, 'SUB-01-Fault-Calc-v1.pdf');
const calcV2Pdf = path.join(inputDir, 'SUB-01-Fault-Calc-v2.pdf');
for (const p of [fullPdf, excerptPdf, specPdf, calcV1Pdf, calcV2Pdf]) {
  if (!existsSync(p)) throw new Error(`Missing required file: ${p}`);
}

mkdirSync(outDir, { recursive: true });
rmSync(rawDir, { recursive: true, force: true });
mkdirSync(rawDir, { recursive: true });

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
    throw new Error('Could not locate Playwright.');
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
  return { channels, sampleRate, byteRate, bitsPerSample, pcm, durationMs: Math.round((dataSize / byteRate) * 1000) };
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

async function synthesizeElevenLabsCues(cues, ffmpeg) {
  if (!ELEVENLABS_API_KEY) throw new Error('ELEVENLABS_API_KEY is required in .env.local.');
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
      console.log(`ElevenLabs ${ELEVENLABS_MODEL_ID} [${c.id}] (${c.narration.length} chars)...`);
      const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${ELEVENLABS_VOICE_ID}?output_format=mp3_44100_128`, {
        method: 'POST',
        headers: { 'xi-api-key': ELEVENLABS_API_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: c.narration,
          model_id: ELEVENLABS_MODEL_ID,
          voice_settings: { stability: 0.5, similarity_boost: 0.78, style: 0.15 },
        }),
      });
      if (!res.ok) throw new Error(`ElevenLabs error (${res.status}) on ${c.id}: ${await res.text()}`);
      writeFileSync(mp3Path, Buffer.from(await res.arrayBuffer()));
      const conv = spawnSync(ffmpeg, ['-y', '-i', mp3Path, '-ar', '44100', '-ac', '1', '-sample_fmt', 's16', wavPath], { stdio: 'pipe' });
      if (conv.status !== 0) throw new Error(`ffmpeg decode failed for ${mp3Path}`);
    }
    meta.set(c.id, { wavPath, ...parseWav(wavPath) });
  }
  console.log(`ElevenLabs ready: ${apiCalls} new API call(s), ${cues.length - apiCalls} cached.`);
  return meta;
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

// 1. Pre-check server health before spending any ElevenLabs calls
const health = await fetch(`${BASE_URL}/api/health`).catch(() => null);
if (!health?.ok) throw new Error(`App is not healthy at ${BASE_URL}/api/health`);

const ffmpeg = findFullFfmpeg();
const cueMap = new Map(FULL_DEMO_CUES.map((c) => [c.id, c]));
const wavMeta = VOICEOVER ? await synthesizeElevenLabsCues(FULL_DEMO_CUES, ffmpeg) : new Map();

// 2. Launch Playwright Chromium
const { chromium } = await loadPlaywright();
const executablePath = findChromiumExecutable();
const browser = await chromium.launch({ headless: HEADLESS, ...(executablePath ? { executablePath } : {}) });
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  recordVideo: { dir: rawDir, size: { width: 1440, height: 900 } },
});

await context.addInitScript((overlayMode) => {
  window.__demoHudState = window.__demoHudState || { scene: '', role: '', caption: '' };
  const mount = () => {
    if (!document.body) return;
    let added = false;
    if (overlayMode !== '0' && !document.getElementById('demo-hud-root')) {
      const root = document.createElement('div');
      root.id = 'demo-hud-root';
      root.style.cssText = 'position:fixed;left:12px;bottom:10px;max-width:204px;background:rgba(8,23,17,0.94);color:#eef5f0;border:1px solid rgba(61,205,88,0.6);border-left:4px solid #3dcd58;border-radius:4px;padding:6px 10px;font-family:"Segoe UI",system-ui,sans-serif;font-size:11.5px;line-height:1.3;box-shadow:0 6px 18px rgba(0,0,0,0.28);z-index:2147483647;pointer-events:none;';
      root.innerHTML = '<div style="display:flex;align-items:center;gap:6px;margin-bottom:2px"><span id="demo-hud-scene" style="background:#3dcd58;color:#082016;font-weight:700;font-size:10px;padding:0px 6px;border-radius:999px"></span></div><div id="demo-hud-role" style="color:#9fe8ae;font-weight:600;font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis"></div><div id="demo-hud-caption" style="color:#dce8e1;font-size:10.5px;margin-top:2px"></div>';
      document.body.appendChild(root);
      added = true;
    }
    if (!document.getElementById('demo-spot-ring')) {
      const ring = document.createElement('div');
      ring.id = 'demo-spot-ring';
      ring.style.cssText = 'position:fixed;display:none;border:3px solid #3dcd58;border-radius:6px;box-shadow:0 0 0 6px rgba(61,205,88,0.24);z-index:2147483646;pointer-events:none;transition:all 120ms ease;';
      document.body.appendChild(ring);
      added = true;
    }
    if (added && window.__renderDemoHud) window.__renderDemoHud();
  };
  window.__renderDemoHud = (s) => {
    if (s) window.__demoHudState = s;
    const st = window.__demoHudState;
    const el = document.getElementById('demo-hud-root');
    if (!el) return;
    const disp = st.caption ? 'block' : 'none';
    if (el.style.display !== disp) el.style.display = disp;
    const sc = document.getElementById('demo-hud-scene');
    const ro = document.getElementById('demo-hud-role');
    const ca = document.getElementById('demo-hud-caption');
    if (sc && sc.textContent !== (st.scene || '')) sc.textContent = st.scene || '';
    if (ro && ro.textContent !== (st.role || '')) ro.textContent = st.role || '';
    if (ca && ca.textContent !== (st.caption || '')) ca.textContent = st.caption || '';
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
page.setDefaultTimeout(25000);
const recordingStartMs = Date.now();
const pause = (ms) => page.waitForTimeout(Math.round(ms * PACE));
let hudState = { scene: '', role: '', caption: '' };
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
  await locator.first().scrollIntoViewIfNeeded().catch(() => {});
  await pause(150);
  const box = await locator.first().boundingBox().catch(() => null);
  if (box) {
    await page.evaluate((r) => window.__setSpot && window.__setSpot(r), box).catch(() => {});
    await pause(holdMs);
    await page.evaluate(() => window.__setSpot && window.__setSpot(null)).catch(() => {});
  }
}

async function beginCue(id) {
  if (activeCue) await endCue();
  const cue = cueMap.get(id);
  if (!cue) throw new Error(`Unknown cue: ${id}`);
  const audioMs = wavMeta.get(id)?.durationMs ?? 4000;
  const now = Date.now();
  activeCue = { id: cue.id, scene: cue.scene, role: cue.role, caption: cue.caption, narration: cue.narration, startWallMs: now, startMs: now - recordingStartMs, audioMs };
  hudState = { scene: cue.scene, role: cue.role, caption: cue.caption };
  console.log(`[CUE ${cue.id}] (${(audioMs / 1000).toFixed(1)}s) ${cue.caption}`);
  await reapplyHud();
}

async function endCue(extraMs = 300) {
  if (!activeCue) return;
  const elapsed = Date.now() - activeCue.startWallMs;
  const remain = activeCue.audioMs + extraMs - elapsed;
  if (remain > 0) await page.waitForTimeout(remain);
  timings.push({
    id: activeCue.id,
    scene: activeCue.scene,
    role: activeCue.role,
    caption: activeCue.caption,
    narration: activeCue.narration,
    startMs: activeCue.startMs,
    endMs: Date.now() - recordingStartMs,
    audioMs: activeCue.audioMs,
  });
  activeCue = null;
}

async function goto(urlPath) {
  await page.goto(`${BASE_URL}${urlPath}`, { waitUntil: 'networkidle' });
  await reapplyHud();
}

async function signIn(email) {
  await goto('/login');
  await page.locator('input[name="email"]').fill(email);
  await page.locator('input[name="password"]').fill(PW);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
  await page.waitForLoadState('networkidle');
  await reapplyHud();
}

async function signOut() {
  await page.locator('.who button', { hasText: 'Sign out' }).click();
  await page.waitForURL(/\/login/);
  await page.waitForLoadState('networkidle');
  await reapplyHud();
}

const tomorrowIso = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
const nextWeekIso = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);

const USERS = {
  admin: 'admin@se-platform.local',
  platform: 'platform@se-platform.local',
  pm: 'priya.nair@se-platform.local',
  eng: 'arjun.mehta@se-platform.local',
  rev: 'meera.iyer@se-platform.local',
  cust: 'consultant@northgrid.local',
  aud: 'vikram.rao@se-platform.local',
  helio: 'dev.kulkarni@helio.local',
};

let subProjectUrl = '';
let dcProjectUrl = '';
let sldDocId = '';
let busbarRevAUrl = '';
let busbarRevBUrl = '';

try {
  // === SCENE 1: Clean Blank Install & Admin Setup ===
  await beginCue('01-blank-start');
  await goto('/login');
  await spot(page.locator('.panel'), 1200);
  await signIn(USERS.admin);
  await pause(700);
  await endCue();

  await beginCue('02-admin-setup');
  await goto('/admin');
  await spot(page.locator('h1'), 500);

  // Add two customers live
  const addCustSummary = page.locator('details summary', { hasText: 'Add a customer' });
  await addCustSummary.click();
  const custForm = page.locator('form').filter({ has: page.getByRole('button', { name: 'Add customer' }) });
  for (const name of ['Northgrid Utilities', 'Helio Data Centers']) {
    await custForm.locator('input[name="name"]').fill(name);
    await custForm.getByRole('button', { name: 'Add customer' }).click();
    await page.locator('strong', { hasText: name }).waitFor();
    await pause(250);
  }

  // Add users live
  const userForm = page.locator('form').filter({ has: page.getByRole('button', { name: 'Add user' }) });
  const toCreate = [
    ['Priya Nair', USERS.pm, 'PROJECT_MANAGER', ''],
    ['Arjun Mehta', USERS.eng, 'ENGINEER', ''],
    ['Meera Iyer', USERS.rev, 'REVIEWER', ''],
    ['Rohan Deshmukh', USERS.cust, 'CUSTOMER', 'Northgrid Utilities'],
    ['Vikram Rao', USERS.aud, 'AUDITOR', ''],
    ['Dev Kulkarni', USERS.helio, 'ENGINEER', ''],
  ];
  for (const [name, email, role, custLabel] of toCreate) {
    await userForm.locator('input[name="name"]').fill(name);
    await userForm.locator('input[name="email"]').fill(email);
    await userForm.locator('select[name="role"]').selectOption(role);
    if (custLabel) await userForm.locator('select[name="customerId"]').selectOption({ label: custLabel });
    else await userForm.locator('select[name="customerId"]').selectOption('');
    await userForm.locator('input[name="password"]').fill(PW);
    await userForm.getByRole('button', { name: 'Add user' }).click();
    await page.getByRole('cell', { name: email }).waitFor();
  }

  // Administrator creates customers and users, then hands off to PM to create projects (RULES: 'project.create': [PM])
  await signOut();
  await signIn(USERS.pm);
  await goto('/projects');
  const projForm = page.locator('form').filter({ has: page.getByRole('button', { name: 'Create project' }) });
  await projForm.locator('input[name="code"]').fill('SUB-01');
  await projForm.locator('select[name="customerId"]').selectOption({ label: 'Northgrid Utilities' });
  await projForm.locator('input[name="name"]').fill('33 kV Substation Upgrade');
  await projForm.locator('textarea[name="description"]').fill('Switchgear, protection, and SCADA engineering review.');
  await projForm.getByRole('button', { name: 'Create project' }).click();
  await page.waitForURL(/\/projects\/\d+$/);
  subProjectUrl = new URL(page.url()).pathname;

  await goto('/projects');
  await projForm.locator('input[name="code"]').fill('DC-01');
  await projForm.locator('select[name="customerId"]').selectOption({ label: 'Helio Data Centers' });
  await projForm.locator('input[name="name"]').fill('Data Hall Power Train');
  await projForm.locator('textarea[name="description"]').fill('Separate customer project for RLS isolation.');
  await projForm.getByRole('button', { name: 'Create project' }).click();
  await page.waitForURL(/\/projects\/\d+$/);
  dcProjectUrl = new URL(page.url()).pathname;
  await signOut();

  // Assign project memberships as Administrator
  await signIn(USERS.admin);
  await goto('/admin');
  const memForm = page.locator('form').filter({ has: page.getByRole('button', { name: 'Save access' }) });
  const grant = async (projCode, userLabel, canApprove = false, canClose = false) => {
    await memForm.locator('select[name="projectId"]').selectOption({ label: projCode });
    await memForm.locator('select[name="userId"]').selectOption({ label: userLabel });
    const appBox = memForm.locator('input[name="canApprove"]');
    const closeBox = memForm.locator('input[name="canClose"]');
    if ((await appBox.isChecked()) !== canApprove) await appBox.click();
    if ((await closeBox.isChecked()) !== canClose) await closeBox.click();
    await memForm.getByRole('button', { name: 'Save access' }).click();
    await page.locator('table').nth(2).locator('tr').filter({ hasText: projCode }).filter({ hasText: userLabel.split(',')[0] }).first().waitFor();
    await pause(250);
  };
  await grant('SUB-01', 'Arjun Mehta, Engineer', false, false);
  await grant('SUB-01', 'Meera Iyer, Reviewer', false, true);
  await grant('SUB-01', 'Rohan Deshmukh, Customer', false, false);
  await grant('SUB-01', 'Vikram Rao, Auditor', false, false);
  await grant('DC-01', 'Dev Kulkarni, Engineer', false, false);

  await spot(page.locator('table').nth(2), 700);
  await signOut();
  await endCue();

  // === SCENE 2: PM Registers Documents & Approved AI Spec PDF ===
  await beginCue('03-pm-docs');
  await signIn(USERS.pm);
  await goto(`${subProjectUrl}?tab=documents`);

  const regForm = page.locator('form').filter({ has: page.getByRole('button', { name: 'Register document' }) });
  await regForm.locator('input[name="number"]').fill('SUB-01-EL-SLD-001');
  await regForm.locator('input[name="rev"]').fill('A');
  await regForm.locator('input[name="title"]').fill('Main Single Line Diagram');
  await regForm.locator('input[name="docType"]').fill('Drawing');
  await regForm.locator('select[name="discipline"]').selectOption('Electrical');
  await regForm.locator('input[name="edmsUrl"]').fill('edms://SUB-01-EL-SLD-001');
  await regForm.getByRole('button', { name: 'Register document' }).click();
  await page.getByRole('heading', { name: 'SUB-01-EL-SLD-001' }).waitFor();

  await regForm.locator('input[name="number"]').fill('SUB-01-EL-SPE-010');
  await regForm.locator('input[name="rev"]').fill('A');
  await regForm.locator('input[name="title"]').fill('Switchgear Technical Specification');
  await regForm.locator('input[name="docType"]').fill('Specification');
  await regForm.locator('select[name="discipline"]').selectOption('Electrical');
  await regForm.locator('input[name="edmsUrl"]').fill('edms://SUB-01-EL-SPE-010');
  await regForm.getByRole('button', { name: 'Register document' }).click();
  await page.getByRole('heading', { name: 'SUB-01-EL-SPE-010' }).waitFor();

  // Approve SPE-010 and upload its text PDF for AI retrieval
  const speItem = page.locator('.item').filter({ has: page.getByRole('heading', { name: 'SUB-01-EL-SPE-010' }) });
  await speItem.locator('details summary', { hasText: 'Approval and AI copy' }).click();
  await speItem.getByRole('button', { name: 'Record as approved in the EDMS' }).click();
  await pause(400);
  await speItem.locator('details summary', { hasText: 'Approval and AI copy' }).click().catch(() => {});
  const refInput = speItem.locator('input[type="file"][name="file"]');
  if (!(await refInput.isVisible().catch(() => false))) {
    await speItem.locator('details summary', { hasText: 'Approval and AI copy' }).click();
  }
  await refInput.setInputFiles(specPdf);
  await speItem.getByRole('button', { name: 'Add AI copy' }).click();

  // Wait for background worker to finish indexing the PDF into READY / In use
  for (let i = 0; i < 20; i++) {
    await pause(1000);
    await page.reload({ waitUntil: 'networkidle' });
    if (await page.locator('.item').filter({ has: page.getByRole('heading', { name: 'SUB-01-EL-SPE-010' }) }).getByText('In use').isVisible().catch(() => false)) break;
  }
  await reapplyHud();
  await spot(page.locator('.item').filter({ has: page.getByRole('heading', { name: 'SUB-01-EL-SPE-010' }) }), 1200);
  await endCue();

  // === SCENE 3: Ingestion Guardrails & Real PDF Comment Import (Obs #7) ===
  await beginCue('04-pdf-guardrail');
  await goto('/comments/import');
  const importForm = page.locator('main form').first();
  await importForm.locator('select').nth(0).selectOption({ label: 'SUB-01, 33 kV Substation Upgrade' });
  await importForm.locator('input[type="file"]').setInputFiles(fullPdf);
  await importForm.locator('select').nth(1).selectOption({ label: 'SUB-01-EL-SLD-001 Rev A' });
  await importForm.locator('select').nth(2).selectOption('Electrical');
  await importForm.getByRole('button', { name: 'Check file' }).click();
  await page.locator('p.alert').waitFor();
  await spot(page.locator('p.alert'), 1400);
  await endCue();

  await beginCue('05-pdf-import');
  await importForm.locator('input[type="file"]').setInputFiles(excerptPdf);
  await importForm.locator('select').nth(1).selectOption({ label: 'SUB-01-EL-SLD-001 Rev A' });
  await importForm.locator('select').nth(2).selectOption('Electrical');
  await importForm.getByRole('button', { name: 'Check file' }).click();
  await page.getByText(/rows? checked/i).waitFor();
  await pause(700);
  // Ensure at least one row is ticked and commit
  const firstCheck = page.locator('tbody input[type="checkbox"]:not(:disabled)').first();
  if (!(await firstCheck.isChecked())) await firstCheck.click();
  const commitBtn = page.getByRole('button', { name: /Import \d+ comment/i });
  await spot(commitBtn, 700);
  await commitBtn.click();
  await page.waitForURL(/\/comments\?project=/);
  await page.waitForLoadState('networkidle');
  await reapplyHud();
  await pause(600);
  await signOut();
  await endCue();

  // === SCENE 4: Customer Raises Comments on Rev A, PM Registers Rev B & Carries Forward ===
  await beginCue('06-customer-reva');
  await signIn(USERS.cust);
  await goto('/comments/new');

  // Comment 1 (EXT-101): Busbar rating on Rev A
  await page.locator('select[name="revisionId"]').selectOption({ label: 'SUB-01-EL-SLD-001 Rev A' });
  await page.locator('textarea[name="text"]').fill('Busbar short-time withstand rating of 31.5 kA on Switchgear Bus Section A is lower than the 40 kA fault level specified.');
  await page.locator('textarea[name="proposedResolution"]').fill('Confirm 40 kA for 1 second withstand rating on the single line diagram and provide fault calculation.');
  await page.locator('select[name="discipline"]').selectOption('Electrical');
  await page.locator('input[name="location"]').fill('Sheet 2, Bus Section A');
  await page.locator('input[name="dueDate"]').fill(nextWeekIso);
  await page.locator('input[name="externalId"]').fill('EXT-101');
  await page.getByRole('button', { name: 'Create comment' }).click();
  await page.waitForURL(/\/comments\/\d+$/);
  busbarRevAUrl = new URL(page.url()).pathname;
  await pause(450);

  // Comment 2 (EXT-102): Anchor bolt embedment depth on Rev A (stays unresolved on Rev A for compare & dup tests!)
  await goto('/comments/new');
  await page.locator('select[name="revisionId"]').selectOption({ label: 'SUB-01-EL-SLD-001 Rev A' });
  await page.locator('textarea[name="text"]').fill('Transformer foundation anchor bolt embedment depth is not shown on the structural drawing.');
  await page.locator('select[name="discipline"]').selectOption('Structural');
  await page.locator('input[name="location"]').fill('Section A-A');
  await page.locator('input[name="externalId"]').fill('EXT-102');
  await page.getByRole('button', { name: 'Create comment' }).click();
  await page.waitForURL(/\/comments\/\d+$/);
  await pause(450);
  await signOut();
  await endCue();

  await beginCue('07-revb-carry');
  await signIn(USERS.pm);
  await goto(`${subProjectUrl}?tab=documents`);
  const sldItem = page.locator('.item').filter({ has: page.getByRole('heading', { name: 'SUB-01-EL-SLD-001' }) });
  await sldItem.locator('details summary', { hasText: 'Register a new revision' }).click();
  const revForm = sldItem.locator('form').filter({ has: page.getByRole('button', { name: 'Register revision' }) });
  await revForm.locator('input[name="rev"]').fill('B');
  await revForm.locator('input[name="changeSummary"]').fill('Updated after customer Rev A review');
  await revForm.getByRole('button', { name: 'Register revision' }).click();
  await sldItem.getByText('Rev B').waitFor();
  await spot(sldItem, 600);

  // Grab Compare link doc ID for later
  const cmpHref = await sldItem.locator('a', { hasText: 'Compare revisions' }).getAttribute('href');
  sldDocId = cmpHref ? new URL(cmpHref, BASE_URL).searchParams.get('doc') || '' : '';

  // Check Overview alert for superseded open comments
  await goto(subProjectUrl);
  await spot(page.getByText('Open comments on superseded revisions'), 700);

  // Carry forward EXT-101 to Rev B
  await goto(busbarRevAUrl);
  await page.getByRole('button', { name: 'Carry forward' }).click();
  await page.waitForURL((u) => u.pathname !== busbarRevAUrl && /\/comments\/\d+$/.test(u.pathname));
  busbarRevBUrl = new URL(page.url()).pathname;
  await page.waitForLoadState('networkidle');
  await reapplyHud();

  // Assign the carried-forward Rev B busbar comment to Arjun Mehta
  const assignForm = page.locator('form').filter({ has: page.getByRole('button', { name: 'Assign' }) }).first();
  if (await assignForm.isVisible().catch(() => false)) {
    await assignForm.locator('select[name="responsibleId"]').selectOption({ label: 'Arjun Mehta' });
    await assignForm.locator('input[name="dueDate"]').fill(tomorrowIso);
    await assignForm.getByRole('button', { name: 'Assign' }).click();
    await pause(500);
  }
  await spot(page.locator('.title'), 600);
  await signOut();
  await endCue();

  // === SCENE 5: Cross-Revision Duplicate Identification (Obs #2 — NEW!) ===
  await beginCue('08-dup-exact');
  await signIn(USERS.cust);
  await goto('/comments/new');
  await page.locator('select[name="revisionId"]').selectOption({ label: 'SUB-01-EL-SLD-001 Rev B' });
  await page.locator('textarea[name="text"]').fill('Transformer foundation anchor bolt embedment depth is not shown on the structural drawing.');
  await page.locator('select[name="discipline"]').selectOption('Structural');
  await page.locator('input[name="externalId"]').fill('EXT-102');
  await page.getByRole('button', { name: 'Create comment' }).click();
  await page.getByText('Matching comment found').waitFor();
  await spot(page.locator('.note.warn').first(), 1600);
  await endCue();

  await beginCue('09-dup-semantic');
  // Clear External ID & enter paraphrased wording of EXT-102 (measured 0.8977 >= 0.78!)
  await page.locator('input[name="externalId"]').fill('');
  await page.locator('textarea[name="text"]').fill('The embedment depth for anchor bolts on the transformer foundation is missing from the drawing.');
  await pause(250);
  await page.getByRole('button', { name: 'Create comment' }).click();
  await page.getByText('Matching comment found').waitFor();
  await spot(page.locator('.note.warn').first(), 1800);

  // Now submit a genuinely NEW SCADA comment on Rev B (measured 0.0336 < 0.78 -> succeeds cleanly!)
  await page.locator('textarea[name="text"]').fill('Confirm SCADA Modbus TCP register map for breaker remote trip alarms and status indication.');
  await page.locator('select[name="discipline"]').selectOption('Instrumentation & Control');
  await page.locator('input[name="externalId"]').fill('EXT-201');
  await page.getByRole('button', { name: 'Create comment' }).click();
  await page.waitForURL(/\/comments\/\d+$/);
  await spot(page.locator('.title'), 800);
  await signOut();
  await endCue();

  // === SCENE 6: Document Revision Comparison View (Obs #1 — NEW!) ===
  await beginCue('10-rev-compare');
  await signIn(USERS.pm);
  await goto(`${subProjectUrl}/compare${sldDocId ? `?doc=${sldDocId}` : ''}`);
  await spot(page.locator('.figures'), 1000);
  for (const tabLabel of ['Repeated', 'New', 'Unresolved', 'Superseded']) {
    const link = page.locator('nav.subnav a', { hasText: tabLabel }).first();
    if (await link.isVisible().catch(() => false)) {
      await link.click();
      await page.waitForLoadState('networkidle');
      await reapplyHud();
      await pause(800);
    }
  }
  await signOut();
  await endCue();

  // === SCENE 7: AI-Assisted Response (Offline Mode, Obs #3) ===
  await beginCue('11-ai-classify');
  await signIn(USERS.eng);
  await goto(busbarRevBUrl);
  await page.getByRole('button', { name: 'Start review' }).click();
  await pause(450);
  const aiPanel = page.locator('aside section').filter({ hasText: 'Assistant' });
  await aiPanel.locator('details summary').first().click();
  await aiPanel.getByRole('button', { name: 'Suggest classification' }).click();
  const classifyCard = page.locator('article.ai').filter({ hasText: 'Suggested classification' }).first();
  await classifyCard.waitFor({ timeout: 25000 });
  await spot(classifyCard, 1100);
  await classifyCard.getByRole('button', { name: 'Accept' }).click();
  await page.locator('.title').getByText('Classified').waitFor();
  await pause(400);
  await endCue();

  await beginCue('12-ai-draft');
  if (!(await aiPanel.getByRole('button', { name: 'Draft a response' }).isVisible().catch(() => false))) {
    await aiPanel.locator('details summary').first().click();
  }
  await aiPanel.getByRole('button', { name: 'Draft a response' }).click();
  const draftCard = page.locator('article.ai').filter({ hasText: 'Suggested response' }).first();
  await draftCard.waitFor({ timeout: 25000 });
  const srcDetails = draftCard.locator('details summary', { hasText: 'Sources used' });
  if (await srcDetails.isVisible().catch(() => false)) {
    await srcDetails.click();
    await pause(700);
  }
  await spot(draftCard, 1100);
  await draftCard.locator('select[name="disposition"]').selectOption('ACCEPTED');
  await draftCard.locator('textarea[name="body"]').fill(
    'Comment noted. Per approved project specification SUB-01-EL-SPE-010 Rev A Clause 4.1, the 33 kV switchgear busbar short-time withstand rating will be confirmed at 40 kA for 1 second across Bus Section A and Bus Section B, supported by the verified fault level calculation.',
  );
  await draftCard.getByRole('button', { name: 'Save modified version' }).click();
  await pause(700);
  await endCue();

  // === SCENE 8: Full Workflow (Clarification -> Decision -> Action -> Evidence Reject v1 / Upload v2 -> 4-Eyes) ===
  await beginCue('13-clarification');
  await page.locator('details.step summary', { hasText: 'Ask for clarification' }).click();
  await page.locator('textarea[name="question"]').fill('Please confirm whether 40 kA for 1 s applies to both Bus Section A and Bus Section B.');
  await page.getByRole('button', { name: 'Send question' }).click();
  await pause(500);
  await signOut();

  await signIn(USERS.cust);
  await goto(busbarRevBUrl);
  await spot(page.locator('.item').filter({ hasText: 'Please confirm whether 40 kA' }), 800);
  await page.locator('textarea[name="answer"]').fill('Confirmed: 40 kA for 1 second applies to both Bus Section A and Bus Section B.');
  await page.getByRole('button', { name: 'Send answer' }).click();
  await pause(500);
  await signOut();

  await signIn(USERS.eng);
  await goto(busbarRevBUrl);
  await page.getByRole('button', { name: 'Mark resolved' }).click();
  await pause(500);
  await endCue();

  await beginCue('14-decision-action');
  // Move to Decision pending (no stages skipped!)
  await page.locator('details.step summary', { hasText: 'Go to decision' }).click();
  await page.getByRole('button', { name: 'Go to decision' }).click();
  await pause(450);
  const decForm = page.locator('form').filter({ has: page.getByRole('button', { name: 'Record decision' }) });
  await decForm.locator('textarea[name="body"]').fill('Upgrade both Bus Section A and B short-time withstand rating to 40 kA / 1 s.');
  await decForm.locator('textarea[name="rationale"]').fill('Aligns with SUB-01-EL-SPE-010 Rev A Clause 4.1 and customer confirmation.');
  await decForm.getByRole('button', { name: 'Record decision' }).click();
  await pause(450);
  await signOut();

  // Reviewer approves decision (4-eyes!)
  await signIn(USERS.rev);
  await goto(busbarRevBUrl);
  await page.getByRole('button', { name: 'Approve decision' }).click();
  await pause(450);
  await signOut();

  // Engineer moves to Action pending, adds mandatory action, marks complete
  await signIn(USERS.eng);
  await goto(busbarRevBUrl);
  await page.locator('details.step summary', { hasText: 'Go to actions' }).click();
  await page.getByRole('button', { name: 'Go to actions' }).click();
  await pause(450);
  const actForm = page.locator('form').filter({ has: page.getByRole('button', { name: 'Add action' }) });
  await actForm.locator('textarea[name="description"]').fill('Update SLD busbar rating callout to 40 kA / 1 s and attach verified fault calculation.');
  await actForm.locator('select[name="assigneeId"]').selectOption({ label: 'Arjun Mehta' });
  await actForm.getByRole('button', { name: 'Add action' }).click();
  await pause(450);
  const doneForm = page.locator('form').filter({ has: page.getByRole('button', { name: 'Mark complete' }) });
  await doneForm.locator('input[name="note"]').fill('SLD updated and verified calculation prepared.');
  await doneForm.getByRole('button', { name: 'Mark complete' }).click();
  await pause(450);
  await endCue();

  await beginCue('15-evidence-reject');
  // Move to Evidence pending & upload v1 (incomplete draft)
  await page.locator('details.step summary', { hasText: 'Go to evidence' }).click();
  await page.getByRole('button', { name: 'Go to evidence' }).click();
  await pause(450);
  const evSummary = page.locator('details.step summary', { hasText: 'Upload evidence' });
  const evForm = page.locator('form').filter({ has: page.getByRole('button', { name: 'Upload' }) });
  if (!(await evForm.locator('input[type="file"][name="file"]').isVisible().catch(() => false))) await evSummary.click();
  await evForm.locator('input[type="file"][name="file"]').setInputFiles(calcV1Pdf);
  await evForm.locator('input[name="evidenceType"]').fill('Fault calculation');
  await evForm.getByRole('button', { name: 'Upload' }).click();
  await page.getByText('SUB-01-Fault-Calc-v1.pdf').waitFor();
  await signOut();

  // Reviewer rejects v1 with reason
  await signIn(USERS.rev);
  await goto(busbarRevBUrl);
  await page.locator('table').first().locator('details.step summary', { hasText: 'Reject' }).first().click();
  const rejForm = page.locator('form').filter({ has: page.getByRole('button', { name: 'Reject evidence' }) });
  await rejForm.locator('input[name="reason"]').fill('Bus Section B verification is missing from v1.');
  await rejForm.getByRole('button', { name: 'Reject evidence' }).click();
  await page.locator('table .tag.bad', { hasText: 'Rejected' }).first().waitFor();
  await spot(page.locator('table').first(), 900);
  await signOut();

  // Engineer uploads v2 replacing E1, submits for approval (shows 4-eyes block)
  await signIn(USERS.eng);
  await goto(busbarRevBUrl);
  const evForm2 = page.locator('form').filter({ has: page.getByRole('button', { name: 'Upload' }) });
  if (!(await evForm2.locator('input[type="file"][name="file"]').isVisible().catch(() => false))) {
    await page.locator('details.step summary', { hasText: 'Upload evidence' }).click();
  }
  await evForm2.locator('input[type="file"][name="file"]').setInputFiles(calcV2Pdf);
  await evForm2.locator('input[name="evidenceType"]').fill('Fault calculation');
  await evForm2.locator('select[name="series"]').selectOption('1');
  await evForm2.getByRole('button', { name: 'Upload' }).click();
  await page.getByText('SUB-01-Fault-Calc-v2.pdf').waitFor();
  await page.getByRole('button', { name: 'Submit for approval' }).click();
  await pause(600);
  await spot(page.locator('aside .note.warn').first(), 900);
  await signOut();
  await endCue();

  // === SCENE 9: CRS Lifecycle, Excel Export & 8-Check Closure Gate ===
  await beginCue('16-crs-publish');
  await signIn(USERS.rev);
  await goto(busbarRevBUrl);
  const approveForm = page.locator('form').filter({ has: page.getByRole('button', { name: 'Approve response' }) });
  await approveForm.locator('input[name="remarks"]').fill('Verified against SUB-01-EL-SPE-010 Rev A Clause 4.1.');
  await approveForm.getByRole('button', { name: 'Approve response' }).click();
  await pause(500);
  // Show closure blocked because CRS does not cover this comment yet
  await spot(page.locator('ul.checks'), 900);

  // Generate, submit, approve, publish CRS & check Excel export link
  await goto('/crs');
  await page.getByRole('button', { name: 'Generate new version' }).click();
  await page.waitForURL(/\/crs\/\d+$/);
  const crsUrl = new URL(page.url()).pathname;
  await page.getByRole('button', { name: 'Send for review' }).click();
  await pause(400);
  await page.getByRole('button', { name: 'Approve sheet' }).click();
  await pause(400);
  await page.getByRole('button', { name: 'Publish sheet' }).click();
  await page.getByText(/This version is locked/).waitFor();
  await spot(page.locator('a', { hasText: 'Download Excel' }), 900);
  // Trigger Excel export request so audit log records EXPORT too
  await page.request.get(`${BASE_URL}/api${crsUrl}/export`).catch(() => {});
  await endCue();

  await beginCue('17-close-library');
  await goto(busbarRevBUrl);
  await spot(page.locator('ul.checks'), 900);
  const closeForm = page.locator('form').filter({ has: page.getByRole('button', { name: 'Close comment' }) });
  await closeForm.locator('input[name="governingRef"]').fill('SUB-01-EL-SPE-010 Rev A Clause 4.1');
  await closeForm.locator('textarea[name="reason"]').fill('40 kA / 1 s rating confirmed for both bus sections with verified fault calculation.');
  await closeForm.getByRole('button', { name: 'Close comment' }).click();
  await page.locator('.tag.good, .tag', { hasText: 'Closed' }).first().waitFor();
  await spot(page.locator('.title'), 700);
  await goto('/knowledge');
  await spot(page.locator('table').first(), 900);
  await signOut();
  await endCue();

  // === SCENE 10: Customer Published CRS, Audit Trail + Reopen, Platform Admin & RLS ===
  await beginCue('18-customer-crs');
  await signIn(USERS.cust);
  await goto(crsUrl);
  await spot(page.locator('.title'), 900);
  await page.evaluate(() => window.scrollBy(0, 320));
  await pause(900);
  await signOut();
  await endCue();

  await beginCue('19-audit-reopen');
  await signIn(USERS.aud);
  await goto('/audit');
  await spot(page.locator('table').first(), 1100);
  await signOut();

  // Reopen the closed comment to show knowledge entry auto-retires
  await signIn(USERS.rev);
  await goto(busbarRevBUrl);
  await page.locator('details.step summary', { hasText: 'Reopen' }).click();
  const reopenForm = page.locator('form').filter({ has: page.getByRole('button', { name: 'Reopen comment' }) });
  await reopenForm.locator('input[name="reason"]').fill('Check updated earth-bar sizing clause against revised fault calculation.');
  await reopenForm.getByRole('button', { name: 'Reopen comment' }).click();
  await page.locator('.title').getByText('Reopened').waitFor();
  await goto('/knowledge');
  await spot(page.locator('table').first(), 900);
  await signOut();
  await endCue();

  await beginCue('20-platform-rls');
  await signIn(USERS.platform);
  await page.waitForURL(/\/system/);
  await spot(page.locator('h1'), 800);
  await goto('/records');
  await spot(page.locator('h1'), 700);
  await signOut();

  await signIn(USERS.helio);
  await goto('/projects');
  await spot(page.locator('table').first(), 1200);
  await pause(900);
  await endCue(500);
} finally {
  if (activeCue) await endCue();
  await context.close();
  await browser.close();
}

// 3. Locate recorded WebM and mux with ElevenLabs audio + SRT/VTT subtitles
const rawFiles = readdirSync(rawDir).filter((f) => f.endsWith('.webm')).sort();
if (!rawFiles.length) throw new Error('No recorded WebM found.');
const rawWebm = path.join(rawDir, rawFiles[0]);
const totalVideoMs = timings.at(-1)?.endMs ?? 60000;

if (VOICEOVER) {
  const sampleRate = 44100;
  const bytesPerMs = (sampleRate * 2) / 1000;
  const chunks = [];
  let cursorMs = 0;
  for (const t of timings) {
    const gapMs = Math.max(0, t.startMs - cursorMs);
    if (gapMs > 0) chunks.push(Buffer.alloc(Math.round(gapMs * bytesPerMs) & ~1));
    const wav = wavMeta.get(t.id);
    if (wav) {
      chunks.push(wav.pcm);
      cursorMs = t.startMs + wav.durationMs;
    }
  }
  const tailMs = Math.max(0, totalVideoMs - cursorMs + 400);
  if (tailMs > 0) chunks.push(Buffer.alloc(Math.round(tailMs * bytesPerMs) & ~1));

  const voiceWav = path.join(outDir, 'full-workflow-elevenlabs.wav');
  writeWav(voiceWav, chunks);

  const srtPath = path.join(outDir, 'full-workflow.srt');
  const vttPath = path.join(outDir, 'full-workflow.vtt');
  writeFileSync(srtPath, timings.map((t, i) => `${i + 1}\n${fmtSrt(t.startMs)} --> ${fmtSrt(t.startMs + t.audioMs)}\n${t.narration}\n`).join('\n'));
  writeFileSync(vttPath, 'WEBVTT\n\n' + timings.map((t) => `${fmtVtt(t.startMs)} --> ${fmtVtt(t.startMs + t.audioMs)}\n${t.narration}\n`).join('\n'));
  writeFileSync(path.join(outDir, 'timings.json'), JSON.stringify({ totalVideoMs, cues: timings }, null, 2));

  const finalMp4 = path.join(outDir, 'full-workflow-final.mp4');
  const mux = spawnSync(ffmpeg, [
    '-y', '-i', rawWebm, '-i', voiceWav, '-i', srtPath,
    '-map', '0:v:0', '-map', '1:a:0', '-map', '2:s:0',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '22', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '128k',
    '-c:s', 'mov_text', '-metadata:s:s:0', 'language=eng',
    '-movflags', '+faststart',
    finalMp4,
  ], { stdio: 'inherit' });
  if (mux.status !== 0) throw new Error('ffmpeg mux failed.');
  console.log('FINAL VIDEO READY:', finalMp4);
} else {
  console.log('RAW VIDEO READY:', rawWebm);
}
