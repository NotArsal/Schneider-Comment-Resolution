// Professionally paced, clean-install demo recorder (v2) with:
//   - Dim-backdrop cutout spotlight + callout label on every key element
//   - Smooth animated cursor pointer + click ripple
//   - Sign-out / sign-in transitions placed cleanly OUTSIDE cue narration windows
//     (zero talking over the wrong screen or login page!)
//   - Generous human reading holds (2.5s - 7s) on every key result/warning
//   - Per-cue exact timeline manifest (`timeline-v2.json`) for frame-accurate
//     audio-locked assembly in `scripts/assemble-demo.mjs` (0 new ElevenLabs calls!)
//
// Prerequisites:
//   1. Clean DB reset: node --env-file=.env.local scripts/setup-clean-demo-db.ts
//   2. Production server running on http://127.0.0.1:3001 pointed at `ecp_full_demo`
//
// Usage:
//   node --env-file=.env.local scripts/full-demo-video-v2.mjs

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { FULL_DEMO_CUES } from './full-demo-cues.mjs';

const BASE_URL = (process.env.DEMO_URL || 'http://127.0.0.1:3001').replace(/\/$/, '');
const HEADLESS = process.env.DEMO_HEADLESS !== '0';
const ELEVENLABS_VOICE_ID = process.env.ELEVENLABS_VOICE_ID || 'JBFqnCBsd6RMkjVDRZzb';
const ELEVENLABS_MODEL_ID = process.env.ELEVENLABS_MODEL_ID || 'eleven_v4';
const PW = process.env.CLEAN_DEMO_PASSWORD || process.env.DEMO_PASSWORD;
if (!PW || PW.length < 12) throw new Error('DEMO_PASSWORD (min 12 chars) required.');

const outDir = path.resolve('storage/demo-videos/full-workflow');
const rawDir = path.join(outDir, '_raw_v2');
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

function parseWavDurationMs(filePath) {
  const buf = readFileSync(filePath);
  const fmtIdx = buf.indexOf('fmt ');
  const dataIdx = buf.indexOf('data');
  if (fmtIdx < 0 || dataIdx < 0) throw new Error(`Invalid WAV: ${filePath}`);
  const byteRate = buf.readUInt32LE(fmtIdx + 16);
  const dataSize = buf.readUInt32LE(dataIdx + 4);
  return Math.round((dataSize / byteRate) * 1000);
}

// Verify ALL 20 ElevenLabs cached WAVs exist (0 new API calls!)
const cueMap = new Map();
for (const c of FULL_DEMO_CUES) {
  const hash = createHash('sha256')
    .update(JSON.stringify({ voice: ELEVENLABS_VOICE_ID, model: ELEVENLABS_MODEL_ID, text: c.narration }))
    .digest('hex')
    .slice(0, 12);
  const wavPath = path.join(cacheDir, `${c.id}-${hash}.wav`);
  if (!existsSync(wavPath)) throw new Error(`Missing cached ElevenLabs audio: ${wavPath}`);
  cueMap.set(c.id, { ...c, wavPath, audioMs: parseWavDurationMs(wavPath) });
}
console.log(`Loaded ${cueMap.size} cached ElevenLabs WAV clips (0 API calls).`);

const health = await fetch(`${BASE_URL}/api/health`).catch(() => null);
if (!health?.ok) throw new Error(`App is not healthy at ${BASE_URL}/api/health`);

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

const { chromium } = await loadPlaywright();
const executablePath = findChromiumExecutable();
const browser = await chromium.launch({ headless: HEADLESS, ...(executablePath ? { executablePath } : {}) });
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  recordVideo: { dir: rawDir, size: { width: 1440, height: 900 } },
});

