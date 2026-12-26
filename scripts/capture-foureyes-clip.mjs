// Captures a crisp 5.8s live clip of the real server-enforced four-eyes self-approval guard
// ("You wrote this response, so someone else must approve it.") on SUB-01 / Rev B,
// styled identically to `full-demo-video-v2.mjs` so `assemble-demo.mjs` splices it cleanly
// into the end of Scene 15 (replacing the 6.1s freeze-frame pad with zero new audio!).

import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const BASE_URL = (process.env.DEMO_URL || 'http://127.0.0.1:3001').replace(/\/$/, '');
const PW = process.env.CLEAN_DEMO_PASSWORD || process.env.DEMO_PASSWORD;
if (!PW || PW.length < 12) throw new Error('DEMO_PASSWORD required.');

const outDir = path.resolve('storage/demo-videos/full-workflow');
const rawDir = path.join(outDir, '_raw_foureyes');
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
    for (const p of candidates) if (existsSync(p)) return await import(pathToFileURL(p).href);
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

const health = await fetch(`${BASE_URL}/api/health`).catch(() => null);
if (!health?.ok) throw new Error(`Server not healthy at ${BASE_URL}/api/health`);

const { chromium } = await loadPlaywright();
const executablePath = findChromiumExecutable();
const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });

// 1. Setup on a non-recorded context: ensure PM Priya Nair has can_approve so Meera can submit for approval,
//    then log in as Meera Iyer (REVIEWER) and drive CMT-00010 through Start review -> Classify -> Save response -> Evidence -> Submit for approval
const setupCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const sp = await setupCtx.newPage();
sp.setDefaultTimeout(20000);
await sp.goto(`${BASE_URL}/login`, { waitUntil: 'networkidle' });
await sp.locator('input[name="email"]').fill('admin@se-platform.local');
await sp.locator('input[name="password"]').fill(PW);
await sp.getByRole('button', { name: 'Sign in' }).click();
await sp.waitForURL((u) => !u.pathname.startsWith('/login'));
await sp.goto(`${BASE_URL}/admin`, { waitUntil: 'networkidle' });
const memForm = sp.locator('form').filter({ has: sp.getByRole('button', { name: 'Save access' }) });
await memForm.locator('select[name="projectId"]').selectOption({ label: 'SUB-01' });
await memForm.locator('select[name="userId"]').selectOption({ label: 'Priya Nair, Project manager' });
if (!(await memForm.locator('input[name="canApprove"]').isChecked())) await memForm.locator('input[name="canApprove"]').click();
await memForm.getByRole('button', { name: 'Save access' }).click();
await sp.waitForTimeout(400);
await sp.locator('.who button', { hasText: 'Sign out' }).click();
await sp.waitForURL(/\/login/);

await sp.locator('input[name="email"]').fill('meera.iyer@se-platform.local');
await sp.locator('input[name="password"]').fill(PW);
await sp.getByRole('button', { name: 'Sign in' }).click();
await sp.waitForURL((u) => !u.pathname.startsWith('/login'));
await sp.goto(`${BASE_URL}/comments/10`, { waitUntil: 'networkidle' });

// Advance CMT-00010 if not already at APPROVAL_PENDING (idempotent)
const hasGuard = await sp.getByText('You wrote this response, so someone else must approve it.').isVisible().catch(() => false);
if (!hasGuard) {
  if (await sp.getByRole('button', { name: 'Start review' }).isVisible().catch(() => false)) {
    await sp.getByRole('button', { name: 'Start review' }).click();
    await sp.getByRole('button', { name: 'Save classification' }).waitFor();
  }
  if (await sp.getByRole('button', { name: 'Save classification' }).isVisible().catch(() => false)) {
    await sp.locator('select[name="category"]').selectOption('Instrumentation & Control');
    await sp.locator('select[name="severity"]').selectOption('MAJOR');
    await sp.locator('select[name="priority"]').selectOption('HIGH');
    await sp.getByRole('button', { name: 'Save classification' }).click();
    await sp.getByRole('button', { name: 'Save response' }).waitFor();
  }
  if (await sp.getByRole('button', { name: 'Save response' }).isVisible().catch(() => false)) {
    await sp.locator('textarea[name="body"]').fill('SCADA Modbus TCP register map will be issued as an appendix covering breaker status and remote trip alarms.');
    await sp.getByRole('button', { name: 'Save response' }).click();
    await sp.locator('details.step summary', { hasText: 'Go to evidence' }).waitFor();
  }
  if (await sp.locator('details.step summary', { hasText: 'Go to evidence' }).isVisible().catch(() => false)) {
    await sp.locator('details.step summary', { hasText: 'Go to evidence' }).click();
    const goEv = sp.locator('form').filter({ has: sp.getByRole('button', { name: 'Go to evidence' }) });
    await goEv.locator('input[name="reason"]').fill('Standard interface appendix; no extra clarification, decision or action needed.');
    await goEv.getByRole('button', { name: 'Go to evidence' }).click();
    await sp.waitForTimeout(500);
  }
  const evForm = sp.locator('form').filter({ has: sp.getByRole('button', { name: 'Upload' }) });
  if (await evForm.isVisible().catch(() => false)) {
    await evForm.locator('input[type="file"][name="file"]').setInputFiles(path.join(outDir, 'inputs', 'SUB-01-Fault-Calc-v2.pdf'));
    await evForm.locator('input[name="evidenceType"]').fill('Appendix reference');
    await evForm.getByRole('button', { name: 'Upload' }).click();
    await sp.getByRole('button', { name: 'Submit for approval' }).waitFor();
  }
  if (await sp.getByRole('button', { name: 'Submit for approval' }).isVisible().catch(() => false)) {
    await sp.getByRole('button', { name: 'Submit for approval' }).click();
    await sp.getByText('You wrote this response, so someone else must approve it.').waitFor();
  }
}
const cookies = await setupCtx.cookies();
await setupCtx.close();

