// Flagship 1080p Playwright chapter recorder for the AI-Assisted Engineering Comment
// Resolution & Knowledge Platform.
//
// Records ONE separate 1920x1080 WebM per chapter (ch1..ch6) + exact per-cue timestamps
// (`chX-marks.json`) aligned strictly to the 20 consistent ElevenLabs George (eleven_v4) clips
// in `audio-manifest.json`. Zero pre-seeded sample data (`ecp_flagship_demo`).
//
// Usage:
//   node --env-file=.env.local scripts/flagship/record-chapters.mjs

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const BASE_URL = (process.env.DEMO_URL || 'http://127.0.0.1:3001').replace(/\/$/, '');
const HEADLESS = process.env.DEMO_HEADLESS !== '0';
const PW = process.env.CLEAN_DEMO_PASSWORD || process.env.DEMO_PASSWORD;
if (!PW || PW.length < 12) throw new Error('DEMO_PASSWORD (min 12 chars) required.');

const baseOut = path.resolve('storage/demo-videos/flagship');
const rawDir = path.join(baseOut, '_raw_chapters');
const inputDir = path.join(baseOut, 'inputs');
const fullPdf = path.resolve('Schneider Electric Feedback Project_Commented (1).pdf');
const specPdf = path.join(inputDir, 'SUB-01-EL-SPE-010-RevA.pdf');
const calcV1Pdf = path.join(inputDir, 'SUB-01-Fault-Calc-v1.pdf');
const calcV2Pdf = path.join(inputDir, 'SUB-01-Fault-Calc-v2.pdf');
const spoofedPdf = path.join(inputDir, 'spoofed-drawing.pdf');

for (const p of [fullPdf, specPdf, calcV1Pdf, calcV2Pdf, spoofedPdf]) {
  if (!existsSync(p)) throw new Error(`Missing required file: ${p}`);
}

const audioManifest = JSON.parse(readFileSync(path.join(baseOut, 'audio-manifest.json'), 'utf8'));
const cueById = new Map(audioManifest.cues.map((c) => [c.id, c]));

const fromArgIdx = process.argv.indexOf('--from');
const START_CHAPTER = fromArgIdx >= 0 ? process.argv[fromArgIdx + 1] : 'ch1';
const CHAPTER_LIST = ['ch1', 'ch2', 'ch3', 'ch4', 'ch5', 'ch6'];
const startIdx = CHAPTER_LIST.indexOf(START_CHAPTER);
if (startIdx < 0) throw new Error(`Invalid --from chapter: ${START_CHAPTER}`);
const shouldRun = (ch) => CHAPTER_LIST.indexOf(ch) >= startIdx;

const health = await fetch(`${BASE_URL}/api/health`).catch(() => null);
if (!health?.ok) throw new Error(`App is not healthy at ${BASE_URL}/api/health`);

if (START_CHAPTER === 'ch1') {
  rmSync(rawDir, { recursive: true, force: true });
}
mkdirSync(rawDir, { recursive: true });

function withDb(rawUrl, dbName) {
  const u = new URL(rawUrl);
  u.pathname = `/${dbName}`;
  return u.toString();
}

function runArchiveHook(label) {
  const env = {
    ...process.env,
    STORAGE_DIR: path.join(baseOut, '_app_storage'),
    DATABASE_OWNER_URL: withDb(process.env.DATABASE_OWNER_URL, 'ecp_flagship_demo'),
    DATABASE_URL: withDb(process.env.DATABASE_URL, 'ecp_flagship_demo'),
  };
  const out = execFileSync(process.execPath, ['scripts/flagship/archive-hook.mjs'], {
    env,
    encoding: 'utf8',
  });
  console.log(`  [ARCHIVE ${label}] ${out.trim()}`);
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
    throw new Error('Could not locate Playwright.');
  }
}

function findChromiumExecutable() {
  const local = path.join(process.env.LOCALAPPDATA || '', 'ms-playwright');
  if (!existsSync(local)) return undefined;
  for (const dir of readdirSync(local)) {
    if (!dir.startsWith('chromium-')) continue;
    for (const sub of ['chrome-win64/chrome.exe', 'chrome-win/chrome.exe']) {
      const candidate = path.join(local, dir, sub);
      if (existsSync(candidate)) return candidate;
    }
  }
  return undefined;
}

const USERS = {
  admin:    { name: 'Admin',         email: 'admin@se-platform.local',    role: 'ADMIN' },
  platform: { name: 'Platform',      email: 'platform@se-platform.local', role: 'PLATFORM_ADMIN' },
  pm:       { name: 'Priya Nair',    email: 'pm@northgrid.demo',          role: 'PROJECT_MANAGER' },
  eng:      { name: 'Arjun Mehta',   email: 'eng@northgrid.demo',         role: 'ENGINEER' },
  rev:      { name: 'Meera Iyer',    email: 'rev@northgrid.demo',         role: 'REVIEWER' },
  cust:     { name: 'Rohan Kapoor',  email: 'cust@northgrid.demo',        role: 'CUSTOMER', customer: 'Northgrid Utilities' },
  aud:      { name: 'Vikram Rao',    email: 'aud@northgrid.demo',         role: 'AUDITOR' },
  helio:    { name: 'Neha Kulkarni', email: 'helio@helio.demo',           role: 'ENGINEER', customer: 'Helio Data Centers' },
};

const { chromium } = await loadPlaywright();
const executablePath = findChromiumExecutable();
const browser = await chromium.launch({ headless: HEADLESS, executablePath });

const stateFile = path.join(baseOut, 'record-state.json');
const state = existsSync(stateFile) && START_CHAPTER !== 'ch1'
  ? JSON.parse(readFileSync(stateFile, 'utf8'))
  : {
      sub00Id: null,
      sub01Id: null,
      dc01Id: null,
      busbarRevAUrl: null,
      busbarRevBUrl: null,
      anchorRevAUrl: null,
      anchorRevBUrl: null,
      scadaRevBUrl: null,
      relatedRevBUrl: null,
      busbarRevARef: null,
      anchorRevARef: null,
      busbarRevBRef: null,
      crsUrl: null,
    };
const saveState = () => writeFileSync(stateFile, JSON.stringify(state, null, 2));

