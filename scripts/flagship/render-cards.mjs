// Renders crisp 1920x1080 30fps animated title, chapter, and outro cards via Playwright
// matching the Schneider Electric app design tokens (#0d221a rail, #3dcd58 green, Bahnschrift).
// Zero external dependencies beyond Playwright + ffmpeg.
//
// Usage:
//   node scripts/flagship/render-cards.mjs

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { CHAPTER_CARDS } from './cues.mjs';

const DEFAULT_FFMPEG = path.join(process.env.USERPROFILE || '', 'Downloads', 'DSA', 'ffmpeg.exe');
const FFMPEG = process.env.FFMPEG_PATH || (existsSync(DEFAULT_FFMPEG) ? DEFAULT_FFMPEG : 'ffmpeg');
if (FFMPEG !== 'ffmpeg' && !existsSync(FFMPEG)) throw new Error(`ffmpeg not found at ${FFMPEG}`);

const baseOut = path.resolve('storage/demo-videos/flagship');
const cardsDir = path.join(baseOut, 'cards');
const rawDir = path.join(baseOut, '_cards_raw');
rmSync(rawDir, { recursive: true, force: true });
mkdirSync(cardsDir, { recursive: true });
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

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const baseCss = `
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 1920px; height: 1080px; overflow: hidden;
    background: radial-gradient(circle at 82% 20%, rgba(61, 205, 88, 0.16), transparent 44%),
                radial-gradient(circle at 15% 85%, rgba(0, 122, 51, 0.22), transparent 50%),
                linear-gradient(135deg, #071510 0%, #0d221a 55%, #091a14 100%);
    color: #f3f7f5;
    font-family: "Segoe UI", system-ui, sans-serif;
  }
  .grid {
    position: fixed; inset: 0;
    background-image:
      linear-gradient(rgba(61, 205, 88, 0.045) 1px, transparent 1px),
      linear-gradient(90deg, rgba(61, 205, 88, 0.045) 1px, transparent 1px);
    background-size: 64px 64px;
    mask-image: linear-gradient(180deg, rgba(0,0,0,0.8), rgba(0,0,0,0.25));
  }
  .frame {
    position: relative; z-index: 2;
    width: 100%; height: 100%;
    padding: 96px 128px;
    display: flex; flex-direction: column; justify-content: center;
  }
  .kicker {
    display: inline-flex; align-items: center; gap: 12px;
    font: 700 18px/1 "Bahnschrift", "Segoe UI", sans-serif;
    letter-spacing: 0.18em; color: #3dcd58;
    text-transform: uppercase;
    margin-bottom: 26px;
    opacity: 0; transform: translateY(16px);
    animation: rise 0.48s cubic-bezier(.22,.61,.36,1) 0.12s forwards;
  }
  .dot {
    width: 11px; height: 11px; border-radius: 50%;
    background: #3dcd58; box-shadow: 0 0 18px rgba(61,205,88,0.85);
  }
  h1 {
    font-family: "Bahnschrift", "DIN Alternate", "Segoe UI", sans-serif;
    font-weight: 700; letter-spacing: -0.015em; line-height: 1.08;
    opacity: 0; transform: translateY(24px);
    animation: rise 0.56s cubic-bezier(.22,.61,.36,1) 0.24s forwards;
  }
  .sub {
    margin-top: 24px;
    font: 400 28px/1.45 "Segoe UI", sans-serif;
    color: #c5d6ce; max-width: 1280px;
    opacity: 0; transform: translateY(20px);
    animation: rise 0.52s cubic-bezier(.22,.61,.36,1) 0.38s forwards;
  }
  .bar {
    height: 4px; width: 0;
    background: linear-gradient(90deg, #3dcd58, #00a84c);
    border-radius: 2px; margin-top: 34px;
    animation: grow 0.72s cubic-bezier(.22,.61,.36,1) 0.48s forwards;
  }
  .pillars {
    margin-top: 44px;
    display: grid; grid-template-columns: repeat(5, 1fr); gap: 18px;
  }
  .pillar {
    background: rgba(255,255,255,0.045);
    border: 1px solid rgba(61,205,88,0.22);
    border-radius: 12px; padding: 22px 20px;
    opacity: 0; transform: translateY(22px);
    animation: rise 0.45s cubic-bezier(.22,.61,.36,1) forwards;
  }
  .pillar span {
    display: block; font: 700 18px/1 "Bahnschrift", sans-serif;
    color: #3dcd58; letter-spacing: 0.1em; margin-bottom: 12px;
  }
  .pillar strong {
    display: block; font: 600 20px/1.3 "Segoe UI", sans-serif; color: #f3f7f5;
  }
  .chapter-num {
    font: 700 120px/0.95 "Bahnschrift", "DIN Alternate", sans-serif;
    color: rgba(61,205,88,0.92);
    letter-spacing: -0.02em;
    margin-bottom: 18px;
    opacity: 0; transform: translateY(20px);
    animation: rise 0.45s cubic-bezier(.22,.61,.36,1) 0.08s forwards;
  }
  .outro-grid {
    margin-top: 40px;
    display: grid; grid-template-columns: 1.25fr 0.95fr; gap: 34px;
  }
  .box {
    background: rgba(255,255,255,0.045);
    border: 1px solid rgba(255,255,255,0.12);
    border-radius: 14px; padding: 28px 32px;
    opacity: 0; transform: translateY(20px);
    animation: rise 0.5s cubic-bezier(.22,.61,.36,1) 0.55s forwards;
  }
  .box.green { border-color: rgba(61,205,88,0.34); background: rgba(61,205,88,0.06); }
  .box h3 {
    font: 700 20px/1.2 "Bahnschrift", sans-serif; letter-spacing: 0.08em;
    text-transform: uppercase; color: #3dcd58; margin-bottom: 18px;
  }
  .box.next h3 { color: #f0cf80; }
  .box li {
    list-style: none; display: flex; gap: 14px; align-items: flex-start;
    font: 500 22px/1.38 "Segoe UI", sans-serif; color: #e8f1ed;
    margin-bottom: 14px;
  }
  .box li:last-child { margin-bottom: 0; }
  .chk { color: #3dcd58; font-weight: 800; flex: 0 0 auto; }
  .arr { color: #f0cf80; font-weight: 800; flex: 0 0 auto; }
  .footer {
    position: fixed; left: 128px; right: 128px; bottom: 52px;
    display: flex; justify-content: space-between; align-items: center;
    font: 500 17px/1 "Segoe UI", sans-serif; color: rgba(197,214,206,0.68);
    letter-spacing: 0.04em;
  }
  @keyframes rise { to { opacity: 1; transform: translateY(0); } }
  @keyframes grow { to { width: 180px; } }
`;

