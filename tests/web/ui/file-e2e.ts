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
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? 'ok' : 'FAIL'}: ${what}`);
  if (!ok) problems.push(`check failed: ${what}`);
};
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

  const range = await app.locator('.keyboard-range').textContent();
  await app.evaluate(() => {
    const w = window as unknown as { progress: number[] };
    w.progress = [];
    const id = setInterval(() => {
      const el = document.querySelector('.analysis-progress');
      if (!el) return clearInterval(id);
      w.progress.push(Number(el.getAttribute('aria-valuenow')));
    }, 200);
  });
  await app.getByRole('button', { name: '高八度' }).click();
  await app.waitForTimeout(2000);
  const moved = await app.locator('.keyboard-range').textContent();
  console.log(`keyboard ${range} -> ${moved}`);
  check(moved !== range, 'the keyboard labels moved up an octave');
  await app.screenshot({ path: `${out}file-octave-light.png` });

  await app.waitForSelector('.page svg, .score-col .notice.danger, .error-view, .empty-view', { timeout: 30 * 60_000 });
  const analysed = (Date.now() - t0) / 1000;
  const progress = await app.evaluate(() => (window as unknown as { progress: number[] }).progress);
  const drops = progress.filter((p, i) => i > 0 && p < progress[i - 1]).length;
  console.log(`progress samples after the click: ${progress.length}, first ${progress[0]}, last ${progress[progress.length - 1]}, drops ${drops}`);
  check(progress.length > 10 && drops === 0, 'the analysis went on without starting over');
  await app.waitForTimeout(1500);
  await app.screenshot({ path: `${out}file-results-light.png` });
  console.log(`results after ${analysed.toFixed(0)} s:`, (await app.locator('main').innerText()).replace(/\s+/g, ' ').slice(0, 600));
  await app.getByRole('tab', { name: '修正' }).click();
  const octave = await app.locator('.fix-row', { hasText: '整体八度' }).locator('.fix-value').textContent();
  check(octave === '+1 个八度', `修正 shows the octave set during the run (${octave})`);
  await app.getByRole('tab', { name: '信息' }).click();
  const folded = app.locator('.info details summary');
  if (await folded.count()) await folded.click();
  const notes = await app.locator('.info .notice').allInnerTexts();
  console.log('信息 notes:', notes);
  const english = notes.filter((t) => /[A-Za-z]{3,}/.test(t.replace(/MIDI|MusicXML|PDF|keyfall/g, '')));
  check(english.length === 0, `信息 says every note in Chinese${english.length ? `: ${english.join(' | ')}` : ''}`);
  await ctx.close();
} finally {
  await browser.close();
}
console.log(problems.length ? `problems:\n${problems.join('\n')}` : 'no console errors');