// 2. Record the clean 5.8s clip on a fresh context wearing the exact Scene 15 HUD & spotlight
const recCtx = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  recordVideo: { dir: rawDir, size: { width: 1440, height: 900 } },
});
await recCtx.addCookies(cookies);
await recCtx.addInitScript(() => {
  const mount = () => {
    if (!document.body) return;
    if (!document.getElementById('demo-hud-root')) {
      const hud = document.createElement('div');
      hud.id = 'demo-hud-root';
      hud.style.cssText = 'position:fixed;left:12px;bottom:10px;max-width:204px;background:rgba(8,23,17,0.94);color:#eef5f0;border:1px solid rgba(61,205,88,0.65);border-left:4px solid #3dcd58;border-radius:4px;padding:7px 10px;font-family:"Segoe UI",system-ui,sans-serif;font-size:11.5px;line-height:1.3;box-shadow:0 6px 18px rgba(0,0,0,0.3);z-index:2147483645;pointer-events:none;';
      hud.innerHTML = '<div><span style="background:#3dcd58;color:#082016;font-weight:700;font-size:10px;padding:1px 7px;border-radius:999px">8 / 10</span></div><div style="color:#9fe8ae;font-weight:600;font-size:11px;margin-top:3px">Obs #6 · Evidence</div><div style="color:#e3eee7;font-size:10.5px;margin-top:2px">Evidence rejected v1 → replaced v2 → 4-eyes</div>';
      document.body.appendChild(hud);
    }
    if (!document.getElementById('demo-spot-ring')) {
      const ring = document.createElement('div');
      ring.id = 'demo-spot-ring';
      ring.style.cssText = 'position:fixed;display:none;border:3px solid #3dcd58;border-radius:8px;box-shadow:0 0 0 9999px rgba(6,18,12,0.40), 0 0 24px rgba(61,205,88,0.45);z-index:2147483642;pointer-events:none;';
      document.body.appendChild(ring);
    }
    if (!document.getElementById('demo-spot-label')) {
      const lbl = document.createElement('div');
      lbl.id = 'demo-spot-label';
      lbl.style.cssText = 'position:fixed;display:none;background:#092016;color:#f3faf5;border:1.5px solid #3dcd58;border-radius:999px;padding:5px 14px;font-family:"Segoe UI",system-ui,sans-serif;font-size:12.5px;font-weight:600;box-shadow:0 8px 24px rgba(0,0,0,0.4);z-index:2147483644;pointer-events:none;white-space:nowrap;';
      document.body.appendChild(lbl);
    }
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
});

const rp = await recCtx.newPage();
await rp.goto(`${BASE_URL}/comments/10`, { waitUntil: 'networkidle' });
const guardBox = await rp.getByText('You wrote this response, so someone else must approve it.').boundingBox();
if (!guardBox) throw new Error('Four-eyes guard message not visible on /comments/10');
await rp.waitForTimeout(400);
await rp.evaluate((rect) => {
  const ring = document.getElementById('demo-spot-ring');
  const lbl = document.getElementById('demo-spot-label');
  const pad = 8;
  const x = Math.max(4, rect.x - pad);
  const y = Math.max(4, rect.y - pad);
  const w = Math.min(window.innerWidth - x - 4, rect.width + pad * 2);
  const h = Math.min(window.innerHeight - y - 4, rect.height + pad * 2);
  ring.style.display = 'block';
  ring.style.left = `${x}px`;
  ring.style.top = `${y}px`;
  ring.style.width = `${w}px`;
  ring.style.height = `${h}px`;
  lbl.textContent = 'Four-eyes guard: author cannot self-approve';
  lbl.style.display = 'block';
  lbl.style.left = `${Math.max(16, Math.min(window.innerWidth - 360, x - 30))}px`;
  lbl.style.top = `${y > 48 ? y - 40 : y + h + 10}px`;
}, guardBox);
await rp.waitForTimeout(5400);
await recCtx.close();
await browser.close();

const rawFiles = readdirSync(rawDir).filter((f) => f.endsWith('.webm')).sort();
if (!rawFiles.length) throw new Error('No four-eyes clip recorded.');
console.log('FOUR-EYES CLIP READY:', path.join(rawDir, rawFiles[0]));