function htmlFor(card) {
  if (card.id === 'intro') {
    const pillarsHtml = card.pillars
      .map(([n, label], i) => `<div class="pillar" style="animation-delay:${(0.58 + i * 0.14).toFixed(2)}s"><span>PILLAR ${esc(n)}</span><strong>${esc(label)}</strong></div>`)
      .join('');
    return `<!doctype html><html><head><meta charset="utf-8"><style>${baseCss}</style></head><body>
      <div class="grid"></div>
      <div class="frame">
        <div class="kicker"><span class="dot"></span>${esc(card.kicker)}</div>
        <h1 style="font-size:66px;max-width:1420px;">${esc(card.title)}</h1>
        <p class="sub">${esc(card.subtitle)}</p>
        <div class="bar"></div>
        <div class="pillars">${pillarsHtml}</div>
      </div>
      <div class="footer"><span>ENGINEERING COMMENT RESOLUTION PLATFORM</span><span>LIVE CLEAN-INSTALL WALKTHROUGH · 1080P</span></div>
    </body></html>`;
  }
  if (card.id === 'outro') {
    const built = card.built.map((b) => `<li><span class="chk">&#10003;</span><span>${esc(b)}</span></li>`).join('');
    const next = card.nextItems.map((n) => `<li><span class="arr">&#8594;</span><span>${esc(n)}</span></li>`).join('');
    return `<!doctype html><html><head><meta charset="utf-8"><style>${baseCss}</style></head><body>
      <div class="grid"></div>
      <div class="frame">
        <div class="kicker"><span class="dot"></span>${esc(card.kicker)}</div>
        <h1 style="font-size:64px;">${esc(card.title)}</h1>
        <p class="sub" style="margin-top:16px;font-size:25px;">${esc(card.subtitle)}</p>
        <div class="outro-grid">
          <div class="box green"><h3>Verified Live Today</h3><ul>${built}</ul></div>
          <div class="box next" style="animation-delay:0.75s;"><h3>${esc(card.nextTitle)}</h3><ul>${next}</ul></div>
        </div>
      </div>
      <div class="footer"><span>SCHNEIDER ELECTRIC · PROTOTYPE VALIDATION</span><span>OFFLINE AI MODE · LIVE LLM GATEWAY READY</span></div>
    </body></html>`;
  }
  return `<!doctype html><html><head><meta charset="utf-8"><style>${baseCss}</style></head><body>
    <div class="grid"></div>
    <div class="frame">
      <div class="kicker"><span class="dot"></span>CHAPTER ${esc(card.num)} OF 06</div>
      <div class="chapter-num">${esc(card.num)}</div>
      <h1 style="font-size:74px;max-width:1460px;">${esc(card.title)}</h1>
      <p class="sub" style="font-size:25px;max-width:1540px;">${esc(card.subtitle)}</p>
      <div class="bar"></div>
    </div>
    <div class="footer"><span>AI-ASSISTED ENGINEERING COMMENT PLATFORM</span><span>LIVE DEMONSTRATION</span></div>
  </body></html>`;
}

const { chromium } = await loadPlaywright();
const executablePath = findChromiumExecutable();
const browser = await chromium.launch({ headless: true, executablePath });

try {
  for (const card of Object.values(CHAPTER_CARDS)) {
    const outMp4 = path.join(cardsDir, `${card.id}.mp4`);
    const cardRaw = path.join(rawDir, card.id);
    mkdirSync(cardRaw, { recursive: true });
    const ctx = await browser.newContext({
      viewport: { width: 1920, height: 1080 },
      recordVideo: { dir: cardRaw, size: { width: 1920, height: 1080 } },
    });
    const page = await ctx.newPage();
    await page.setContent(htmlFor(card), { waitUntil: 'load' });
    await page.waitForTimeout(card.durationMs);
    const video = page.video();
    await ctx.close();
    const webmPath = await video.path();

    execFileSync(FFMPEG, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-i', webmPath,
      '-vf', 'fps=30,scale=1920:1080:flags=lanczos,format=yuv420p',
      '-c:v', 'libx264', '-preset', 'medium', '-crf', '18',
      '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
      '-an', '-t', (card.durationMs / 1000).toFixed(3),
      outMp4,
    ]);
    console.log(`Rendered card: ${card.id}.mp4 (${(card.durationMs / 1000).toFixed(1)}s)`);
  }
} finally {
  await browser.close();
}
console.log('All 8 cards rendered cleanly to', cardsDir);
