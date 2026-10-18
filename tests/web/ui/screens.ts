import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import type { BrowserContext, Page } from 'playwright';

const base = process.argv[2] ?? 'http://localhost:4173/';
const out = process.argv[3] ?? fileURLToPath(new URL('../../../docs/screens/', import.meta.url));
fs.mkdirSync(out, { recursive: true });

const problems: string[] = [];

function watch(page: Page, label: string): void {
  page.on('pageerror', (e) => problems.push(`${label}: pageerror ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') problems.push(`${label}: console.${m.type()} ${m.text()}`);
  });
}

async function shot(page: Page, name: string, opts: { fullPage?: boolean } = {}): Promise<void> {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: `${out}${name}.png`, fullPage: opts.fullPage ?? false });
  console.log('saved', name);
}

async function demoToResults(ctx: BrowserContext, theme: 'light' | 'dark', width: number): Promise<Page> {
  const page = await ctx.newPage();
  watch(page, `demo-${theme}-${width}`);
  await page.setViewportSize({ width, height: 900 });
  await page.emulateMedia({ colorScheme: theme });
  await page.goto(`${base}?demo`);
  await page.getByRole('button', { name: '开始演示' }).click();
  await page.getByText('88 键 A0–C8').first().waitFor({ timeout: 90000 });
  await page.waitForTimeout(6500);
  return page;
}

const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 1, locale: 'zh-CN' });
  await ctx.grantPermissions(['local-fonts'], { origin: new URL(base).origin });

  for (const theme of ['light', 'dark'] as const) {
    const page = await ctx.newPage();
    watch(page, `start-${theme}`);
    await page.emulateMedia({ colorScheme: theme });
    await page.goto(base);
    await page.locator('.start').waitFor();
    await shot(page, `start-${theme}`);
    await page.close();
  }

  for (const theme of ['light', 'dark'] as const) {
    const page = await demoToResults(ctx, theme, 1440);
    await shot(page, `analysis-${theme}`);
    await page.getByRole('button', { name: '停止并生成乐谱' }).first().click();
    await page.locator('.page svg').first().waitFor({ timeout: 120000 });
    await page.waitForTimeout(800);
    await shot(page, `results-${theme}`);
    await page.locator('.fixes').screenshot({ path: `${out}corrections-${theme}.png` });
    console.log('saved', `corrections-${theme}`);
    await page.close();
  }

  {
    const page = await demoToResults(ctx, 'light', 1280);
    await page.getByRole('button', { name: '手动标定' }).click();
    const canvas = page.locator('.preview canvas');
    const box = await canvas.boundingBox();
    if (!box) throw new Error('no preview canvas');
    // fixture keyboard: x 1-836 of 855 px, keys from y 476 of 633
    await canvas.click({ position: { x: (2 / 855) * box.width, y: (476 / 633) * box.height } });
    await canvas.click({ position: { x: (836 / 855) * box.width, y: (577 / 633) * box.height } });
    await page.waitForTimeout(300);
    await shot(page, 'manual-light');
    await page.getByRole('button', { name: '使用这个键盘' }).click();
    await page.waitForTimeout(1500);
    await page.getByRole('button', { name: '停止并生成乐谱' }).first().click();
    await page.locator('.page svg').first().waitFor({ timeout: 120000 });
    const download = page.waitForEvent('download', { timeout: 30000 }).catch(() => null);
    await page.getByRole('button', { name: /^PDF/ }).click();
    const d = await download;
    if (d) {
      const pdfOut = process.env.KEYFALL_PDF_OUT;
      if (pdfOut) await d.saveAs(pdfOut);
      console.log('pdf downloaded', d.suggestedFilename(), pdfOut ?? '(not saved; set KEYFALL_PDF_OUT)');
    } else {
      console.log('no pdf download; fallback shown:', await page.locator('.fallback').isVisible());
    }
    await page.waitForTimeout(500);
    await page.locator('.downloads').screenshot({ path: `${out}downloads-light.png` });

    const title = page.getByRole('textbox', { name: '乐谱标题' });
    await title.fill('改过的标题 Etude');
    await title.press('Enter');
    await page.locator('.page svg', { hasText: '改过的标题 Etude' }).first().waitFor({ timeout: 90000 });
    console.log('title edit re-rendered the score');
    await page.getByRole('button', { name: '×2' }).click();
    await page.locator('.page svg').first().waitFor();
    await page.waitForTimeout(600);
    console.log('after ×2:', await page.locator('.fix-value').first().textContent(), '| busy:', await page.locator('.pages.busy').count());

    await page.getByRole('button', { name: '关于' }).click();
    await page.waitForTimeout(300);
    await shot(page, 'about-light');
    await page.close();
  }

  {
    const page = await demoToResults(ctx, 'dark', 920);
    await shot(page, 'analysis-narrow-dark');
    await page.getByRole('button', { name: '停止并生成乐谱' }).first().click();
    await page.locator('.page svg').first().waitFor({ timeout: 120000 });
    await page.waitForTimeout(800);
    await shot(page, 'results-narrow-dark');
    await page.close();
  }
  await ctx.close();
} finally {
  await browser.close();
}
console.log(problems.length ? `problems:\n${problems.join('\n')}` : 'no console errors');
