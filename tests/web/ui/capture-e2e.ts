import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import type { Page } from 'playwright';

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

const problems: string[] = [];
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? 'ok' : 'FAIL'}: ${what}`);
  if (!ok) problems.push(`check failed: ${what}`);
};

function setVisible(app: Page, visible: boolean): Promise<void> {
  return app.evaluate((v) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (v ? 'visible' : 'hidden') });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => !v });
    document.dispatchEvent(new Event('visibilitychange'));
  }, visible);
}

const pipOpen = (app: Page) => app.evaluate(() => !!(globalThis as { documentPictureInPicture?: { window: Window | null } }).documentPictureInPicture?.window);

async function pipShot(pip: Page, name: string, theme: 'light' | 'dark' = 'light'): Promise<void> {
  await pip.emulateMedia({ colorScheme: theme });
  await pip.waitForTimeout(200);
  await pip.screenshot({ path: `${out}${name}.png` });
  console.log('saved', name);
}

async function openedPip(app: Page, click: () => Promise<void>): Promise<Page | null> {
  const popup = app.waitForEvent('popup', { timeout: 5000 }).catch(() => null);
  await click();
  const pip = await popup;
  if (pip) await pip.setViewportSize({ width: 340, height: 236 });
  return pip;
}

const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--auto-select-tab-capture-source-by-title=KEYFALL-FIXTURE', '--autoplay-policy=no-user-gesture-required'],
});
try {
  const ctx = await browser.newContext({ locale: 'zh-CN' });
  const player = await ctx.newPage();
  await player.setViewportSize({ width: 1280, height: 720 });
  await player.goto(`http://localhost:${port}/`);
  await player.locator('#v').evaluate((v: HTMLVideoElement) => new Promise((r) => (v.readyState >= 2 ? r(null) : v.addEventListener('loadeddata', () => r(null), { once: true }))));
  const play = () =>
    player.locator('#v').evaluate((v: HTMLVideoElement) => {
      v.currentTime = 0;
      void v.play();
      return v.duration;
    });

  const app = await ctx.newPage();
  await app.setViewportSize({ width: 1440, height: 900 });
  app.on('pageerror', (e) => problems.push(`pageerror ${e.message}`));
  app.on('console', (m) => {
    if (m.type() === 'error') problems.push(`console.error ${m.text()}`);
  });
  app.on('dialog', (d) => void d.accept());
  await app.goto(base);

  const pip = await openedPip(app, () => app.getByRole('button', { name: '选择标签页' }).click());
  await app.locator('.analysis').waitFor({ timeout: 15000 });
  check(!!pip, 'the floating window opened with the capture click');
  const duration = await play();
  console.log(`capturing ${duration.toFixed(1)} s of video`);
  await app.waitForTimeout(Math.min(12000, duration * 400));
  await app.screenshot({ path: `${out}capture-analysis-light.png` });
  const status = (await app.locator('.side').innerText()).replace(/\s+/g, ' ');
  console.log('mid-capture:', status.slice(0, 200));
  if (pip) {
    const body = await pip.locator('.pip').innerText();
    console.log('floating window:', body.replace(/\s+/g, ' '));
    check((await pip.locator('.pip-title').count()) === 1 && (await pip.locator('.pip .status').count()) === 1, 'title and status in the floating window');
    check(!/\d/.test(await pip.locator('.pip .status, .pip .live-line, .pip .notice').allInnerTexts().then((t) => t.join(' '))), 'no numbers in the floating window');
    await pipShot(pip, 'pip-tracking-light');
    await pipShot(pip, 'pip-tracking-dark', 'dark');
    await pip.emulateMedia({ colorScheme: 'light' });
  }
  await setVisible(app, false);
  await player.locator('#v').evaluate((v: HTMLVideoElement) => new Promise((r) => (v.ended ? r(null) : v.addEventListener('ended', () => r(null), { once: true }))));
  await app.waitForTimeout(1500);
  if (!(await app.locator('.results').count())) await app.getByRole('button', { name: '停止并出谱' }).click();
  await app.waitForSelector('.page svg, .score-col .notice.danger, .error-view, .empty-view', { timeout: 90000 });
  if (pip) {
    const done = await pip
      .locator('.pip', { hasText: '乐谱好了' })
      .waitFor({ timeout: 30000 })
      .then(() => true)
      .catch(() => false);
    check(done, 'the floating window says the score is ready');
    if (done) await pipShot(pip, 'pip-done-light');
    await setVisible(app, true);
    await app.waitForTimeout(1000);
    check(!(await pipOpen(app)), 'the floating window closes once keyfall is in view');
  }
  await app.waitForTimeout(1000);
  await app.screenshot({ path: `${out}capture-results-light.png` });
  const summary = await app.locator('.info').innerText().catch(() => '(no summary)');
  console.log('results:', summary.replace(/\s+/g, ' '));

  await app.getByRole('button', { name: '重新开始' }).click();
  await app.locator('.start').waitFor();
  const pip2 = await openedPip(app, () => app.getByRole('button', { name: '选择标签页' }).click());
  await app.locator('.analysis').waitFor({ timeout: 15000 });
  await play();
  await app.getByText('88 键').first().waitFor({ timeout: 20000 });
  await app.waitForTimeout(2000);
  await app.getByRole('button', { name: '手动标定' }).click();
  const canvas = app.locator('.preview canvas');
  await app.locator('#manual-title').waitFor({ timeout: 10000 });
  const box = await canvas.boundingBox();
  if (!box) throw new Error('no preview canvas');
  await canvas.click({ position: { x: box.width * 0.005, y: box.height * 0.885 } });
  await canvas.click({ position: { x: box.width * 0.995, y: box.height * 0.995 } });
  await app.waitForTimeout(300);
  check((await app.locator('.side').innerText()).includes('确认后之前读到的部分不算，要把视频拉回开头再放一遍。'), 'the manual form says the video has to be played again');
  await app.screenshot({ path: `${out}capture-manual-light.png` });
  await app.emulateMedia({ colorScheme: 'dark' });
  await app.waitForTimeout(200);
  await app.screenshot({ path: `${out}capture-manual-dark.png` });
  await app.emulateMedia({ colorScheme: 'light' });
  await app.getByRole('button', { name: '使用这个键盘' }).click();
  await app.waitForTimeout(1200);
  check((await app.locator('.side .notice').allInnerTexts()).includes('键盘改好了：把视频拉回开头再放一遍'), 'the side column asks for a replay');
  await app.screenshot({ path: `${out}capture-replay-light.png` });
  await app.emulateMedia({ colorScheme: 'dark' });
  await app.waitForTimeout(200);
  await app.screenshot({ path: `${out}capture-replay-dark.png` });
  await app.emulateMedia({ colorScheme: 'light' });
  if (pip2) {
    check((await pip2.locator('.pip').innerText()).includes('键盘改好了'), 'the floating window asks for a replay');
    await pipShot(pip2, 'pip-replay-light');
    await pip2.close();
    await app.waitForTimeout(500);
    check((await app.evaluate(() => localStorage.getItem('keyfall.pip'))) === 'off', 'closing the window during a run is remembered');
    check((await app.locator('.pip-toggle').textContent()) === '打开悬浮窗', 'the button offers the window again');
    const again = await openedPip(app, () => app.locator('.pip-toggle').click());
    check(!!again && (await app.evaluate(() => localStorage.getItem('keyfall.pip'))) === 'on', 'its button opens it again and turns it back on');
  }
  await app.getByRole('button', { name: '取消' }).click();
  await app.locator('.start').waitFor();
  await app.waitForTimeout(500);
  check(!(await pipOpen(app)), 'the floating window goes with the run');
  await ctx.close();
} finally {
  await browser.close();
  server.close();
}
console.log(problems.length ? `problems:\n${problems.join('\n')}` : 'no console errors');
