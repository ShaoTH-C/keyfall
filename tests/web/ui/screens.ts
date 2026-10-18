import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import type { BrowserContext, Page } from 'playwright';

const base = process.argv[2] ?? 'http://localhost:4173/';
const out = process.argv[3] ?? fileURLToPath(new URL('../../../docs/screens/', import.meta.url));
fs.mkdirSync(out, { recursive: true });

const problems: string[] = [];
const facts: Record<string, unknown> = {};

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

async function measure(page: Page, name: string): Promise<void> {
  facts[name] = await page.evaluate(() => {
    const box = (sel: string) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)];
    };
    const probe = document.createElement('i');
    probe.style.color = getComputedStyle(document.documentElement).getPropertyValue('--accent');
    document.body.append(probe);
    const accent = getComputedStyle(probe).color;
    probe.remove();
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && r.bottom > 0 && r.top < innerHeight;
    };
    const filled = [...document.querySelectorAll('button')].filter((b) => visible(b) && getComputedStyle(b).backgroundColor === accent).map((b) => b.textContent?.trim() || b.getAttribute('aria-label') || b.className);
    const shadows = [...document.querySelectorAll('body *')]
      .filter((el) => visible(el) && getComputedStyle(el).boxShadow !== 'none' && !el.closest('.page, .menu, .dialog') && !el.matches('.seg button.on'))
      .map((el) => el.className.toString() || el.tagName)
      .slice(0, 8);
    const small = [...document.querySelectorAll('body *')].filter((el) => {
      if (!visible(el) || el.closest('svg')) return false;
      const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent?.trim());
      return own && parseFloat(getComputedStyle(el).fontSize) < 11;
    }).length;
    const font = (sel: string) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const s = getComputedStyle(el);
      return `${s.fontSize}/${s.lineHeight} ${s.fontWeight} ${s.fontFamily.split(',')[0]}`;
    };
    const buttons = [...document.querySelectorAll('button')].filter((b) => visible(b) && !b.classList.contains('link')).map((b) => Math.round(b.getBoundingClientRect().height));
    const own = (el: Element) => [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent ?? '').join('').trim();
    const lum = (c: string) => {
      const [r, g, b] = (c.match(/[\d.]+/g) ?? ['0', '0', '0']).map(Number);
      const f = (v: number) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const texts = [...document.querySelectorAll('body *')].filter((el) => visible(el) && !el.closest('svg') && own(el));
    const darkMode = getComputedStyle(document.body).backgroundColor === 'rgb(21, 22, 24)';
    const dim = darkMode
      ? texts.filter((el) => !el.closest('.page, .preview, .player-stage, .btn.primary, .player-play, .tip') && lum(getComputedStyle(el).color) < lum('rgb(141, 138, 133)') - 1e-4).map((el) => `${el.className || el.tagName}: ${own(el).slice(0, 20)}`)
      : null;
    const all = texts.filter((el) => !el.closest('.page')).map(own).join(' ');
    return {
      dimText: dim,
      latin: [...new Set(all.match(/[A-Za-z][A-Za-z0-9]*/g) ?? [])].join(' '),
      exclamation: /[!！]/.test(all),
      emoji: /\p{Extended_Pictographic}/u.test(all),
      fonts: Object.fromEntries(['.start-sub', '.source-text p', '.source-text h2', '.results-meta', '.kv dd', '.btn', '.btn.small', '.label', '.hint', '.footer', '.tabs button', '.side-hint', '.player-time'].map((q) => [q, font(q)])),
      bg: getComputedStyle(document.body).backgroundColor,
      header: box('.header'),
      overflowX: document.documentElement.scrollWidth > innerWidth,
      filled,
      shadows,
      textBelow11: small,
      lowestButton: buttons.length ? Math.min(...buttons) : null,
      h1: font('h1'),
      title: font('.results-title .title-input'),
      preview: box('.preview'),
      roll: box('.roll'),
      side: box('.side-panel') ?? box('.side'),
      playerRow: box('.player-row'),
      play: box('.player-play'),
      footer: box('.footer'),
      sources: document.querySelectorAll('.sources .source').length,
    };
  });
}

async function demoToAnalysis(ctx: BrowserContext, theme: 'light' | 'dark', width: number): Promise<Page> {
  const page = await ctx.newPage();
  watch(page, `demo-${theme}-${width}`);
  await page.setViewportSize({ width, height: 900 });
  await page.emulateMedia({ colorScheme: theme });
  await page.goto(`${base}?demo`);
  await page.getByRole('button', { name: '没有视频？看一遍演示' }).click();
  await page.getByText('88 键 A0–C8').first().waitFor({ timeout: 90000 });
  await page.waitForTimeout(6500);
  return page;
}

async function toResults(page: Page): Promise<void> {
  await page.getByRole('button', { name: '停止并出谱' }).first().click();
  await page.locator('.page svg').first().waitFor({ timeout: 120000 });
  await page.waitForTimeout(800);
}

const tab = (page: Page, name: string) => page.getByRole('tab', { name }).click();

