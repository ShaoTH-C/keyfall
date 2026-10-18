import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const base = process.argv[2] ?? 'http://localhost:4173/';
const video = process.argv[3] ?? fileURLToPath(new URL('../../media/real/bili-BV1zvcXzAEqe.mp4', import.meta.url));
const out = process.argv[4] ?? fileURLToPath(new URL('../../../docs/screens/', import.meta.url));
if (!fs.existsSync(video)) {
  console.log(`skip: ${video} not found`);
  process.exit(0);
}

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const problems: string[] = [];
try {
  const ctx = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1440, height: 900 } });
  const app = await ctx.newPage();
  app.on('pageerror', (e) => problems.push(`pageerror ${e.message}`));
  app.on('console', (m) => {
    if (m.type() === 'error') problems.push(`console.error ${m.text()}`);
  });
  await app.goto(base);
  const t0 = Date.now();
  await app.locator('input[type=file][accept^="video"]').setInputFiles(video);
  await app.locator('.analysis').waitFor({ timeout: 15000 });
  await app.locator('.analysis-progress').waitFor({ timeout: 60000 });
  await app.waitForTimeout(20000);
  await app.screenshot({ path: `${out}file-analysis-light.png` });
  console.log('mid-run:', (await app.locator('.side').innerText()).replace(/\s+/g, ' ').slice(0, 240));
  console.log('preview box:', await app.locator('.preview').boundingBox(), 'strip box:', await app.locator('.preview-strip').boundingBox());
  await app.waitForSelector('.page svg, .score-col .notice.danger, .error-view, .empty-view', { timeout: 30 * 60_000 });
  const analysed = (Date.now() - t0) / 1000;
  await app.waitForTimeout(1500);
  await app.screenshot({ path: `${out}file-results-light.png` });
  console.log(`results after ${analysed.toFixed(0)} s:`, (await app.locator('main').innerText()).replace(/\s+/g, ' ').slice(0, 600));
  await ctx.close();
} finally {
  await browser.close();
}
console.log(problems.length ? `problems:\n${problems.join('\n')}` : 'no console errors');