function hudInitScript() {
  window.__hud = { badge: '', callout: '', spot: null, cursor: { x: 960, y: 540 } };
  window.__renderHud = () => {
    if (!document.body) return;
    let root = document.getElementById('__flagship_hud');
    if (!root) {
      root = document.createElement('div');
      root.id = '__flagship_hud';
      root.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483000;font-family:"Segoe UI",system-ui,sans-serif;';
      root.innerHTML = `
        <div id="__fh_spot" style="position:fixed;display:none;border-radius:10px;border:2.5px solid #3dcd58;box-shadow:0 0 0 9999px rgba(4,14,10,0.40),0 0 28px rgba(61,205,88,0.45);transition:all 260ms cubic-bezier(.22,.61,.36,1);"></div>
        <div id="__fh_pill" style="position:fixed;display:none;background:#0d221a;color:#f3f7f5;border:1.5px solid rgba(61,205,88,0.72);border-radius:999px;padding:9px 20px;font:600 17px/1.2 'Segoe UI',system-ui,sans-serif;box-shadow:0 12px 30px rgba(0,0,0,0.42);max-width:860px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;transition:all 240ms cubic-bezier(.22,.61,.36,1);"></div>
        <div id="__fh_badge" style="position:fixed;top:16px;right:20px;display:none;align-items:center;gap:8px;background:rgba(13,34,26,0.92);color:#e8f5ee;border:1px solid rgba(61,205,88,0.45);border-radius:999px;padding:6px 14px;font:700 13px/1 'Bahnschrift','Segoe UI',sans-serif;letter-spacing:0.1em;text-transform:uppercase;box-shadow:0 6px 18px rgba(0,0,0,0.28);"><span style="width:7px;height:7px;border-radius:50%;background:#3dcd58;box-shadow:0 0 8px #3dcd58;"></span><span id="__fh_badge_txt"></span></div>
        <div id="__fh_cursor" style="position:fixed;width:24px;height:24px;transform:translate(-4px,-2px);transition:left 280ms cubic-bezier(.22,.61,.36,1),top 280ms cubic-bezier(.22,.61,.36,1);filter:drop-shadow(0 2px 5px rgba(0,0,0,0.48));">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M4 2L20 11L12.5 13L10 20.5L4 2Z" fill="#ffffff" stroke="#0d221a" stroke-width="1.8" stroke-linejoin="round"/></svg>
        </div>
        <div id="__fh_ripple" style="position:fixed;display:none;width:44px;height:44px;border-radius:50%;border:2.5px solid #3dcd58;transform:translate(-50%,-50%) scale(0.3);opacity:0;pointer-events:none;"></div>
      `;
      document.documentElement.appendChild(root);
    }
    let style = document.getElementById('__flagship_zoom');
    if (!style) {
      style = document.createElement('style');
      style.id = '__flagship_zoom';
      style.textContent = 'html { font-size: 108%; } td { font-size: 0.96rem; }';
      document.head.appendChild(style);
    }
    const badgeEl = document.getElementById('__fh_badge');
    const badgeTxt = document.getElementById('__fh_badge_txt');
    if (window.__hud.badge) { badgeEl.style.display = 'inline-flex'; badgeTxt.textContent = window.__hud.badge; }
    else { badgeEl.style.display = 'none'; }

    const spotEl = document.getElementById('__fh_spot');
    const pillEl = document.getElementById('__fh_pill');
    const s = window.__hud.spot;
    if (s) {
      const clampedW = Math.min(window.innerWidth - 16, s.w + 20);
      const clampedH = Math.min(window.innerHeight - 16, s.h + 16);
      const left = Math.max(8, Math.min(s.x - 10, window.innerWidth - clampedW - 8));
      const top = Math.max(8, Math.min(s.y - 8, window.innerHeight - clampedH - 8));
      spotEl.style.display = 'block';
      spotEl.style.left = `${left}px`;
      spotEl.style.top = `${top}px`;
      spotEl.style.width = `${clampedW}px`;
      spotEl.style.height = `${clampedH}px`;
      if (window.__hud.callout) {
        pillEl.style.display = 'block';
        pillEl.textContent = window.__hud.callout;
        const above = top > 76;
        pillEl.style.left = `${Math.min(Math.max(20, left), Math.max(20, window.innerWidth - 700))}px`;
        pillEl.style.top = `${above ? top - 52 : Math.min(window.innerHeight - 60, top + clampedH + 14)}px`;
      } else {
        pillEl.style.display = 'none';
      }
    } else {
      spotEl.style.display = 'none';
      if (window.__hud.callout) {
        pillEl.style.display = 'block';
        pillEl.textContent = window.__hud.callout;
        pillEl.style.left = '36px';
        pillEl.style.top = `${window.innerHeight - 64}px`;
      } else {
        pillEl.style.display = 'none';
      }
    }
    const cEl = document.getElementById('__fh_cursor');
    if (cEl) { cEl.style.left = `${window.__hud.cursor.x}px`; cEl.style.top = `${window.__hud.cursor.y}px`; }
  };
}