const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, locale: 'zh-CN' });
  await ctx.grantPermissions(['local-fonts'], { origin: new URL(base).origin });

  for (const theme of ['light', 'dark'] as const) {
    const page = await ctx.newPage();
    watch(page, `start-${theme}`);
    await page.emulateMedia({ colorScheme: theme });
    await page.goto(base);
    await page.locator('.start').waitFor();
    await measure(page, `start-${theme}`);
    await shot(page, `start-${theme}`);
    await page.close();
  }

  {
    const page = await ctx.newPage();
    watch(page, 'start-phone');
    await page.setViewportSize({ width: 360, height: 780 });
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto(base);
    await page.locator('.start').waitFor();
    await measure(page, 'start-phone-light');
    await shot(page, 'start-phone-light', { fullPage: true });
    await page.close();
  }

  for (const theme of ['light', 'dark'] as const) {
    const page = await demoToAnalysis(ctx, theme, 1440);
    await measure(page, `analysis-${theme}`);
    await shot(page, `analysis-${theme}`);
    await toResults(page);
    await measure(page, `results-${theme}`);
    await shot(page, `results-${theme}`);
    await tab(page, '修正');
    await page.waitForTimeout(200);
    await page.locator('.side-panel').screenshot({ path: `${out}corrections-${theme}.png` });
    console.log('saved', `corrections-${theme}`);
    await page.getByRole('button', { name: '瀑布流' }).click();
    await page.waitForTimeout(400);
    await measure(page, `results-waterfall-${theme}`);
    await shot(page, `results-waterfall-${theme}`);
    await page.getByRole('button', { name: '瀑布流' }).click();
    await page.close();
  }

  {
    const page = await demoToAnalysis(ctx, 'light', 1440);
    await page.getByRole('button', { name: '手动标定' }).click();
    const canvas = page.locator('.preview canvas');
    const box = await canvas.boundingBox();
    if (!box) throw new Error('no preview canvas');
    // fixture keyboard: x 1-836 of 855 px, keys from y 476 of 633
    await canvas.click({ position: { x: (2 / 855) * box.width, y: (476 / 633) * box.height } });
    await canvas.click({ position: { x: (836 / 855) * box.width, y: (577 / 633) * box.height } });
    await page.waitForTimeout(300);
    await measure(page, 'manual-light');
    await shot(page, 'manual-light');
    await page.getByRole('button', { name: '使用这个键盘' }).click();
    await page.waitForTimeout(1500);
    await toResults(page);
    await page.getByRole('button', { name: '下载' }).click();
    const download = page.waitForEvent('download', { timeout: 30000 }).catch(() => null);
    await page.getByRole('menuitem', { name: /^PDF/ }).click();
    const d = await download;
    if (d) {
      const pdfOut = process.env.KEYFALL_PDF_OUT;
      if (pdfOut) await d.saveAs(pdfOut);
      console.log('pdf downloaded', d.suggestedFilename(), pdfOut ?? '(not saved; set KEYFALL_PDF_OUT)');
    } else {
      console.log('no pdf download; fallback shown:', await page.locator('.fallback').isVisible());
    }
    await page.waitForTimeout(500);
    await measure(page, 'downloads-light');
    await shot(page, 'downloads-light');
    await page.keyboard.press('Escape');

    const title = page.getByRole('textbox', { name: '乐谱标题' });
    await title.fill('改过的标题 Etude');
    await title.press('Enter');
    await page.locator('.page svg', { hasText: '改过的标题 Etude' }).first().waitFor({ timeout: 90000 });
    console.log('title edit re-rendered the score');
    await tab(page, '修正');
    await page.getByRole('button', { name: '×2' }).click();
    await page.locator('.page svg').first().waitFor();
    await page.waitForTimeout(600);
    console.log('after ×2:', await page.locator('.fix-value').first().textContent(), '| busy:', await page.locator('.pages.busy').count());

    await page.getByRole('button', { name: '关于' }).click();
    await page.waitForTimeout(300);
    await shot(page, 'about-light');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: '第三方组件' }).click();
    await page.waitForTimeout(300);
    await shot(page, 'about-licenses-light');
    await page.close();
  }

  {
    const page = await demoToAnalysis(ctx, 'dark', 920);
    await measure(page, 'analysis-narrow-dark');
    await shot(page, 'analysis-narrow-dark');
    await toResults(page);
    await measure(page, 'results-narrow-dark');
    await shot(page, 'results-narrow-dark');
    await page.close();
  }
  {
    const page = await demoToAnalysis(ctx, 'light', 920);
    await measure(page, 'analysis-narrow-light');
    await shot(page, 'analysis-narrow-light');
    await toResults(page);
    await measure(page, 'results-narrow-light');
    await shot(page, 'results-narrow-light');
    await page.close();
  }
  {
    const page = await demoToAnalysis(ctx, 'light', 360);
    await page.setViewportSize({ width: 360, height: 780 });
    await page.waitForTimeout(300);
    await measure(page, 'analysis-phone-light');
    await shot(page, 'analysis-phone-light');
    await toResults(page);
    await measure(page, 'results-phone-light');
    await shot(page, 'results-phone-light');
    await page.close();
  }
  await ctx.close();
} finally {
  await browser.close();
}
console.log(JSON.stringify(facts, null, 1));
console.log(problems.length ? `problems:\n${problems.join('\n')}` : 'no console errors');
