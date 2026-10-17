import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const base = process.argv[2] ?? 'http://localhost:4173/';
const video = process.argv[3] ?? fileURLToPath(new URL('../../media/corpus/bili-A.mp4', import.meta.url));
const out = process.argv[4] ?? fileURLToPath(new URL('../../../docs/screens/', import.meta.url));
if (!fs.existsSync(video)) {
  console.log(`skip: ${video} not found`);
  process.exit(0);
}

const PLAYER = `<!doctype html><html><head><meta charset="utf-8"><title>KEYFALL-FIXTURE</title></head>
<body style="margin:0;background:#000;overflow:hidden"><video id="v" src="/video.mp4" muted playsinline preload="auto"
style="width:100vw;height:100vh;object-fit:contain;display:block"></video></body></html>`;

const server = http
  .createServer((req, res) => {
    if (req.url === '/video.mp4') {
      res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': fs.statSync(video).size });
      fs.createReadStream(video).pipe(res);
    } else {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(PLAYER);
    }
  })
  .listen(0);
const port = (server.address() as AddressInfo).port;

const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--auto-select-tab-capture-source-by-title=KEYFALL-FIXTURE', '--autoplay-policy=no-user-gesture-required'],
});
const problems: string[] = [];
try {
  const ctx = await browser.newContext({ locale: 'zh-CN' });
  const player = await ctx.newPage();
  await player.setViewportSize({ width: 1280, height: 720 });
  await player.goto(`http://localhost:${port}/`);
  await player.locator('#v').evaluate((v: HTMLVideoElement) => new Promise((r) => (v.readyState >= 2 ? r(null) : v.addEventListener('loadeddata', () => r(null), { once: true }))));

  const app = await ctx.newPage();
  await app.setViewportSize({ width: 1440, height: 900 });
  app.on('pageerror', (e) => problems.push(`pageerror ${e.message}`));
  app.on('console', (m) => {
    if (m.type() === 'error') problems.push(`console.error ${m.text()}`);
  });
  await app.goto(base);
  await app.getByRole('button', { name: '选择标签页或窗口' }).click();
  await app.locator('.analysis').waitFor({ timeout: 15000 });
  const duration = await player.locator('#v').evaluate((v: HTMLVideoElement) => {
    v.currentTime = 0;
    void v.play();
    return v.duration;
  });
  console.log(`capturing ${duration.toFixed(1)} s of video`);
  await app.waitForTimeout(Math.min(12000, duration * 400));
  await app.screenshot({ path: `${out}capture-analysis-light.png` });
  const status = (await app.locator('.analysis-side').innerText()).replace(/\s+/g, ' ');
  console.log('mid-capture:', status.slice(0, 200));
  await player.locator('#v').evaluate((v: HTMLVideoElement) => new Promise((r) => (v.ended ? r(null) : v.addEventListener('ended', () => r(null), { once: true }))));
  await app.waitForTimeout(1500);
  if (!(await app.locator('.results').count())) await app.getByRole('button', { name: '停止并生成乐谱' }).click();
  await app.waitForSelector('.page svg, .page-msg.warn, .error-card, .empty-card', { timeout: 90000 });
  await app.waitForTimeout(1000);
  await app.screenshot({ path: `${out}capture-results-light.png` });
  const summary = await app.locator('.summary').innerText().catch(() => '(no summary)');
  console.log('results:', summary.replace(/\s+/g, ' '));
  await ctx.close();
} finally {
  await browser.close();
  server.close();
}
console.log(problems.length ? `problems:\n${problems.join('\n')}` : 'no console errors');