// Safe, non-looping visual overlay: chapter pill + dim-backdrop spotlight + callout label + smooth pointer + click ripple
await context.addInitScript(() => {
  window.__demoHud = window.__demoHud || { scene: '', role: '', caption: '' };
  window.__demoSpot = window.__demoSpot || null;
  window.__demoCursor = window.__demoCursor || { x: 720, y: 450 };

  const mount = () => {
    if (!document.body) return;
    if (!document.getElementById('demo-hud-root')) {
      const hud = document.createElement('div');
      hud.id = 'demo-hud-root';
      hud.style.cssText = 'position:fixed;left:12px;bottom:10px;max-width:204px;background:rgba(8,23,17,0.94);color:#eef5f0;border:1px solid rgba(61,205,88,0.65);border-left:4px solid #3dcd58;border-radius:4px;padding:7px 10px;font-family:"Segoe UI",system-ui,sans-serif;font-size:11.5px;line-height:1.3;box-shadow:0 6px 18px rgba(0,0,0,0.3);z-index:2147483645;pointer-events:none;display:none;';
      hud.innerHTML = '<div><span id="demo-hud-scene" style="background:#3dcd58;color:#082016;font-weight:700;font-size:10px;padding:1px 7px;border-radius:999px"></span></div><div id="demo-hud-role" style="color:#9fe8ae;font-weight:600;font-size:11px;margin-top:3px"></div><div id="demo-hud-caption" style="color:#e3eee7;font-size:10.5px;margin-top:2px"></div>';
      document.body.appendChild(hud);
    }
    if (!document.getElementById('demo-spot-ring')) {
      const ring = document.createElement('div');
      ring.id = 'demo-spot-ring';
      ring.style.cssText = 'position:fixed;display:none;border:3px solid #3dcd58;border-radius:8px;box-shadow:0 0 0 9999px rgba(6,18,12,0.40), 0 0 24px rgba(61,205,88,0.45);z-index:2147483642;pointer-events:none;transition:all 240ms cubic-bezier(.22,.61,.36,1);';
      document.body.appendChild(ring);
    }
    if (!document.getElementById('demo-spot-label')) {
      const lbl = document.createElement('div');
      lbl.id = 'demo-spot-label';
      lbl.style.cssText = 'position:fixed;display:none;background:#092016;color:#f3faf5;border:1.5px solid #3dcd58;border-radius:999px;padding:5px 14px;font-family:"Segoe UI",system-ui,sans-serif;font-size:12.5px;font-weight:600;letter-spacing:0.01em;box-shadow:0 8px 24px rgba(0,0,0,0.4);z-index:2147483644;pointer-events:none;white-space:nowrap;';
      document.body.appendChild(lbl);
    }
    if (!document.getElementById('demo-cursor')) {
      const cur = document.createElement('div');
      cur.id = 'demo-cursor';
      cur.style.cssText = 'position:fixed;left:720px;top:450px;width:18px;height:18px;margin:-4px 0 0 -4px;border-radius:50%;background:rgba(61,205,88,0.92);border:2.5px solid #ffffff;box-shadow:0 2px 10px rgba(0,0,0,0.45);z-index:2147483647;pointer-events:none;transition:left 320ms cubic-bezier(.22,.61,.36,1), top 320ms cubic-bezier(.22,.61,.36,1), transform 140ms ease;';
      document.body.appendChild(cur);
    }
  };

  window.__renderHud = (s) => {
    mount();
    if (s) window.__demoHud = s;
    const st = window.__demoHud;
    const el = document.getElementById('demo-hud-root');
    if (!el) return;
    el.style.display = st.caption ? 'block' : 'none';
    document.getElementById('demo-hud-scene').textContent = st.scene || '';
    document.getElementById('demo-hud-role').textContent = st.role || '';
    document.getElementById('demo-hud-caption').textContent = st.caption || '';
  };

  window.__renderSpot = (rect, labelText) => {
    mount();
    const ring = document.getElementById('demo-spot-ring');
    const lbl = document.getElementById('demo-spot-label');
    if (!ring || !lbl) return;
    if (!rect) {
      ring.style.display = 'none';
      lbl.style.display = 'none';
      return;
    }
    const pad = 6;
    const x = Math.max(4, rect.x - pad);
    const y = Math.max(4, rect.y - pad);
    const w = Math.min(window.innerWidth - x - 4, rect.width + pad * 2);
    const h = Math.min(window.innerHeight - y - 4, rect.height + pad * 2);
    ring.style.display = 'block';
    ring.style.left = `${x}px`;
    ring.style.top = `${y}px`;
    ring.style.width = `${w}px`;
    ring.style.height = `${h}px`;
    if (labelText) {
      lbl.textContent = labelText;
      lbl.style.display = 'block';
      const ly = y > 46 ? y - 38 : Math.min(window.innerHeight - 40, y + h + 10);
      const lx = Math.max(16, Math.min(window.innerWidth - 420, x));
      lbl.style.left = `${lx}px`;
      lbl.style.top = `${ly}px`;
    } else {
      lbl.style.display = 'none';
    }
  };

  window.__moveCursor = (x, y) => {
    mount();
    const c = document.getElementById('demo-cursor');
    if (!c) return;
    c.style.left = `${x}px`;
    c.style.top = `${y}px`;
  };

  window.__clickPulse = () => {
    const c = document.getElementById('demo-cursor');
    if (!c) return;
    c.style.transform = 'scale(0.68)';
    setTimeout(() => { c.style.transform = 'scale(1)'; }, 180);
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
});

const page = await context.newPage();
page.setDefaultTimeout(25000);
const recordingStartMs = Date.now();
const nowMs = () => Date.now() - recordingStartMs;
const pause = (ms) => page.waitForTimeout(ms);

let hudState = { scene: '', role: '', caption: '' };
const segments = [];
let activeSeg = null;

async function syncHud() {
  await page.evaluate((s) => window.__renderHud && window.__renderHud(s), hudState).catch(() => {});
}

async function clearSpot() {
  await page.evaluate(() => window.__renderSpot && window.__renderSpot(null)).catch(() => {});
}

async function smoothClick(locator, preMs = 280) {
  const el = locator.first();
  await el.scrollIntoViewIfNeeded().catch(() => {});
  await pause(120);
  const box = await el.boundingBox().catch(() => null);
  if (box) {
    await page.evaluate(([x, y]) => window.__moveCursor && window.__moveCursor(x, y), [box.x + box.width / 2, box.y + box.height / 2]).catch(() => {});
    await pause(preMs);
    await page.evaluate(() => window.__clickPulse && window.__clickPulse()).catch(() => {});
    await pause(120);
  }
  await el.click();
}

async function centerAndSpot(locator, labelText, holdMs = 2600) {
  const el = locator.first();
  await el.scrollIntoViewIfNeeded().catch(() => {});
  await pause(120);
  // Center element vertically when taller/lower on screen for clean framing
  await el.evaluate((node) => {
    const r = node.getBoundingClientRect();
    const targetY = window.scrollY + r.top - Math.max(90, (window.innerHeight - r.height) / 2);
    if (r.top < 70 || r.bottom > window.innerHeight - 60) window.scrollTo({ top: Math.max(0, targetY), behavior: 'instant' });
  }).catch(() => {});
  await pause(220);
  const box = await el.boundingBox().catch(() => null);
  if (box) {
    await page.evaluate(([x, y]) => window.__moveCursor && window.__moveCursor(x, y), [Math.min(1410, box.x + box.width - 18), Math.min(870, box.y + Math.min(28, box.height / 2))]).catch(() => {});
    await page.evaluate(([r, t]) => window.__renderSpot && window.__renderSpot(r, t), [box, labelText]).catch(() => {});
    await pause(holdMs);
    await clearSpot();
    await pause(220);
  }
}

function startSegment(id) {
  if (activeSeg) throw new Error(`Segment ${activeSeg.id} was not ended before starting ${id}`);
  const c = cueMap.get(id);
  if (!c) throw new Error(`Unknown cue id: ${id}`);
  activeSeg = {
    id: c.id,
    scene: c.scene,
    role: c.role,
    caption: c.caption,
    narration: c.narration,
    wavPath: c.wavPath,
    audioMs: c.audioMs,
    startMs: nowMs(),
    endMs: null,
  };
  hudState = { scene: c.scene, role: c.role, caption: c.caption };
  console.log(`[SEG ${c.id}] audio=${(c.audioMs / 1000).toFixed(1)}s — ${c.caption}`);
  return syncHud();
}

async function endSegment(holdBeforeCutMs = 600) {
  if (!activeSeg) return;
  await clearSpot();
  if (holdBeforeCutMs > 0) await pause(holdBeforeCutMs);
  activeSeg.endMs = nowMs();
  const durS = ((activeSeg.endMs - activeSeg.startMs) / 1000).toFixed(1);
  console.log(`  -> closed [${activeSeg.id}] video=${durS}s vs audio=${(activeSeg.audioMs / 1000).toFixed(1)}s`);
  segments.push(activeSeg);
  activeSeg = null;
}

async function goto(urlPath) {
  await page.goto(`${BASE_URL}${urlPath}`, { waitUntil: 'networkidle' });
  await syncHud();
}

async function signIn(email) {
  await goto('/login');
  await page.locator('input[name="email"]').fill(email);
  await page.locator('input[name="password"]').fill(PW);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
  await page.waitForLoadState('networkidle');
  await syncHud();
}

async function signOut() {
  await clearSpot();
  await page.locator('.who button', { hasText: 'Sign out' }).click();
  await page.waitForURL(/\/login/);
  await page.waitForLoadState('networkidle');
  await syncHud();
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
let sldDocId = '';
let busbarRevAUrl = '';
let busbarRevBUrl = '';
let crsUrl = '';

try {
  // ─── CUE 01: Clean Blank Install (NO demo buttons, NO preloaded data) ───
  await goto('/login');
  await startSegment('01-blank-start');
  await centerAndSpot(page.locator('.panel'), 'Production sign-in — zero demo buttons', 4500);
  await page.locator('input[name="email"]').fill(USERS.admin);
  await pause(400);
  await page.locator('input[name="password"]').fill(PW);
  await pause(300);
  await smoothClick(page.getByRole('button', { name: 'Sign in' }));
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
  await page.waitForLoadState('networkidle');
  await syncHud();
  await centerAndSpot(page.locator('main .figures, main h1').first(), 'Empty install — 0 projects, 0 comments', 5000);
  await endSegment(400);

  // ─── SETUP CUSTOMERS & USERS LIVE (fast off-audio setup, THEN show clean tables in Cue 02) ───
  await goto('/admin');
  await page.locator('details summary', { hasText: 'Add a customer' }).click();
  const custForm = page.locator('form').filter({ has: page.getByRole('button', { name: 'Add customer' }) });
  for (const name of ['Northgrid Utilities', 'Helio Data Centers']) {
    await custForm.locator('input[name="name"]').fill(name);
    await custForm.getByRole('button', { name: 'Add customer' }).click();
    await page.locator('strong', { hasText: name }).waitFor();
  }
  const userForm = page.locator('form').filter({ has: page.getByRole('button', { name: 'Add user' }) });
  for (const [name, email, role, custLabel] of [
    ['Priya Nair', USERS.pm, 'PROJECT_MANAGER', ''],
    ['Arjun Mehta', USERS.eng, 'ENGINEER', ''],
    ['Meera Iyer', USERS.rev, 'REVIEWER', ''],
    ['Rohan Deshmukh', USERS.cust, 'CUSTOMER', 'Northgrid Utilities'],
    ['Vikram Rao', USERS.aud, 'AUDITOR', ''],
    ['Dev Kulkarni', USERS.helio, 'ENGINEER', ''],
  ]) {
    await userForm.locator('input[name="name"]').fill(name);
    await userForm.locator('input[name="email"]').fill(email);
    await userForm.locator('select[name="role"]').selectOption(role);
    if (custLabel) await userForm.locator('select[name="customerId"]').selectOption({ label: custLabel });
    else await userForm.locator('select[name="customerId"]').selectOption('');
    await userForm.locator('input[name="password"]').fill(PW);
    await userForm.getByRole('button', { name: 'Add user' }).click();
    await page.getByRole('cell', { name: email }).waitFor();
  }
  await signOut();

  // PM creates both projects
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
  await signOut();

  // Admin grants memberships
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
  };
  await grant('SUB-01', 'Arjun Mehta, Engineer', false, false);
  await grant('SUB-01', 'Meera Iyer, Reviewer', false, true);
  await grant('SUB-01', 'Rohan Deshmukh, Customer', false, false);
  await grant('SUB-01', 'Vikram Rao, Auditor', false, false);
  await grant('DC-01', 'Dev Kulkarni, Engineer', false, false);

  // ─── CUE 02: Show the live-created Customers, Users & Project Access tables cleanly ───
  await startSegment('02-admin-setup');
  await centerAndSpot(page.locator('table').nth(0), '6 named role accounts created live', 5200);
  await centerAndSpot(page.locator('table').nth(1), 'Two isolated customers: Northgrid & Helio', 4800);
  await centerAndSpot(page.locator('table').nth(2), 'Role-based project access (Meera: May close)', 5200);
  await endSegment(400);
  await signOut();

  // ─── SETUP DOCS & INDEX PDF, THEN SHOW CUE 03 CLEARLY ───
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

  const speItem = page.locator('.item').filter({ has: page.getByRole('heading', { name: 'SUB-01-EL-SPE-010' }) });
  await speItem.locator('details summary', { hasText: 'Approval and AI copy' }).click();
  await speItem.getByRole('button', { name: 'Record as approved in the EDMS' }).click();
  await pause(300);
  const refInput = speItem.locator('input[type="file"][name="file"]');
  if (!(await refInput.isVisible().catch(() => false))) await speItem.locator('details summary', { hasText: 'Approval and AI copy' }).click();
  await refInput.setInputFiles(specPdf);
  await speItem.getByRole('button', { name: 'Add AI copy' }).click();
  for (let i = 0; i < 20; i++) {
    await pause(800);
    await page.reload({ waitUntil: 'networkidle' });
    if (await page.locator('.item').filter({ has: page.getByRole('heading', { name: 'SUB-01-EL-SPE-010' }) }).getByText('In use').isVisible().catch(() => false)) break;
  }

  // ─── CUE 03: Documents & Approved AI Spec PDF ───
  await startSegment('03-pm-docs');
  await centerAndSpot(page.locator('.item').filter({ has: page.getByRole('heading', { name: 'SUB-01-EL-SLD-001' }) }), 'Rev A drawing registered with EDMS link', 5200);
  await centerAndSpot(page.locator('.item').filter({ has: page.getByRole('heading', { name: 'SUB-01-EL-SPE-010' }) }), 'Approved specification PDF indexed — In use', 6200);
  await endSegment(400);

  // ─── CUE 04: 10 MB PDF Guardrail (Obs #7) ───
  await goto('/comments/import');
  const importForm = page.locator('main form').first();
  await importForm.locator('select').nth(0).selectOption({ label: 'SUB-01, 33 kV Substation Upgrade' });
  await startSegment('04-pdf-guardrail');
  await importForm.locator('input[type="file"]').setInputFiles(fullPdf);
  await importForm.locator('select').nth(1).selectOption({ label: 'SUB-01-EL-SLD-001 Rev A' });
  await importForm.locator('select').nth(2).selectOption('Electrical');
  await pause(800);
  await smoothClick(importForm.getByRole('button', { name: 'Check file' }));
  await page.locator('p.alert').waitFor();
  await centerAndSpot(page.locator('p.alert'), '17.8 MB PDF cleanly refused (> 10 MB limit)', 7500);
  await endSegment(400);

  // ─── CUE 05: Live Excerpt PDF Import ───
  await importForm.locator('input[type="file"]').setInputFiles(excerptPdf);
  await importForm.locator('select').nth(1).selectOption({ label: 'SUB-01-EL-SLD-001 Rev A' });
  await importForm.locator('select').nth(2).selectOption('Electrical');
  await importForm.getByRole('button', { name: 'Check file' }).click();
  await page.getByText(/rows? checked/i).waitFor();
  const firstCheck = page.locator('tbody input[type="checkbox"]:not(:disabled)').first();
  if (!(await firstCheck.isChecked())) await firstCheck.click();

  await startSegment('05-pdf-import');
  await centerAndSpot(page.locator('main table').first(), 'Sticky-note comments extracted with page & author', 6800);
  await smoothClick(page.getByRole('button', { name: /Import \d+ comment/i }));
  await page.waitForURL(/\/comments\?project=/);
  await page.waitForLoadState('networkidle');
  await syncHud();
  await centerAndSpot(page.locator('main table').first(), 'Confirmed comments imported onto Rev A', 4500);
  await endSegment(400);
  await signOut();

  // ─── CUE 06: Customer Workspace & Rev A Comments ───
  await signIn(USERS.cust);
  await startSegment('06-customer-reva');
  await centerAndSpot(page.locator('aside.side'), 'Customer view — no AI, Library, or Admin tools', 4200);
  await goto('/comments/new');
  await page.locator('select[name="revisionId"]').selectOption({ label: 'SUB-01-EL-SLD-001 Rev A' });
  await page.locator('textarea[name="text"]').fill('Busbar short-time withstand rating of 31.5 kA on Switchgear Bus Section A is lower than the 40 kA fault level specified.');
  await page.locator('textarea[name="proposedResolution"]').fill('Confirm 40 kA for 1 second withstand rating on the single line diagram and provide fault calculation.');
  await page.locator('select[name="discipline"]').selectOption('Electrical');
  await page.locator('input[name="location"]').fill('Sheet 2, Bus Section A');
  await page.locator('input[name="dueDate"]').fill(nextWeekIso);
  await page.locator('input[name="externalId"]').fill('EXT-101');
  await pause(700);
  await smoothClick(page.getByRole('button', { name: 'Create comment' }));
  await page.waitForURL(/\/comments\/\d+$/);
  busbarRevAUrl = new URL(page.url()).pathname;
  await syncHud();
  await centerAndSpot(page.locator('.title'), 'EXT-101 bound strictly to Rev A', 2600);

  await goto('/comments/new');
  await page.locator('select[name="revisionId"]').selectOption({ label: 'SUB-01-EL-SLD-001 Rev A' });
  await page.locator('textarea[name="text"]').fill('Transformer foundation anchor bolt embedment depth is not shown on the structural drawing.');
  await page.locator('select[name="discipline"]').selectOption('Structural');
  await page.locator('input[name="location"]').fill('Section A-A');
  await page.locator('input[name="externalId"]').fill('EXT-102');
  await smoothClick(page.getByRole('button', { name: 'Create comment' }));
  await page.waitForURL(/\/comments\/\d+$/);
  await syncHud();
  await centerAndSpot(page.locator('.title'), 'EXT-102 anchor-bolt comment on Rev A', 2600);
  await endSegment(400);
  await signOut();

  // ─── CUE 07: PM Registers Rev B & Carries EXT-101 Forward ───
  await signIn(USERS.pm);
  await goto(`${subProjectUrl}?tab=documents`);
  const sldItem = page.locator('.item').filter({ has: page.getByRole('heading', { name: 'SUB-01-EL-SLD-001' }) });
  await sldItem.locator('details summary', { hasText: 'Register a new revision' }).click();
  const revForm = sldItem.locator('form').filter({ has: page.getByRole('button', { name: 'Register revision' }) });
  await revForm.locator('input[name="rev"]').fill('B');
  await revForm.locator('input[name="changeSummary"]').fill('Updated after customer Rev A review');
  await revForm.getByRole('button', { name: 'Register revision' }).click();
  await sldItem.getByText('Rev B').waitFor();
  const cmpHref = await sldItem.locator('a', { hasText: 'Compare revisions' }).getAttribute('href');
  sldDocId = cmpHref ? new URL(cmpHref, BASE_URL).searchParams.get('doc') || '' : '';

  await startSegment('07-revb-carry');
  await centerAndSpot(sldItem, 'Rev B current — Rev A automatically Superseded', 4400);
  await goto(subProjectUrl);
  await centerAndSpot(page.locator('main section').filter({ hasText: 'Open comments on superseded revisions' }), 'Open comments on Rev A flagged automatically', 4400);
  await goto(busbarRevAUrl);
  await smoothClick(page.getByRole('button', { name: 'Carry forward' }));
  await page.waitForURL((u) => u.pathname !== busbarRevAUrl && /\/comments\/\d+$/.test(u.pathname));
  busbarRevBUrl = new URL(page.url()).pathname;
  await page.waitForLoadState('networkidle');
  await syncHud();
  await centerAndSpot(page.locator('.title'), 'Linked Rev B copy created — Rev A history kept', 4800);
  await endSegment(400);

  // Assign busbar Rev B copy to Arjun Mehta (off-audio clean setup)
  const assignForm = page.locator('form').filter({ has: page.getByRole('button', { name: 'Assign' }) }).first();
  if (await assignForm.isVisible().catch(() => false)) {
    await assignForm.locator('select[name="responsibleId"]').selectOption({ label: 'Arjun Mehta' });
    await assignForm.locator('input[name="dueDate"]').fill(tomorrowIso);
    await assignForm.getByRole('button', { name: 'Assign' }).click();
    await pause(500);
  }
  await signOut();

  // ─── CUE 08: Cross-Revision EXACT Duplicate Blocked (Obs #2) ───
  await signIn(USERS.cust);
  await goto('/comments/new');
  await page.locator('select[name="revisionId"]').selectOption({ label: 'SUB-01-EL-SLD-001 Rev B' });
  await page.locator('textarea[name="text"]').fill('Transformer foundation anchor bolt embedment depth is not shown on the structural drawing.');
  await page.locator('select[name="discipline"]').selectOption('Structural');
  await page.locator('input[name="externalId"]').fill('EXT-102');
  await page.getByRole('button', { name: 'Create comment' }).click();
  await page.getByText('Matching comment found').waitFor();

  await startSegment('08-dup-exact');
  await centerAndSpot(page.locator('.note.warn').first(), 'Blocked: same external ID on Rev A (different revision)', 9500);
  await centerAndSpot(page.locator('button', { hasText: 'Create anyway' }), 'Locked until engineer confirms — no silent merge', 4000);
  await endSegment(400);

  // ─── CUE 09: Cross-Revision PARAPHRASED Duplicate + Genuinely New SCADA Comment ───
  await page.locator('input[name="externalId"]').fill('');
  await page.locator('textarea[name="text"]').fill('The embedment depth for anchor bolts on the transformer foundation is missing from the drawing.');
  await pause(250);
  await page.getByRole('button', { name: 'Create comment' }).click();
  await page.getByText('Matching comment found').waitFor();

  await startSegment('09-dup-semantic');
  await centerAndSpot(page.locator('.note.warn').first(), 'Paraphrase caught: similar wording on Rev A (90% match)', 8500);
  // Show genuinely new SCADA comment submitting cleanly
  await page.locator('textarea[name="text"]').fill('Confirm SCADA Modbus TCP register map for breaker remote trip alarms and status indication.');
  await page.locator('select[name="discipline"]').selectOption('Instrumentation & Control');
  await page.locator('input[name="externalId"]').fill('EXT-201');
  await pause(400);
  await smoothClick(page.getByRole('button', { name: 'Create comment' }));
  await page.waitForURL(/\/comments\/\d+$/);
  await syncHud();
  await centerAndSpot(page.locator('.title'), 'New SCADA comment accepted cleanly (no false positive)', 3800);
  await endSegment(400);
  await signOut();

  // ─── CUE 10: Document Revision Comparison View (Obs #1) ───
  await signIn(USERS.pm);
  await goto(`${subProjectUrl}/compare${sldDocId ? `?doc=${sldDocId}` : ''}`);
  await startSegment('10-rev-compare');
  await centerAndSpot(page.locator('.figures'), 'KPI counts: Rev A vs Rev B summary', 3600);
  for (const [tabLabel, callout, hold] of [
    ['Repeated', 'Repeated: carried forward from CMT-00007 on Rev A', 3800],
    ['New', 'New on Rev B: EXT-201 SCADA comment', 2600],
    ['Unresolved', 'Unresolved comments still open on Rev A', 2600],
    ['Superseded', 'Superseded original linked forward to Rev B', 2600],
  ]) {
    const link = page.locator('nav.subnav a', { hasText: tabLabel }).first();
    if (await link.isVisible().catch(() => false)) {
      await smoothClick(link, 200);
      await page.waitForLoadState('networkidle');
      await syncHud();
      await centerAndSpot(page.locator('main section').first(), callout, hold);
    }
  }
  await endSegment(400);
  await signOut();

  // ─── CUE 11: AI Classification (Offline, Calibrated 2-Voter Confidence) ───
  await signIn(USERS.eng);
  await goto(busbarRevBUrl);
  await page.getByRole('button', { name: 'Start review' }).click();
  await pause(450);
  const aiPanel = page.locator('aside section').filter({ hasText: 'Assistant' });
  await aiPanel.locator('details summary').first().click();
  await aiPanel.getByRole('button', { name: 'Suggest classification' }).click();
  const classifyCard = page.locator('article.ai').filter({ hasText: 'Suggested classification' }).first();
  await classifyCard.waitFor({ timeout: 25000 });

  await startSegment('11-ai-classify');
  await centerAndSpot(classifyCard, 'Calibrated confidence — human must click Accept', 8200);
  await smoothClick(classifyCard.getByRole('button', { name: 'Accept' }));
  await page.locator('.title').getByText('Classified').waitFor();
  await centerAndSpot(page.locator('.title'), 'Comment moved to Classified after approval', 3600);
  await endSegment(400);

  // ─── CUE 12: Offline Grounded AI Draft & Human Modification ───
  if (!(await aiPanel.getByRole('button', { name: 'Draft a response' }).isVisible().catch(() => false))) {
    await aiPanel.locator('details summary').first().click();
  }
  await aiPanel.getByRole('button', { name: 'Draft a response' }).click();
  const draftCard = page.locator('article.ai').filter({ hasText: 'Suggested response' }).first();
  await draftCard.waitFor({ timeout: 25000 });
  const srcDetails = draftCard.locator('details summary', { hasText: 'Sources used' });
  if (await srcDetails.isVisible().catch(() => false)) await srcDetails.click();

  await startSegment('12-ai-draft');
  await centerAndSpot(draftCard, 'Offline draft citing approved SPE-010 Rev A [D1]', 8200);
  await draftCard.locator('select[name="disposition"]').selectOption('ACCEPTED');
  await draftCard.locator('textarea[name="body"]').fill(
    'Comment noted. Per approved project specification SUB-01-EL-SPE-010 Rev A Clause 4.1, the 33 kV switchgear busbar short-time withstand rating will be confirmed at 40 kA for 1 second across Bus Section A and Bus Section B, supported by the verified fault level calculation.',
  );
  await pause(600);
  await smoothClick(draftCard.getByRole('button', { name: 'Save modified version' }));
  await pause(700);
  await centerAndSpot(page.locator('main section').filter({ hasText: 'Latest response' }), 'Saved as AI-assisted · modified version', 4500);
  await endSegment(400);

  // ─── CUE 13: Clarification Q&A (Drafts Hidden From Customer) ───
  await page.locator('details.step summary', { hasText: 'Ask for clarification' }).click();
  await page.locator('textarea[name="question"]').fill('Please confirm whether 40 kA for 1 s applies to both Bus Section A and Bus Section B.');
  await page.getByRole('button', { name: 'Send question' }).click();
  await pause(450);
  await signOut();

  await signIn(USERS.cust);
  await goto(busbarRevBUrl);
  await startSegment('13-clarification');
  await centerAndSpot(page.locator('main section').filter({ hasText: 'Response' }), 'Unapproved internal draft stays hidden from Customer', 3600);
  await centerAndSpot(page.locator('.item').filter({ hasText: 'Please confirm whether 40 kA' }), 'Customer answers open clarification question', 3400);
  await page.locator('textarea[name="answer"]').fill('Confirmed: 40 kA for 1 second applies to both Bus Section A and Bus Section B.');
  await smoothClick(page.getByRole('button', { name: 'Send answer' }));
  await pause(500);
  await centerAndSpot(page.locator('.item').filter({ hasText: 'Confirmed: 40 kA' }), 'Answer recorded in UTC with attribution', 3000);
  await endSegment(400);
  await signOut();

  // Engineer resolves clarification off-audio
  await signIn(USERS.eng);
  await goto(busbarRevBUrl);
  await page.getByRole('button', { name: 'Mark resolved' }).click();
  await pause(400);

  // ─── CUE 14: Decision Approval & Mandatory Action (No Skipped Stages) ───
  await page.locator('details.step summary', { hasText: 'Go to decision' }).click();
  await page.getByRole('button', { name: 'Go to decision' }).click();
  await pause(400);
  const decForm = page.locator('form').filter({ has: page.getByRole('button', { name: 'Record decision' }) });
  await decForm.locator('textarea[name="body"]').fill('Upgrade both Bus Section A and B short-time withstand rating to 40 kA / 1 s.');
  await decForm.locator('textarea[name="rationale"]').fill('Aligns with SUB-01-EL-SPE-010 Rev A Clause 4.1 and customer confirmation.');
  await decForm.getByRole('button', { name: 'Record decision' }).click();
  await pause(400);
  await signOut();

  await signIn(USERS.rev);
  await goto(busbarRevBUrl);
  await startSegment('14-decision-action');
  await centerAndSpot(page.locator('.item').filter({ hasText: 'Upgrade both Bus Section' }), 'Independent Reviewer approves technical decision', 3400);
  await smoothClick(page.getByRole('button', { name: 'Approve decision' }));
  await pause(400);
  await page.locator('details.step summary', { hasText: 'Go to actions' }).click();
  await smoothClick(page.getByRole('button', { name: 'Go to actions' }));
  await pause(400);
  const actForm = page.locator('form').filter({ has: page.getByRole('button', { name: 'Add action' }) });
  await actForm.locator('textarea[name="description"]').fill('Update SLD busbar rating callout to 40 kA / 1 s and attach verified fault calculation.');
  await actForm.locator('select[name="assigneeId"]').selectOption({ label: 'Arjun Mehta' });
  await actForm.getByRole('button', { name: 'Add action' }).click();
  await pause(400);
  const doneForm = page.locator('form').filter({ has: page.getByRole('button', { name: 'Mark complete' }) });
  await doneForm.locator('input[name="note"]').fill('SLD updated and verified calculation prepared.');
  await smoothClick(doneForm.getByRole('button', { name: 'Mark complete' }));
  await pause(400);
  await centerAndSpot(page.locator('.item').filter({ hasText: 'Update SLD busbar rating' }), 'Mandatory follow-up action marked Done', 3400);
  await endSegment(400);
  await signOut();

  // ─── CUE 15: Evidence Reject v1 -> Replace v2 -> Four-Eyes Guard ───
  await signIn(USERS.eng);
  await goto(busbarRevBUrl);
  await page.locator('details.step summary', { hasText: 'Go to evidence' }).click();
  await page.getByRole('button', { name: 'Go to evidence' }).click();
  await pause(400);
  const evForm = page.locator('form').filter({ has: page.getByRole('button', { name: 'Upload' }) });
  if (!(await evForm.locator('input[type="file"][name="file"]').isVisible().catch(() => false))) await page.locator('details.step summary', { hasText: 'Upload evidence' }).click();
  await evForm.locator('input[type="file"][name="file"]').setInputFiles(calcV1Pdf);
  await evForm.locator('input[name="evidenceType"]').fill('Fault calculation');
  await evForm.getByRole('button', { name: 'Upload' }).click();
  await page.getByText('SUB-01-Fault-Calc-v1.pdf').waitFor();
  await signOut();

  await signIn(USERS.rev);
  await goto(busbarRevBUrl);
  await page.locator('table').first().locator('details.step summary', { hasText: 'Reject' }).first().click();
  const rejForm = page.locator('form').filter({ has: page.getByRole('button', { name: 'Reject evidence' }) });
  await rejForm.locator('input[name="reason"]').fill('Bus Section B verification is missing from v1.');
  await rejForm.getByRole('button', { name: 'Reject evidence' }).click();
  await page.locator('table .tag.bad', { hasText: 'Rejected' }).first().waitFor();

  await startSegment('15-evidence-reject');
  await centerAndSpot(page.locator('main table').first(), 'Evidence v1 rejected with written reason', 4800);
  await endSegment(250);
  await signOut();

  // Upload v2 & submit for approval -> hold spotlight on 4-eyes guard (appended as extraClip onto cue 15!)
  await signIn(USERS.eng);
  await goto(busbarRevBUrl);
  const evForm2 = page.locator('form').filter({ has: page.getByRole('button', { name: 'Upload' }) });
  if (!(await evForm2.locator('input[type="file"][name="file"]').isVisible().catch(() => false))) await page.locator('details.step summary', { hasText: 'Upload evidence' }).click();
  await evForm2.locator('input[type="file"][name="file"]').setInputFiles(calcV2Pdf);
  await evForm2.locator('input[name="evidenceType"]').fill('Fault calculation');
  await evForm2.locator('select[name="series"]').selectOption('1');
  await evForm2.getByRole('button', { name: 'Upload' }).click();
  await page.getByText('SUB-01-Fault-Calc-v2.pdf').waitFor();
  await page.getByRole('button', { name: 'Submit for approval' }).click();
  await pause(500);
  const feStart = nowMs();
  await centerAndSpot(page.locator('main table').first(), 'Evidence v2 uploaded replacing rejected v1', 3800);
  await centerAndSpot(page.locator('aside .note.warn').first(), 'Four-eyes guard: author cannot self-approve', 4800);
  const feEnd = nowMs();
  segments.at(-1).extraClip = { startMs: feStart, endMs: feEnd };
  await signOut();

  // Note: cue 15 already captured v1 rejection; append a tiny beat showing v2 + 4-eyes before cue 16!
  await signIn(USERS.rev);
  await goto(busbarRevBUrl);
  const approveForm = page.locator('form').filter({ has: page.getByRole('button', { name: 'Approve response' }) });
  await approveForm.locator('input[name="remarks"]').fill('Verified against SUB-01-EL-SPE-010 Rev A Clause 4.1.');
  await approveForm.getByRole('button', { name: 'Approve response' }).click();
  await pause(500);

  // ─── CUE 16: Closure Blocked Before CRS -> Generate, Approve, Publish & Excel Export ───
  await startSegment('16-crs-publish');
  await centerAndSpot(page.locator('ul.checks'), 'Closure blocked — approved CRS still missing', 4600);
  await goto('/crs');
  await smoothClick(page.getByRole('button', { name: 'Generate new version' }));
  await page.waitForURL(/\/crs\/\d+$/);
  crsUrl = new URL(page.url()).pathname;
  await syncHud();
  await smoothClick(page.getByRole('button', { name: 'Send for review' }));
  await pause(450);
  await smoothClick(page.getByRole('button', { name: 'Approve sheet' }));
  await pause(450);
  await smoothClick(page.getByRole('button', { name: 'Publish sheet' }));
  await page.getByText(/This version is locked/).waitFor();
  await page.request.get(`${BASE_URL}/api${crsUrl}/export`).catch(() => {});
  await centerAndSpot(page.locator('.title'), 'Published & DB-locked — Excel export ready', 5600);
  await endSegment(400);

  // ─── CUE 17: All 8 Closure Checks Green -> Closed -> Draft Library ───
  await goto(busbarRevBUrl);
  await startSegment('17-close-library');
  await centerAndSpot(page.locator('ul.checks'), 'All 8 mandatory closure checks green', 5000);
  const closeForm = page.locator('form').filter({ has: page.getByRole('button', { name: 'Close comment' }) });
  await closeForm.locator('input[name="governingRef"]').fill('SUB-01-EL-SPE-010 Rev A Clause 4.1');
  await closeForm.locator('textarea[name="reason"]').fill('40 kA / 1 s rating confirmed for both bus sections with verified fault calculation.');
  await smoothClick(closeForm.getByRole('button', { name: 'Close comment' }));
  await page.locator('.title .tag', { hasText: 'Closed' }).waitFor();
  await centerAndSpot(page.locator('.title'), 'Comment closed with governing specification', 3200);
  await goto('/knowledge');
  await centerAndSpot(page.locator('main table').first(), 'Starts as Draft — excluded from AI until approved', 5500);
  await endSegment(400);
  await signOut();

  // ─── CUE 18: Customer Reads Published CRS Only ───
  await signIn(USERS.cust);
  await goto(crsUrl);
  await startSegment('18-customer-crs');
  await centerAndSpot(page.locator('.title'), 'Locked published CRS visible to Customer', 4200);
  await centerAndSpot(page.locator('main section').nth(1), 'Approved response & Q&A — internal evidence hidden', 6000);
  await endSegment(400);
  await signOut();

  // ─── CUE 19: Immutable Audit Trail + Reopen Retires Knowledge Entry ───
  await signIn(USERS.aud);
  await goto('/audit');
  await startSegment('19-audit-reopen');
  await centerAndSpot(page.locator('main table').first(), 'Append-only UTC audit trail (every action & export)', 7000);
  await endSegment(250);
  await signOut();

  await signIn(USERS.rev);
  await goto(busbarRevBUrl);
  await page.locator('details.step summary', { hasText: 'Reopen' }).click();
  const reopenForm = page.locator('form').filter({ has: page.getByRole('button', { name: 'Reopen comment' }) });
  await reopenForm.locator('input[name="reason"]').fill('Check updated earth-bar sizing clause against revised fault calculation.');
  await reopenForm.getByRole('button', { name: 'Reopen comment' }).click();
  await page.locator('.title').getByText('Reopened').waitFor();
  await goto('/knowledge');
  // Capture quick Retired verification beat appended onto segment 19
  const retiredStart = nowMs();
  await centerAndSpot(page.locator('main table').first(), 'Reopening automatically retired this knowledge case', 4200);
  const retiredEnd = nowMs();
  segments.at(-1).extraClip = { startMs: retiredStart, endMs: retiredEnd };
  await signOut();

  // ─── CUE 20: Platform Admin Separation & PostgreSQL RLS Customer Isolation ───
  await signIn(USERS.platform);
  await page.waitForURL(/\/system/);
  await startSegment('20-platform-rls');
  await centerAndSpot(page.locator('main h1'), 'Platform Admin — System status, zero engineering access', 4200);
  await goto('/records');
  await centerAndSpot(page.locator('main h1'), 'Retention, legal holds & chained SHA-256 archive', 3600);
  await signOut();

  await signIn(USERS.helio);
  await goto('/projects');
  await centerAndSpot(page.locator('main table').first(), 'Helio engineer sees ONLY DC-01 (PostgreSQL RLS)', 6200);
  await endSegment(600);
} finally {
  if (activeSeg) await endSegment(100);
  await context.close();
  await browser.close();
}

const rawFiles = readdirSync(rawDir).filter((f) => f.endsWith('.webm')).sort();
if (!rawFiles.length) throw new Error('No recorded WebM found.');
const rawWebm = path.join(rawDir, rawFiles[0]);
const wallTotalMs = nowMs();

const manifestPath = path.join(outDir, 'timeline-v2.json');
writeFileSync(manifestPath, JSON.stringify({ rawWebm, wallTotalMs, segments }, null, 2));
console.log('RECORDING V2 COMPLETE:', rawWebm);
console.log('TIMELINE MANIFEST:', manifestPath);
console.log('Now run: node scripts/assemble-demo.mjs');