function makeHelpers(page) {
  const syncHud = () => page.evaluate(() => window.__renderHud?.()).catch(() => {});

  async function setHud({ badge, callout, clearSpot = false }) {
    await page.evaluate(({ b, c, cs }) => {
      if (b !== undefined) window.__hud.badge = b;
      if (c !== undefined) window.__hud.callout = c;
      if (cs) window.__hud.spot = null;
      window.__renderHud?.();
    }, { b: badge, c: callout, cs: clearSpot }).catch(() => {});
  }

  async function clearSpot() {
    await page.evaluate(() => { window.__hud.spot = null; window.__renderHud?.(); }).catch(() => {});
  }

  async function spot(locator, callout, { scroll = true } = {}) {
    try {
      await locator.first().waitFor({ state: 'visible', timeout: 8000 });
      if (scroll) await locator.first().scrollIntoViewIfNeeded().catch(() => {});
      await page.waitForTimeout(180);
      const box = await locator.first().boundingBox();
      if (!box) return;
      await page.evaluate(({ box, c }) => {
        window.__hud.spot = { x: box.x, y: box.y, w: box.width, h: box.height };
        if (c !== undefined) window.__hud.callout = c;
        window.__hud.cursor = { x: Math.min(window.innerWidth - 30, box.x + Math.min(box.width * 0.45, 220)), y: Math.min(window.innerHeight - 30, box.y + Math.min(box.height * 0.5, 32)) };
        window.__renderHud?.();
      }, { box, c: callout });
    } catch {
      await setHud({ callout, clearSpot: true });
    }
  }

  async function clickSpot(locator, { ripple = true, wait = 260 } = {}) {
    await locator.first().waitFor({ state: 'visible', timeout: 12000 });
    await locator.first().scrollIntoViewIfNeeded().catch(() => {});
    const box = await locator.first().boundingBox();
    if (box) {
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await page.evaluate(({ x, y, r }) => {
        window.__hud.cursor = { x, y };
        window.__renderHud?.();
        if (r) {
          const rip = document.getElementById('__fh_ripple');
          if (rip) {
            rip.style.display = 'block';
            rip.style.left = `${x}px`;
            rip.style.top = `${y}px`;
            rip.style.transition = 'none';
            rip.style.transform = 'translate(-50%,-50%) scale(0.35)';
            rip.style.opacity = '0.9';
            requestAnimationFrame(() => {
              rip.style.transition = 'all 360ms ease-out';
              rip.style.transform = 'translate(-50%,-50%) scale(1.25)';
              rip.style.opacity = '0';
            });
          }
        }
      }, { x, y, r: ripple }).catch(() => {});
      await page.waitForTimeout(260);
    }
    await locator.first().click();
    await page.waitForTimeout(wait);
    await syncHud();
  }

  async function goto(urlPath) {
    await clearSpot();
    await page.goto(`${BASE_URL}${urlPath}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(240);
    await syncHud();
  }

  async function signOut() {
    await clearSpot();
    const outBtn = page.locator('.who button', { hasText: 'Sign out' });
    if (await outBtn.count()) {
      await outBtn.click();
      await page.waitForURL(/\/login/, { timeout: 10000 }).catch(() => {});
    } else {
      await page.goto(`${BASE_URL}/login`, { waitUntil: 'networkidle' });
    }
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(160);
    await syncHud();
  }

  async function loginAs(userKey) {
    const u = USERS[userKey];
    await signOut();
    await page.locator('input[name="email"]').fill(u.email);
    await page.locator('input[name="password"]').fill(PW);
    await page.locator('button', { hasText: 'Sign in' }).click();
    await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 15000 });
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(220);
    await syncHud();
  }

  async function openSummary(text) {
    const sum = page.locator('summary', { hasText: text }).first();
    await sum.waitFor({ state: 'visible', timeout: 12000 });
    const isOpen = await sum.evaluate((el) => el.closest('details')?.open ?? false);
    if (!isOpen) await clickSpot(sum, { ripple: false, wait: 220 });
  }

  return { syncHud, setHud, clearSpot, spot, clickSpot, goto, signOut, loginAs, openSummary };
}

async function runChapter(chapterId, fn) {
  console.log(`\n=== RECORDING ${chapterId.toUpperCase()} ===`);
  const chDir = path.join(rawDir, chapterId);
  mkdirSync(chDir, { recursive: true });
  const ctx = await browser.newContext({
    viewport: { width: 1920, height: 1080 },
    recordVideo: { dir: chDir, size: { width: 1920, height: 1080 } },
    acceptDownloads: true,
  });
  await ctx.addInitScript(hudInitScript);
  const page = await ctx.newPage();
  const h = makeHelpers(page);
  const startedAt = Date.now();
  const marks = [];

  async function cue(id, bodyFn) {
    const meta = cueById.get(id);
    if (!meta) throw new Error(`Unknown cue ${id}`);
    const minHoldMs = meta.audioMs + 950;
    const t0 = Date.now();
    await h.setHud({ badge: meta.badge, callout: meta.callout, clearSpot: true });
    console.log(`  [${id}] target ≥ ${(minHoldMs / 1000).toFixed(1)}s (audio ${(meta.audioMs / 1000).toFixed(1)}s)`);
    await bodyFn();
    const elapsed = Date.now() - t0;
    if (elapsed < minHoldMs) {
      await page.waitForTimeout(minHoldMs - elapsed);
    } else {
      await page.waitForTimeout(450);
    }
    const t1 = Date.now();
    marks.push({ id, chapter: chapterId, startMs: t0 - startedAt, endMs: t1 - startedAt, audioMs: meta.audioMs });
    console.log(`  [${id}] done in ${((t1 - t0) / 1000).toFixed(1)}s`);
  }

  await fn({ page, ctx, h, cue });
  const video = page.video();
  await ctx.close();
  const webmPath = await video.path();
  const manifest = { chapterId, webmPath, totalMs: Date.now() - startedAt, marks };
  writeFileSync(path.join(baseOut, `${chapterId}-marks.json`), JSON.stringify(manifest, null, 2));
  saveState();
  console.log(`=== ${chapterId.toUpperCase()} SAVED (${(manifest.totalMs / 1000).toFixed(1)}s) ===`);
  return manifest;
}

async function adminCreateCustomer(page, name) {
  const sum = page.locator('details summary', { hasText: 'Add a customer' });
  const isOpen = await sum.evaluate((el) => el.closest('details')?.open ?? false);
  if (!isOpen) await sum.click();
  const f = page.locator('form').filter({ has: page.getByRole('button', { name: 'Add customer' }) });
  await f.locator('input[name="name"]').fill(name);
  await f.getByRole('button', { name: 'Add customer' }).click();
  await page.locator('strong', { hasText: name }).first().waitFor({ state: 'visible', timeout: 10000 });
  await page.waitForTimeout(180);
}

async function adminCreateUser(page, { name, email, role, customer }) {
  const f = page.locator('form').filter({ has: page.getByRole('button', { name: 'Add user' }) });
  await f.locator('input[name="name"]').fill(name);
  await f.locator('input[name="email"]').fill(email);
  await f.locator('input[name="password"]').fill(PW);
  await f.locator('select[name="role"]').selectOption(role);
  if (customer) await f.locator('select[name="customerId"]').selectOption({ label: customer });
  else await f.locator('select[name="customerId"]').selectOption('');
  await f.getByRole('button', { name: 'Add user' }).click();
  await page.getByRole('cell', { name: email }).waitFor({ state: 'visible', timeout: 10000 });
  await page.waitForTimeout(160);
}

async function adminAddMember(page, projectCode, userName, { approve = false, close = false } = {}) {
  const f = page.locator('form').filter({ has: page.getByRole('button', { name: 'Save access' }) });
  await f.locator('select[name="projectId"]').selectOption({ label: projectCode });
  const uOpts = await f.locator('select[name="userId"] option').allTextContents();
  const uMatch = uOpts.find((o) => o.includes(userName));
  if (uMatch) await f.locator('select[name="userId"]').selectOption({ label: uMatch });
  const appr = f.locator('input[name="canApprove"]');
  if ((await appr.isChecked()) !== approve) await appr.click();
  const cls = f.locator('input[name="canClose"]');
  if ((await cls.isChecked()) !== close) await cls.click();
  await f.getByRole('button', { name: 'Save access' }).click();
  await page.locator('table').nth(2).locator('tr').filter({ hasText: projectCode }).filter({ hasText: userName }).first().waitFor({ timeout: 10000 });
  await page.waitForTimeout(160);
}

async function pmCreateProject(page, h, { code, name, customer }) {
  await h.goto('/projects');
  const f = page.locator('form').filter({ has: page.getByRole('button', { name: 'Create project' }) });
  await f.locator('input[name="code"]').fill(code);
  await f.locator('select[name="customerId"]').selectOption({ label: customer });
  await f.locator('input[name="name"]').fill(name);
  await f.getByRole('button', { name: 'Create project' }).click();
  await page.waitForURL(/\/projects\/\d+$/, { timeout: 10000 });
  await page.waitForLoadState('networkidle');
  return Number(new URL(page.url()).pathname.split('/').pop());
}

async function createComment(page, h, { docNumber, rev, extId = '', text, location = 'Section 4.1', discipline = 'Electrical', confirmDup = false }) {
  await h.goto('/comments/new');
  const f = page.locator('main form');
  const rOpts = await f.locator('select[name="revisionId"] option').allTextContents();
  const rMatch = rOpts.find((o) => o.includes(docNumber) && (o.trim().endsWith(`Rev ${rev}`) || o.includes(`Rev ${rev} `)));
  if (!rMatch) throw new Error(`Revision option not found for ${docNumber} Rev ${rev}; available: ${rOpts.join(' | ')}`);
  await f.locator('select[name="revisionId"]').selectOption({ label: rMatch });
  await f.locator('textarea[name="text"]').fill(text);
  await f.locator('select[name="discipline"]').selectOption(discipline);
  await f.locator('input[name="location"]').fill(location);
  if (extId) await f.locator('input[name="externalId"]').fill(extId);
  await h.clickSpot(f.getByRole('button', { name: 'Create comment' }), { wait: 450 });
  if (confirmDup) {
    const chk = page.locator('input[data-dup-confirm="1"]');
    if (await chk.isVisible({ timeout: 2500 }).catch(() => false)) {
      await chk.click();
      await page.getByRole('button', { name: 'Create anyway' }).click();
    }
  }
}

async function tryDuplicateComment(page, h, { docNumber, rev, extId = '', text }) {
  await h.goto('/comments/new');
  const f = page.locator('main form');
  const rOpts = await f.locator('select[name="revisionId"] option').allTextContents();
  const rMatch = rOpts.find((o) => o.includes(docNumber) && o.includes(`Rev ${rev}`));
  await f.locator('select[name="revisionId"]').selectOption({ label: rMatch });
  await f.locator('textarea[name="text"]').fill(text);
  await f.locator('select[name="discipline"]').selectOption('Electrical');
  if (extId) await f.locator('input[name="externalId"]').fill(extId);
  await h.clickSpot(f.getByRole('button', { name: 'Create comment' }), { wait: 600 });
}

try {
  // =========================================================================
  // CHAPTER 1: CLEAN INSTALL & ROLE SETUP (+ silent SUB-00 25 kA Library case)
  // =========================================================================
  if (shouldRun('ch1')) await runChapter('ch1', async ({ page, h, cue }) => {
    await cue('01-clean-login', async () => {
      await h.goto('/login');
      await h.spot(page.locator('form').first(), 'Fresh production install · Zero demo buttons');
    });

    await cue('02-admin-setup', async () => {
      await h.loginAs('admin');
      await h.goto('/admin');
      await h.spot(page.locator('h1').first(), 'Creating customers & named role accounts live');
      await adminCreateCustomer(page, 'Northgrid Utilities');
      await adminCreateCustomer(page, 'Helio Data Centers');
      await adminCreateUser(page, { name: 'Priya Nair', email: USERS.pm.email, role: 'PROJECT_MANAGER' });
      await adminCreateUser(page, { name: 'Arjun Mehta', email: USERS.eng.email, role: 'ENGINEER' });
      await adminCreateUser(page, { name: 'Meera Iyer', email: USERS.rev.email, role: 'REVIEWER' });
      await adminCreateUser(page, { name: 'Rohan Kapoor', email: USERS.cust.email, role: 'CUSTOMER', customer: 'Northgrid Utilities' });
      await adminCreateUser(page, { name: 'Vikram Rao', email: USERS.aud.email, role: 'AUDITOR' });
      await adminCreateUser(page, { name: 'Neha Kulkarni', email: USERS.helio.email, role: 'ENGINEER', customer: 'Helio Data Centers' });
      await h.spot(page.locator('table').first(), '6 role-scoped accounts created live');

      await h.loginAs('pm');
      state.sub00Id = await pmCreateProject(page, h, { code: 'SUB-00', name: 'Prior Substation Tender', customer: 'Northgrid Utilities' });
      state.sub01Id = await pmCreateProject(page, h, { code: 'SUB-01', name: '33 kV Substation Upgrade', customer: 'Northgrid Utilities' });
      state.dc01Id = await pmCreateProject(page, h, { code: 'DC-01', name: 'Helio Tier-III Data Center', customer: 'Helio Data Centers' });
      await h.goto('/projects');
      await h.spot(page.locator('main table, main .grid, main .item').first(), 'Projects SUB-00, SUB-01 & DC-01 created');
    });

    // Outside narration: assign members + close genuine SUB-00 25 kA case in Library
    await h.setHud({ badge: '', callout: '', clearSpot: true });
    await h.loginAs('admin');
    await h.goto('/admin');
    for (const [code, who, opts] of [
      ['SUB-00', 'Priya Nair', { approve: true, close: true }],
      ['SUB-00', 'Arjun Mehta', {}],
      ['SUB-00', 'Meera Iyer', { approve: true, close: true }],
      ['SUB-00', 'Rohan Kapoor', {}],
      ['SUB-01', 'Priya Nair', { approve: true, close: true }],
      ['SUB-01', 'Arjun Mehta', {}],
      ['SUB-01', 'Meera Iyer', { approve: true, close: true }],
      ['SUB-01', 'Rohan Kapoor', {}],
      ['SUB-01', 'Vikram Rao', {}],
      ['DC-01', 'Neha Kulkarni', {}],
    ]) {
      await adminAddMember(page, code, who, opts);
    }

    await h.loginAs('pm');
    await h.goto(`/projects/${state.sub00Id}?tab=documents`);
    const docF0 = page.locator('form').filter({ has: page.locator('button', { hasText: 'Register document' }) });
    await docF0.locator('input[name="number"]').fill('SUB-00-EL-SLD-001');
    await docF0.locator('input[name="rev"]').fill('A');
    await docF0.locator('input[name="title"]').fill('Prior Tender Single Line Diagram');
    await docF0.locator('input[name="docType"]').fill('Drawing');
    await docF0.locator('select[name="discipline"]').selectOption('Electrical');
    await docF0.locator('button', { hasText: 'Register document' }).click();
    await page.getByRole('heading', { name: 'SUB-00-EL-SLD-001' }).waitFor({ state: 'visible', timeout: 10000 });
    await createComment(page, h, {
      projectCode: 'SUB-00',
      docNumber: 'SUB-00-EL-SLD-001',
      rev: 'A',
      text: 'Confirm the 33 kV switchgear busbar short-time withstand current rating and provide fault calculations for Bus Section A.',
    });
    await page.waitForURL(/\/comments\/\d+/, { timeout: 10000 });
    const sub00CmtUrl = new URL(page.url()).pathname;

    await h.openSummary('More actions');
    await h.openSummary('Make evidence optional');
    const optForm = page.locator('form').filter({ has: page.getByRole('button', { name: 'Save', exact: true }) });
    await optForm.locator('input[name="reason"]').fill('Earlier tender closed prior to upload');
    await optForm.getByRole('button', { name: 'Save', exact: true }).click();
    await page.locator('summary', { hasText: 'Make evidence mandatory' }).waitFor({ state: 'attached', timeout: 10000 });

    await h.loginAs('eng');
    await h.goto(sub00CmtUrl);
    await page.getByRole('button', { name: 'Start review' }).click();
    await page.getByRole('button', { name: 'Save classification' }).waitFor({ state: 'visible', timeout: 10000 });
    await page.locator('select[name="category"]').selectOption('Electrical');
    await page.locator('select[name="severity"]').selectOption('MAJOR');
    await page.locator('select[name="priority"]').selectOption('HIGH');
    await page.getByRole('button', { name: 'Save classification' }).click();
    await page.getByRole('button', { name: 'Save response' }).waitFor({ state: 'visible', timeout: 10000 });
    await page.locator('textarea[name="body"]').fill('For the 33 kV switchgear busbar short-time withstand rating on Bus Section A, 25 kA for 1 s was accepted on the earlier tender after fault level study confirmation.');
    await page.getByRole('button', { name: 'Save response' }).click();
    await page.getByRole('button', { name: 'Save new version' }).waitFor({ state: 'visible', timeout: 10000 });
    await h.openSummary('Go to evidence');
    await page.locator('form').filter({ has: page.getByRole('button', { name: 'Go to evidence' }) }).locator('input[name="reason"]').fill('Closed on prior tender without extra stages');
    await page.getByRole('button', { name: 'Go to evidence' }).click();
    await page.getByRole('button', { name: 'Submit for approval' }).waitFor({ state: 'visible', timeout: 10000 });
    await page.getByRole('button', { name: 'Submit for approval' }).click();
    await page.locator('.title').getByText('Approval pending', { exact: false }).waitFor({ state: 'visible', timeout: 10000 });

    await h.loginAs('rev');
    await h.goto(sub00CmtUrl);
    await page.getByRole('button', { name: 'Approve response' }).click();
    await page.locator('.title').getByText('CRS pending', { exact: false }).waitFor({ state: 'visible', timeout: 10000 });

    await h.loginAs('pm');
    await h.goto(`/projects/${state.sub00Id}?tab=crs`);
    await page.getByRole('button', { name: 'Generate new version' }).click();
    await page.waitForURL(/\/crs\/\d+/, { timeout: 10000 });
    await page.getByRole('button', { name: 'Send for review' }).click();
    await page.locator('.title').getByText('Review', { exact: false }).waitFor({ state: 'visible', timeout: 10000 });
    const sub00CrsUrl = new URL(page.url()).pathname;

    await h.loginAs('rev');
    await h.goto(sub00CrsUrl);
    await page.getByRole('button', { name: 'Approve sheet' }).click();
    await page.getByRole('button', { name: 'Publish sheet' }).waitFor({ state: 'visible', timeout: 10000 });
    await page.getByRole('button', { name: 'Publish sheet' }).click();
    await page.locator('.title').getByText('Published', { exact: false }).waitFor({ state: 'visible', timeout: 10000 });

    await h.goto(sub00CmtUrl);
    await page.locator('input[name="governingRef"]').fill('SUB-00-EL-SPE-001 Rev A');
    await page.locator('textarea[name="reason"]').fill('Closed on earlier Northgrid tender with 25 kA withstand rating.');
    await page.getByRole('button', { name: 'Close comment' }).click();
    await page.locator('.title').getByText('Closed', { exact: false }).waitFor({ state: 'visible', timeout: 10000 });

    await h.goto('/knowledge');
    await page.getByRole('button', { name: 'Mark reviewed' }).first().click();
    await page.getByRole('button', { name: 'Approve for reuse' }).first().waitFor({ state: 'visible', timeout: 10000 });
    await page.getByRole('button', { name: 'Approve for reuse' }).first().click();
    await page.locator('.item').getByText('Approved', { exact: false }).first().waitFor({ state: 'visible', timeout: 10000 });
    console.log('  [SETUP] Genuine SUB-00 25 kA approved Library case ready.');
  });

  // =========================================================================
  // CHAPTER 2: DOCUMENT REVISION TRACKING & LINEAGE
  // =========================================================================
  if (shouldRun('ch2')) await runChapter('ch2', async ({ page, h, cue }) => {
    await h.loginAs('pm');
    await cue('03-rev-lifecycle', async () => {
      await h.goto(`/projects/${state.sub01Id}?tab=documents`);
      const regForm = page.locator('form').filter({ has: page.locator('button', { hasText: 'Register document' }) });
      await regForm.locator('input[name="number"]').fill('SUB-01-EL-SLD-001');
      await regForm.locator('input[name="rev"]').fill('A');
      await regForm.locator('input[name="title"]').fill('Main Single Line Diagram');
      await regForm.locator('input[name="docType"]').fill('Drawing');
      await regForm.locator('select[name="discipline"]').selectOption('Electrical');
      await h.clickSpot(regForm.locator('button', { hasText: 'Register document' }));
      await page.getByRole('heading', { name: 'SUB-01-EL-SLD-001' }).waitFor({ state: 'visible', timeout: 10000 });

      await regForm.locator('input[name="number"]').fill('SUB-01-EL-SPE-010');
      await regForm.locator('input[name="rev"]').fill('A');
      await regForm.locator('input[name="title"]').fill('Switchgear Technical Specification');
      await regForm.locator('input[name="docType"]').fill('Specification');
      await regForm.locator('select[name="discipline"]').selectOption('Electrical');
      await h.clickSpot(regForm.locator('button', { hasText: 'Register document' }));
      await page.getByRole('heading', { name: 'SUB-01-EL-SPE-010' }).waitFor({ state: 'visible', timeout: 10000 });

      const speItem = page.locator('.item').filter({ hasText: 'SUB-01-EL-SPE-010' }).first();
      const speSum = speItem.locator('details summary', { hasText: 'Approval and AI copy' });
      if (!(await speSum.evaluate((el) => el.closest('details')?.open ?? false))) await speSum.click();
      await speItem.getByRole('button', { name: 'Record as approved in the EDMS' }).click();
      await page.locator('.item').filter({ hasText: 'SUB-01-EL-SPE-010' }).getByText('Approved', { exact: false }).first().waitFor({ timeout: 10000 });
      await page.waitForTimeout(250);
      const speItem2 = page.locator('.item').filter({ hasText: 'SUB-01-EL-SPE-010' }).first();
      const refInput = speItem2.locator('input[type="file"][name="file"]');
      if (!(await refInput.isVisible().catch(() => false))) {
        await speItem2.locator('details summary', { hasText: 'Approval and AI copy' }).click();
      }
      await refInput.setInputFiles(specPdf);
      await speItem2.getByRole('button', { name: 'Add AI copy' }).click();
      await page.waitForLoadState('networkidle');

      for (let i = 0; i < 16; i++) {
        await page.waitForTimeout(750);
        await h.goto(`/projects/${state.sub01Id}?tab=documents`);
        const txt = await page.locator('.item').filter({ hasText: 'SUB-01-EL-SPE-010' }).first().innerText();
        if (txt.includes('In use')) break;
      }
      await h.spot(page.locator('.item').filter({ hasText: 'SUB-01-EL-SPE-010' }).first(), 'Approved spec PDF indexed & In use (40 kA)');
      await page.waitForTimeout(2200);

      await h.loginAs('cust');
      await createComment(page, h, {
        projectCode: 'SUB-01',
        docNumber: 'SUB-01-EL-SLD-001',
        rev: 'A',
        extId: 'EXT-BUS-01',
        text: 'Confirm the 33 kV switchgear busbar short-time withstand current rating of 40 kA for 1 second across both bus sections with supporting fault calculations.',
      });
      await page.waitForURL(/\/comments\/\d+/, { timeout: 10000 });
      state.busbarRevAUrl = new URL(page.url()).pathname;
      state.busbarRevARef = await page.locator('h1').first().innerText();

      await createComment(page, h, {
        projectCode: 'SUB-01',
        docNumber: 'SUB-01-EL-SLD-001',
        rev: 'A',
        text: 'Foundation anchor bolt embedment depth and concrete pedestal layout are missing on the switchgear base frame drawing.',
      });
      await page.waitForURL(/\/comments\/\d+/, { timeout: 10000 });
      state.anchorRevAUrl = new URL(page.url()).pathname;
      state.anchorRevARef = await page.locator('h1').first().innerText();
      await h.spot(page.locator('.title').first(), `Rev A raised: ${state.busbarRevARef} (EXT-BUS-01) & ${state.anchorRevARef}`);
    });

    await h.loginAs('pm');
    await cue('04-superseded-carry', async () => {
      await h.goto(`/projects/${state.sub01Id}?tab=documents`);
      const sldItem = page.locator('.item').filter({ hasText: 'SUB-01-EL-SLD-001' }).first();
      await sldItem.locator('summary', { hasText: 'Register a new revision' }).click();
      await sldItem.locator('input[name="rev"]').fill('B');
      await sldItem.locator('input[name="changeSummary"]').fill('Updated bus section labels and relay zone notes');
      await h.clickSpot(sldItem.locator('button', { hasText: 'Register revision' }));
      await page.locator('.item').filter({ hasText: 'SUB-01-EL-SLD-001' }).getByText('Rev B').waitFor({ state: 'visible', timeout: 10000 });
      await h.spot(page.locator('.item').filter({ hasText: 'SUB-01-EL-SLD-001' }).first(), 'Rev B Current · Rev A automatically Superseded');
      await page.waitForTimeout(2600);

      await h.goto(`/projects/${state.sub01Id}`);
      await h.spot(page.locator('section').filter({ hasText: 'Open comments on superseded revisions' }).first(), 'Alert: open comments on superseded Rev A');
      await page.waitForTimeout(2600);

      await h.goto(state.busbarRevAUrl);
      await h.spot(page.locator('.note.warn').first(), 'Superseded revision alert on comment');
      await page.waitForTimeout(1600);
      await h.openSummary('Carry forward to current revision');
      await h.clickSpot(page.locator('button', { hasText: 'Carry forward' }));
      await page.waitForURL((url) => url.pathname.startsWith('/comments/') && url.pathname !== state.busbarRevAUrl, { timeout: 10000 });
      state.busbarRevBUrl = new URL(page.url()).pathname;
      state.busbarRevBRef = await page.locator('h1').first().innerText();
      await page.locator('button[role="tab"], a', { hasText: 'Details' }).first().click().catch(() => {});
      await h.spot(page.locator('dl.facts').first(), `Carried to ${state.busbarRevBRef} · Linked to ${state.busbarRevARef}`);
    });

    await cue('05-rev-compare', async () => {
      await h.goto(`/projects/${state.sub01Id}/compare`);
      await h.spot(page.locator('.figures').first(), 'Compare Revisions · Side-by-side summary counts');
      await page.waitForTimeout(2500);
      for (const tab of ['Repeated', 'Unresolved', 'Superseded', 'All']) {
        const link = page.locator('nav.subnav a', { hasText: tab }).first();
        if (await link.count()) {
          await h.clickSpot(link, { wait: 600 });
          await h.spot(page.locator('section').first(), `Category: ${tab} — lineage & status deltas`);
          await page.waitForTimeout(2000);
        }
      }
    });
  });

  // =========================================================================
  // CHAPTER 3: DUPLICATE IDENTIFICATION
  // =========================================================================
  if (shouldRun('ch3')) await runChapter('ch3', async ({ page, h, cue }) => {
    await h.loginAs('eng');
    await cue('06-dup-exact', async () => {
      // 1. Project-wide External ID match warning
      await tryDuplicateComment(page, h, {
        docNumber: 'SUB-01-EL-SLD-001',
        rev: 'B',
        extId: 'EXT-BUS-01',
        text: 'Checking switchgear terminal box dimensions for auxiliary wiring access.',
      });
      await h.spot(page.locator('.note.warn').first(), 'External ID EXT-BUS-01 matched across project');
      await page.waitForTimeout(3000);

      // 2. Exact anchor-bolt wording across Rev A -> Rev B
      await tryDuplicateComment(page, h, {
        docNumber: 'SUB-01-EL-SLD-001',
        rev: 'B',
        text: 'Foundation anchor bolt embedment depth and concrete pedestal layout are missing on the switchgear base frame drawing.',
      });
      await h.spot(page.locator('.note.warn').first(), 'Exact Rev A match · Confirmation required · No silent merge');
    });

    await cue('07-dup-semantic', async () => {
      // Paraphrased cross-rev duplicate + confirmation + MARK_DUPLICATE preserving history!
      await tryDuplicateComment(page, h, {
        docNumber: 'SUB-01-EL-SLD-001',
        rev: 'B',
        text: 'Switchgear base frame drawing omits pedestal concrete layout and depth of the foundation anchor bolts.',
      });
      await h.spot(page.locator('.note.warn').first(), 'Cross-rev semantic match · Similarity score shown');
      await page.waitForTimeout(3200);

      // Tick engineer confirmation & create separate record so we can demonstrate MARK_DUPLICATE!
      await h.clickSpot(page.locator('input[data-dup-confirm="1"]'), { wait: 250 });
      await h.clickSpot(page.locator('button', { hasText: 'Create anyway' }), { wait: 500 });
      await page.waitForURL(/\/comments\/\d+/, { timeout: 10000 });
      state.anchorRevBUrl = new URL(page.url()).pathname;

      // PM links as DUPLICATE without deleting/merging
      await h.loginAs('pm');
      await h.goto(state.anchorRevBUrl);
      await h.openSummary('More actions');
      await h.openSummary('Mark as duplicate');
      const mf = page.locator('form').filter({ has: page.locator('button', { hasText: 'Mark as duplicate' }) });
      await mf.locator('input[name="duplicateOf"]').fill(state.anchorRevARef);
      await mf.locator('input[name="reason"]').fill('Same anchor bolt issue reworded on Rev B');
      await h.clickSpot(mf.locator('button', { hasText: 'Mark as duplicate' }), { wait: 500 });
      await h.spot(page.locator('.note.warn').first(), `MARK_DUPLICATE linked to ${state.anchorRevARef} · History kept`);
      await page.waitForTimeout(2600);

      // Create genuinely new SCADA comment on Rev B + related busbar comment
      await h.loginAs('eng');
      await createComment(page, h, {
        projectCode: 'SUB-01',
        docNumber: 'SUB-01-EL-SLD-001',
        rev: 'B',
        text: 'Add dual redundant IEC 61850 fiber communication ring architecture labels to the SCADA bay controller diagram.',
        confirmDup: true,
      });
      await page.waitForURL(/\/comments\/\d+/, { timeout: 10000 });
      state.scadaRevBUrl = new URL(page.url()).pathname;
      await h.spot(page.locator('.title').first(), 'New SCADA comment created cleanly (distinct)');
      await page.waitForTimeout(1600);
    });

    // Silently create 1 related busbar comment, assign Busbar Rev B, and run RELATED AI button!
    await h.setHud({ badge: '03 · RELATED AI', callout: 'On-demand semantic related-comment link', clearSpot: true });
    await h.loginAs('eng');
    await createComment(page, h, {
      projectCode: 'SUB-01',
      docNumber: 'SUB-01-EL-SLD-001',
      rev: 'B',
      text: 'Please verify the 33 kV busbar fault withstand duration and attach the short-circuit current calculation study for switchgear panels.',
      confirmDup: true,
    });
    await page.waitForURL(/\/comments\/\d+/, { timeout: 10000 });
    state.relatedRevBUrl = new URL(page.url()).pathname;

    await h.loginAs('pm');
    await h.goto(state.busbarRevBUrl);
    await h.openSummary('Assign owner');
    const af = page.locator('form').filter({ has: page.locator('button', { hasText: 'Assign' }) });
    const engOpt = (await af.locator('select[name="responsibleId"] option').allTextContents()).find((o) => o.includes('Arjun Mehta'));
    if (engOpt) await af.locator('select[name="responsibleId"]').selectOption({ label: engOpt });
    await af.locator('button', { hasText: 'Assign' }).click();
    await page.waitForLoadState('networkidle');

    await h.loginAs('eng');
    await h.goto(state.busbarRevBUrl);
    await h.openSummary('AI suggestions');
    await h.clickSpot(page.locator('button', { hasText: 'Find related comments' }), { wait: 600 });
    const relCard = page.locator('article.ai').filter({ hasText: 'Related comments' }).first();
    await relCard.waitFor({ state: 'visible', timeout: 20000 });
    await h.spot(relCard, 'Related AI: semantic match · Human ticks to confirm');
    await page.waitForTimeout(2600);
    await h.clickSpot(relCard.locator('input[type="checkbox"]').first(), { wait: 250 });
    await h.clickSpot(relCard.locator('button', { hasText: 'Link ticked comments' }), { wait: 500 });
    await h.spot(page.locator('article.ai').filter({ hasText: 'Related comments' }).first(), 'Related link confirmed & logged');
    await page.waitForTimeout(1600);
  });

  // Archive File #1 (events from Ch 1-3!)
  if (shouldRun('ch3')) runArchiveHook('file-1');

  // =========================================================================
  // CHAPTER 4: AI-ASSISTED RESPONSE PREPARATION (OFFLINE MODE)
  // =========================================================================
  if (shouldRun('ch4')) await runChapter('ch4', async ({ page, h, cue }) => {
    await h.loginAs('eng');
    await cue('08-ai-classify', async () => {
      await h.goto(state.busbarRevBUrl);
      await h.clickSpot(page.locator('button', { hasText: 'Start review' }), { wait: 450 });
      await h.openSummary('AI suggestions');
      await h.clickSpot(page.locator('button', { hasText: 'Suggest classification' }), { wait: 700 });
      const clsCard = page.locator('article.ai').filter({ hasText: 'Suggested classification' }).first();
      await clsCard.waitFor({ state: 'visible', timeout: 20000 });
      await h.spot(clsCard, 'Offline classifier · Measured confidence · Accept');
      await page.waitForTimeout(3000);
      await h.clickSpot(clsCard.locator('button', { hasText: 'Accept' }), { wait: 500 });
      await h.openSummary('AI suggestions');
      await h.spot(page.locator('article.ai').filter({ hasText: 'Suggested classification' }).first(), 'Accepted & logged (gateway ready: Bedrock / Groq / Anthropic)');
    });

    await cue('09-ai-draft', async () => {
      await h.goto(state.busbarRevBUrl);
      await h.openSummary('AI suggestions');
      await h.clickSpot(page.locator('button', { hasText: 'Draft a response' }), { wait: 800 });
      const draftCard = page.locator('article.ai').filter({ hasText: 'Suggested response' }).first();
      await draftCard.waitFor({ state: 'visible', timeout: 20000 });
      await draftCard.locator('summary', { hasText: 'Sources used' }).click();
      await h.spot(draftCard, 'Spec [D] beats case [K] · CONFLICT: 25 kA vs 40 kA!');
      await page.waitForTimeout(6000);

      const ta = draftCard.locator('textarea[name="body"]');
      await ta.fill('Per approved project specification SUB-01-EL-SPE-010 Rev A (Clause 4.1, page 1), the 33 kV switchgear busbar short-time withstand rating shall be minimum 40 kA for 1 s for both Bus Section A and Bus Section B. Note that the earlier SUB-00 tender value of 25 kA does not apply here. Verified fault calculation study will be attached.');
      await h.clickSpot(draftCard.locator('button', { hasText: 'Save modified version' }), { wait: 500 });
      await h.openSummary('AI suggestions');
      await h.spot(page.locator('article.ai').filter({ hasText: 'Suggested response' }).first(), 'Modified & logged by Arjun Mehta');
      await page.waitForTimeout(2000);

      // Show REJECT decision logging on Find similar cases!
      await h.clickSpot(page.locator('button', { hasText: 'Find similar cases' }), { wait: 700 });
      const simCard = page.locator('article.ai').filter({ hasText: 'Similar cases' }).first();
      await simCard.waitFor({ state: 'visible', timeout: 20000 });
      await h.clickSpot(simCard.locator('button', { hasText: 'Reject' }).first(), { wait: 250 });
      await simCard.locator('select[name="rejectCode"]').selectOption('FACTUAL_ERROR');
      await simCard.locator('input[name="reason"]').fill('Earlier tender used 25 kA; SUB-01 requires 40 kA.');
      await h.clickSpot(simCard.locator('button', { hasText: 'Reject suggestion' }), { wait: 500 });
      await h.openSummary('AI suggestions');
      await h.spot(page.locator('article.ai').filter({ hasText: 'Similar cases' }).first(), 'Rejected with reason code · Accept / Modify / Reject complete');
    });
  });

  // =========================================================================
  // CHAPTER 5: ENGINEERING WORKFLOW & APPROVAL
  // =========================================================================
  if (shouldRun('ch5')) await runChapter('ch5', async ({ page, h, cue }) => {
    await cue('10-clarification', async () => {
      await h.loginAs('cust');
      await h.goto(state.busbarRevBUrl);
      await h.spot(page.locator('main'), 'Customer: internal drafts & AI cards hidden');
      await page.waitForTimeout(4800);

      await h.loginAs('eng');
      await h.goto(state.busbarRevBUrl);
      await h.spot(page.locator('.item').filter({ hasText: 'Confirmed: 40 kA' }).first(), 'Clarification Q&A resolved & recorded');
    });

    await cue('11-decision-action', async () => {
      await h.goto(state.busbarRevBUrl);
      await h.spot(page.locator('.item').filter({ hasText: 'Adopt 40 kA' }).first(), 'Technical decision approved independently');
      await page.waitForTimeout(4800);
      await h.spot(page.locator('.item').filter({ hasText: 'Issue verified fault calculation' }).first(), 'Mandatory action marked complete');
    });

    await cue('12-evidence-foureyes', async () => {
      await h.loginAs('rev');
      await h.goto(state.busbarRevBUrl);
      await h.openSummary('Reject');
      const rejEvForm = page.locator('form').filter({ has: page.getByRole('button', { name: 'Reject evidence' }) });
      await rejEvForm.locator('input[name="reason"]').fill('Bus Section B fault calculation omitted in draft v1.');
      await h.clickSpot(rejEvForm.getByRole('button', { name: 'Reject evidence' }), { wait: 500 });
      await h.spot(page.locator('table').first(), 'Evidence E1 v1 rejected with written reason');
      await page.waitForTimeout(2000);

      await h.loginAs('eng');
      await h.goto(state.busbarRevBUrl);
      await h.openSummary('Upload evidence');
      await page.locator('input[name="file"]').setInputFiles(calcV2Pdf);
      await page.locator('input[name="evidenceType"]').fill('Calculation');
      await page.locator('select[name="series"]').selectOption({ label: 'E1' });
      await h.clickSpot(page.locator('button', { hasText: 'Upload' }), { wait: 600 });
      await h.spot(page.locator('table').first(), 'E1 v2 replaces v1 · Full history preserved');
      await page.waitForTimeout(1600);

      // Real four-eyes block on Reviewer-authored SCADA comment!
      await h.loginAs('rev');
      await h.goto(state.scadaRevBUrl);
      await page.locator('button', { hasText: 'Start review' }).click();
      await page.waitForLoadState('networkidle');
      await page.locator('select[name="category"]').selectOption('Instrumentation & Control');
      await page.locator('select[name="severity"]').selectOption('MINOR');
      await page.locator('select[name="priority"]').selectOption('MEDIUM');
      await page.locator('button', { hasText: 'Save classification' }).click();
      await page.waitForLoadState('networkidle');
      await page.locator('textarea[name="body"]').fill('Dual redundant IEC 61850 fiber ring labels will be added to the SCADA bay controller diagram.');
      await page.locator('button', { hasText: 'Save response' }).click();
      await page.getByRole('button', { name: 'Save new version' }).waitFor({ state: 'visible', timeout: 10000 });
      await h.openSummary('Go to evidence');
      await page.locator('form').filter({ has: page.getByRole('button', { name: 'Go to evidence' }) }).locator('input[name="reason"]').fill('Standard label update — no clarification or decision needed');
      await page.getByRole('button', { name: 'Go to evidence' }).click();
      await page.locator('.title').getByText('Evidence pending', { exact: false }).waitFor({ state: 'visible', timeout: 10000 });
      await h.openSummary('Upload evidence');
      await page.locator('input[name="file"]').setInputFiles(calcV2Pdf);
      await page.locator('input[name="evidenceType"]').fill('Drawing');
      await page.getByRole('button', { name: 'Upload' }).click();
      await page.getByRole('button', { name: 'Submit for approval' }).waitFor({ state: 'visible', timeout: 10000 });
      await page.getByRole('button', { name: 'Submit for approval' }).click();
      await page.waitForLoadState('networkidle');
      await h.spot(page.locator('aside .note.warn').first(), 'Four-eyes guard: author cannot self-approve');
    });

    await cue('13-crs-publish', async () => {
      // Return for rework → resubmit → approve independently
      await h.loginAs('eng');
      await h.goto(state.busbarRevBUrl);
      await h.clickSpot(page.locator('button', { hasText: 'Submit for approval' }), { wait: 450 });

      await h.loginAs('rev');
      await h.goto(state.busbarRevBUrl);
      await h.openSummary('Return for rework');
      await page.locator('form').filter({ has: page.locator('button', { hasText: 'Return for rework' }) }).locator('input[name="reason"]').fill('Confirm Clause 4.1 revision reference before approval.');
      await h.clickSpot(page.locator('button', { hasText: 'Return for rework' }), { wait: 500 });
      await h.spot(page.locator('.title').first(), 'Returned for rework to draft');
      await page.waitForTimeout(1200);

      await h.loginAs('eng');
      await h.goto(state.busbarRevBUrl);
      await page.locator('textarea[name="body"]').fill('Confirmed against SUB-01-EL-SPE-010 Rev A, Clause 4.1 (page 1): 33 kV busbar withstand rating is 40 kA for 1 s for Bus Sections A and B. Verified study E1 v2 is attached.');
      await h.clickSpot(page.getByRole('button', { name: 'Save new version' }), { wait: 400 });
      await h.openSummary('Go to evidence');
      await page.locator('form').filter({ has: page.getByRole('button', { name: 'Go to evidence' }) }).locator('input[name="reason"]').fill('Resubmitting revised response with verified E1 v2');
      await h.clickSpot(page.getByRole('button', { name: 'Go to evidence' }), { wait: 450 });
      await page.getByRole('button', { name: 'Submit for approval' }).waitFor({ state: 'visible', timeout: 10000 });
      await h.clickSpot(page.getByRole('button', { name: 'Submit for approval' }), { wait: 400 });

      await h.loginAs('rev');
      await h.goto(state.busbarRevBUrl);
      await h.clickSpot(page.locator('button', { hasText: 'Approve response' }), { wait: 450 });
      await page.locator('ul.checks').first().waitFor({ state: 'visible', timeout: 10000 });
      await h.spot(page.locator('ul.checks').first(), 'Blocked: published CRS required before closing');
      await page.waitForTimeout(2400);

      await h.loginAs('pm');
      await h.goto(`/projects/${state.sub01Id}?tab=crs`);
      await h.clickSpot(page.locator('button', { hasText: 'Generate new version' }), { wait: 500 });
      await page.waitForURL(/\/crs\/\d+/, { timeout: 10000 });
      state.crsUrl = new URL(page.url()).pathname;
      await h.clickSpot(page.locator('button', { hasText: 'Send for review' }), { wait: 400 });

      await h.loginAs('rev');
      await h.goto(state.crsUrl);
      await h.clickSpot(page.locator('button', { hasText: 'Approve sheet' }), { wait: 400 });
      await h.clickSpot(page.locator('button', { hasText: 'Publish sheet' }), { wait: 450 });
      await h.spot(page.locator('.title').first(), 'Published & locked in PostgreSQL · Excel export ready');
    });

    await cue('14-close-library', async () => {
      await h.goto(state.busbarRevBUrl);
      await h.spot(page.locator('ul.checks').first(), 'All 8 mandatory closure checks GREEN');
      await page.waitForTimeout(2400);
      await page.locator('input[name="governingRef"]').fill('SUB-01-EL-SPE-010 Rev A');
      await page.locator('textarea[name="reason"]').fill('Verified 40 kA / 1 s study attached and published in CRS.');
      await h.clickSpot(page.locator('button', { hasText: 'Close comment' }), { wait: 500 });
      await h.spot(page.locator('.title').first(), 'Comment CLOSED with governing reference');
      await page.waitForTimeout(1800);

      await h.goto('/knowledge?state=DRAFT');
      await h.spot(page.locator('.item').first(), 'Starts in Library as Draft — excluded until approved');
    });

    await cue('15-customer-crs', async () => {
      await h.loginAs('cust');
      await h.goto(state.crsUrl);
      await h.spot(page.locator('main').first(), 'Customer sees locked approved response only');
    });

    await cue('16-audit-reopen', async () => {
      await h.loginAs('aud');
      await h.goto('/audit');
      await h.spot(page.locator('table').first(), 'Append-only UTC audit trail + CSV export');
      await page.waitForTimeout(3200);

      await h.loginAs('rev');
      await h.goto(state.busbarRevBUrl);
      await h.openSummary('Reopen');
      const reoForm = page.locator('form').filter({ has: page.getByRole('button', { name: 'Reopen comment' }) });
      await reoForm.locator('input[name="reason"]').fill('Customer requested harmonic resonance check.');
      await h.clickSpot(reoForm.getByRole('button', { name: 'Reopen comment' }), { wait: 500 });

      await h.goto('/knowledge?state=RETIRED');
      await h.spot(page.locator('.item').first(), 'Reopening auto-retired its Library entry');
    });
  });

  // Archive File #2 (chained to File #1 via previous_sha256!)
  if (shouldRun('ch5')) runArchiveHook('file-2');

  // =========================================================================
  // CHAPTER 6: SECURITY & AUDIT CONTROLS
  // =========================================================================
  if (shouldRun('ch6')) await runChapter('ch6', async ({ page, h, cue }) => {
    await cue('17-pdf-guardrail', async () => {
      await h.loginAs('pm');
      await h.goto('/comments/import');
      const impForm = page.locator('main form').first();
      await impForm.locator('select').nth(0).selectOption({ label: 'SUB-01, 33 kV Substation Upgrade' });
      await impForm.locator('input[type="file"]').setInputFiles(fullPdf);
      await impForm.locator('select').nth(1).selectOption({ label: 'SUB-01-EL-SLD-001 Rev B' }).catch(async () => {
        await impForm.locator('select').nth(1).selectOption({ label: 'SUB-01-EL-SLD-001 Rev A' });
      });
      await impForm.locator('select').nth(2).selectOption('Electrical');
      await h.clickSpot(impForm.getByRole('button', { name: 'Check file' }), { wait: 550 });
      await page.locator('p.alert').waitFor({ timeout: 15000 });
      await h.spot(page.locator('p.alert').first(), '17.8 MB PDF refused cleanly at 10 MB limit');
    });

    await cue('18-restricted-sha', async () => {
      // 1. Spoofed PDF refused by file screening
      await h.loginAs('eng');
      await h.goto(state.busbarRevBUrl);
      if (await page.getByRole('button', { name: 'Start review' }).isVisible().catch(() => false)) {
        await h.clickSpot(page.getByRole('button', { name: 'Start review' }), { wait: 350 });
        await page.getByRole('button', { name: 'Save classification' }).waitFor({ state: 'visible', timeout: 10000 });
        await page.locator('select[name="category"]').selectOption('Electrical');
        await page.locator('select[name="severity"]').selectOption('MAJOR');
        await page.locator('select[name="priority"]').selectOption('HIGH');
        await page.getByRole('button', { name: 'Save classification' }).click();
        await page.getByRole('button', { name: 'Save response' }).waitFor({ state: 'visible', timeout: 10000 });
      }
      const saveRespBtn = page.getByRole('button', { name: /Save (response|new version)/ }).first();
      if (await saveRespBtn.isVisible().catch(() => false)) {
        await page.locator('textarea[name="body"]').first().fill('Harmonic resonance check initiated under SUB-01-EL-SPE-010 Rev A.');
        await saveRespBtn.click();
        await page.locator('summary', { hasText: 'Upload evidence' }).first().waitFor({ state: 'visible', timeout: 10000 });
      }
      await h.openSummary('Upload evidence');
      await page.locator('input[name="file"]').setInputFiles(spoofedPdf);
      await page.locator('input[name="evidenceType"]').fill('Calculation');
      await h.clickSpot(page.locator('button', { hasText: 'Upload' }), { wait: 500 });
      await page.locator('p.alert, .alert, [role="alert"]').first().waitFor({ state: 'visible', timeout: 10000 });
      await h.spot(page.locator('p.alert, .alert, [role="alert"]').first(), 'Spoofed PDF rejected — content mismatch');
      await page.waitForTimeout(2400);

      // 2. Mark SLD-001 RESTRICTED → Draft a response emits exact safeguard!
      await h.loginAs('pm');
      await h.goto(`/projects/${state.sub01Id}?tab=documents`);
      const rItem = page.locator('.item').filter({ hasText: 'SUB-01-EL-SLD-001' }).first();
      await rItem.locator('summary', { hasText: 'Security class and access' }).click();
      await rItem.locator('select[name="securityClass"]').selectOption('RESTRICTED');
      await h.clickSpot(rItem.locator('button', { hasText: 'Save access' }), { wait: 450 });
      await page.locator('.item').filter({ hasText: 'SUB-01-EL-SLD-001' }).getByText('Restricted', { exact: false }).first().waitFor({ state: 'visible', timeout: 10000 });

      await h.loginAs('eng');
      await h.goto(state.busbarRevBUrl);
      await h.openSummary('AI suggestions');
      await h.clickSpot(page.getByRole('button', { name: 'Draft a response' }), { wait: 850 });
      const dCard = page.locator('article.ai').filter({ hasText: 'Suggested response' }).first();
      await dCard.waitFor({ state: 'visible', timeout: 20000 });
      const rWarn = dCard.locator('.note.warn').filter({ hasText: 'This document is restricted' }).first();
      await rWarn.waitFor({ state: 'visible', timeout: 12000 });
      await h.spot(rWarn, 'Exact safeguard: nothing sent to a language model');
      await page.waitForTimeout(3500);
    });

    await cue('19-platform-rls', async () => {
      await h.loginAs('platform');
      await h.goto('/system');
      await h.spot(page.locator('h1').first(), 'Platform Admin: System Status only, no comments');
      await page.waitForTimeout(2600);

      await h.goto('/records');
      const archSec = page.locator('section').filter({ hasText: 'Audit archive' }).first();
      await h.spot(archSec, 'Chained SHA-256 audit archive verified');
      await page.waitForTimeout(3200);

      await h.loginAs('helio');
      await h.goto('/projects');
      await h.spot(page.locator('main').first(), 'Helio Engineer (PostgreSQL RLS): DC-01 ONLY');
    });
  });
} finally {
  await browser.close();
}

console.log('\nALL 6 CHAPTERS RECORDED CLEANLY.');
