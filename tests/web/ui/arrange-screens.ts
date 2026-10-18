import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import type { BrowserContext, Page } from 'playwright';

const base = process.argv[2] ?? 'http://localhost:4183/';
const out = process.argv[3] ?? fileURLToPath(new URL('../../../_scratch/ui-arrange/', import.meta.url));
const fixture = (name: string) => fileURLToPath(new URL(`../../../src/web/ui/dev/${name}`, import.meta.url));
fs.mkdirSync(out, { recursive: true });

const problems: string[] = [];
const facts: Record<string, unknown> = {};

function watch(page: Page, label: string): void {
  page.on('pageerror', (e) => problems.push(`${label}: pageerror ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') problems.push(`${label}: console.${m.type()} ${m.text()}`);
  });
}

async function shot(page: Page, name: string): Promise<void> {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: `${out}${name}.png` });
  console.log('saved', name);
}

async function settled(page: Page): Promise<number> {
  const t0 = Date.now();
  await page.waitForFunction(() => !document.querySelector('.pages.busy') && !!document.querySelector('.page svg'), null, { timeout: 120000 });
  return Date.now() - t0;
}

async function demoResults(ctx: BrowserContext, theme: 'light' | 'dark'): Promise<Page> {
  const page = await ctx.newPage();
  watch(page, `engine-${theme}`);
  await page.emulateMedia({ colorScheme: theme });
  await page.goto(`${base}?demo=engine`);
  await page.getByRole('button', { name: '没有视频？看一遍演示' }).click();
  await page.getByText('88 键 A0–C8').first().waitFor({ timeout: 90000 });
  await page.waitForTimeout(3000);
  await page.getByRole('button', { name: '停止并出谱' }).first().click();
  await page.locator('.page svg').first().waitFor({ timeout: 120000 });
  await settled(page);
  await tab(page, '简化');
  await page.waitForTimeout(300);
  return page;
}

const tab = (page: Page, name: string) => page.getByRole('tab', { name }).click();

const view = (page: Page, name: string) => page.getByRole('radiogroup', { name: '谱面' }).getByRole('radio', { name }).click();

async function level(page: Page, name: string): Promise<number> {
  const t0 = Date.now();
  await page.locator('.arrange').getByRole('radio', { name }).click();
  await page.waitForTimeout(50);
  await settled(page);
  return Date.now() - t0;
}

async function headAt(page: Page, n: number): Promise<{ x: number; y: number; id: string }> {
  const r = await page.evaluate((i) => {
    const g = document.querySelectorAll('.page g.note')[i];
    g.scrollIntoView({ block: 'center', inline: 'nearest' });
    const h = (g.querySelector(':scope > g.notehead') ?? g).getBoundingClientRect();
    return { x: h.left + h.width / 2, y: h.top + h.height / 2, id: g.id };
  }, n);
  return r;
}

const counter = (page: Page) => page.locator('.edit-count').textContent();

const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, locale: 'zh-CN' });

  for (const theme of ['light', 'dark'] as const) {
    const page = await ctx.newPage();
    watch(page, `start-${theme}`);
    await page.emulateMedia({ colorScheme: theme });
    await page.goto(base);
    await page.locator('.start').waitFor();
    facts[`start-${theme}-sources`] = await page.locator('.sources .source').count();
    await page.close();
  }

  for (const theme of ['light', 'dark'] as const) {
    const page = await demoResults(ctx, theme);
    await shot(page, `engine-plain-${theme}`);
    await page.locator('.arrange').screenshot({ path: `${out}panel-plain-${theme}.png` });
    facts[`difficulty-${theme}`] = await page.locator('.difficulty-line strong').first().textContent();
    facts[`heat-cells-${theme}`] = await page.locator('.heat').first().locator('button').count();

    facts[`level-初级-ms-${theme}`] = await level(page, '初级');
    facts[`result-${theme}`] = await page.locator('.arrange-result p').textContent();
    facts[`advice-${theme}`] = (await page.locator('.key-advice p').count()) ? await page.locator('.key-advice p').textContent() : null;
    facts[`flags-${theme}`] = await page.locator('.flags li').allTextContents();
    facts[`flag-markers-${theme}`] = await page.locator('.heat button.flag').count();
    await view(page, '对比');
    await settled(page);
    await page.waitForTimeout(300);
    const grey = await page.locator('.page g.note.omit').count();
    facts[`grey-notes-${theme}`] = grey;
    facts[`blue-notes-${theme}`] = await page.locator('.page g.note.changed').count();
    facts[`baked-colours-${theme}`] = await page.locator('.page g.note[color]').count();
    await shot(page, `engine-easy-diff-${theme}`);
    await page.locator('.side-panel').screenshot({ path: `${out}panel-easy-${theme}.png` });
    await page.locator('.reason-list button').first().click();
    await page.waitForTimeout(200);
    facts[`reason-notes-${theme}`] = await page.locator('.page g.note.lit').count();
    await shot(page, `engine-easy-reason-${theme}`);
    await page.locator('.side-panel').screenshot({ path: `${out}panel-easy-reasons-${theme}.png` });
    await page.locator('.reason-list button').first().click();
    await view(page, '原谱');
    await settled(page);
    await page.waitForTimeout(200);
    facts[`original-view-grey-${theme}`] = await page.locator('.page g.note.omit').count();
    facts[`original-view-editable-${theme}`] = await page.locator('.pages.editable').count();
    await shot(page, `engine-easy-original-${theme}`);
    await view(page, '对比');
    await settled(page);
    if (theme === 'light') {
      // a level change must keep the same svg
      await page.evaluate(() => document.querySelector('.page svg')?.setAttribute('data-probe', '1'));
      const t0 = Date.now();
      await page.locator('.arrange').getByRole('radio', { name: '入门' }).click();
      await page.waitForTimeout(50);
      await settled(page);
      facts.diffLevelMs = Date.now() - t0;
      facts.diffLevelSameSvg = (await page.locator('.page svg[data-probe]').count()) === 1;
      facts.greyAfter入门 = await page.locator('.page g.note.omit').count();
      const black = await page.evaluate(() => {
        const g = [...document.querySelectorAll('.page g.note')].find((n) => !n.classList.contains('omit') && !n.classList.contains('changed'));
        if (!g) return null;
        g.scrollIntoView({ block: 'center' });
        const h = (g.querySelector(':scope > g.notehead') ?? g).getBoundingClientRect();
        return { x: h.left + h.width / 2, y: h.top + h.height / 2, id: g.id };
      });
      if (black) {
        await page.mouse.click(black.x, black.y);
        facts.diffClickGreyAtOnce = await page.locator(`.page g.note[id="${black.id}"].omit`).count();
        await settled(page);
        facts.diffClickGreyAfterReply = await page.locator(`.page g.note[id="${black.id}"].omit`).count();
        facts.diffClickSameSvg = (await page.locator('.page svg[data-probe]').count()) === 1;
      }
      if (await page.locator('.key-advice .btn').count()) {
        await page.locator('.key-advice .btn').click();
        await page.waitForTimeout(50);
        await settled(page);
        await tab(page, '信息');
        facts.keyAfterAdvice = await page.locator('.info dd').nth(2).textContent();
        facts.metaAfterAdvice = await page.locator('.results-meta').textContent();
        await tab(page, '简化');
        facts.adviceGone = (await page.locator('.key-advice').count()) === 0;
        facts.greyAfterTranspose = await page.locator('.page g.note.omit').count();
        await shot(page, 'engine-transposed-diff-light');
      }
    }
    await page.close();
  }

  {
    const page = await demoResults(ctx, 'light');
    await page.evaluate(() => scrollTo(0, 400));
    await page.waitForTimeout(200);
    const before = await page.locator('.page g.note').count();
    const target = await headAt(page, 40);
    facts.scrollBeforeEdit = await page.evaluate(() => scrollY);
    await page.mouse.move(target.x, target.y);
    await page.waitForTimeout(150);
    facts.hoverClass = await page.locator('.page g.note.hot-omit').count();
    const t0 = Date.now();
    await page.mouse.click(target.x, target.y);
    facts.clickFeedback = await page.locator('.page g.note.will-omit').count();
    await page.waitForFunction((n) => document.querySelectorAll('.page g.note').length < n && !document.querySelector('.pages.busy'), before, { timeout: 120000 });
    facts.clickToPagesMs = Date.now() - t0;
    facts.scrollAfterEdit = await page.evaluate(() => scrollY);
    facts.counterAfterClick = await counter(page);
    facts.clickedGone = (await page.locator(`.page g.note[id="${target.id}"]`).count()) === 0;
    const near = await headAt(page, 60);
    await page.mouse.click(near.x + 9, near.y);
    await settled(page);
    facts.counterAfterNearClick = await counter(page);
    await page.keyboard.press('Control+z');
    await settled(page);
    facts.counterAfterUndo = await counter(page);
    await page.keyboard.press('Control+Shift+z');
    await settled(page);
    facts.counterAfterRedo = await counter(page);
    // undone before its pages arrive
    const quick = await headAt(page, 100);
    await page.mouse.click(quick.x, quick.y);
    await page.keyboard.press('Control+z');
    await settled(page);
    await page.waitForTimeout(400);
    facts.fadedAfterQuickUndo = await page.locator('.page g.note.will-omit').count();
    facts.counterAfterQuickUndo = await counter(page);
    await view(page, '对比');
    await settled(page);
    const grey = await page.evaluate(() => {
      const g = document.querySelector('.page g.note.omit');
      if (!g) return null;
      g.scrollIntoView({ block: 'center' });
      const h = (g.querySelector(':scope > g.notehead') ?? g).getBoundingClientRect();
      return { x: h.left + h.width / 2, y: h.top + h.height / 2 };
    });
    if (grey) {
      await page.mouse.click(grey.x, grey.y);
      await settled(page);
      facts.counterAfterRestore = await counter(page);
    }
    await view(page, '简化后');
    await settled(page);
    const tipAt = await headAt(page, 70);
    await page.mouse.move(tipAt.x, tipAt.y);
    await page.waitForTimeout(150);
    facts.noteTipAt150ms = await page.locator('.pages .tip').count();
    facts.noteHotAt150ms = await page.locator('.page g.note.hot-omit').count();
    await page.waitForTimeout(450);
    facts.noteTip = (await page.locator('.pages .tip').count()) ? await page.locator('.pages .tip').textContent() : null;
    await shot(page, 'note-hover-light');
    const pick = await headAt(page, 80);
    await page.keyboard.down('Shift');
    await page.mouse.click(pick.x, pick.y);
    await page.keyboard.up('Shift');
    await page.locator('.note-menu').waitFor({ timeout: 5000 });
    await page.waitForTimeout(150);
    await shot(page, 'note-menu-light');
    facts.menuLabel = await page.locator('.note-menu-label').textContent();
    await page.locator('.note-menu').getByRole('menuitem', { name: '升八度' }).click();
    await settled(page);
    facts.counterAfterOctave = await counter(page);
    facts.menuStillOpen = await page.locator('.note-menu').isVisible();
    await page.keyboard.press('Escape');
    facts.menuAfterEscape = await page.locator('.note-menu').count();
    await page.getByRole('button', { name: '下载' }).click();
    await page.waitForTimeout(200);
    await shot(page, 'downloads-edited-light');
    facts.downloadVariants = await page.locator('.dl-menu [role=radio]').allTextContents();
    facts.downloadFoot = await page.locator('.dl-menu .menu-foot p').first().textContent();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: '放大' }).click();
    await page.getByRole('button', { name: '放大' }).click();
    await page.waitForTimeout(300);
    facts.zoom = await page.locator('.zoom-value').textContent();
    await page.evaluate(() => document.querySelectorAll('.page g.note')[120]?.scrollIntoView({ block: 'center', inline: 'center' }));
    await page.waitForTimeout(200);
    const zoomed = await headAt(page, 120);
    const beforeZoomClick = await counter(page);
    await page.mouse.click(zoomed.x + 9, zoomed.y);
    await settled(page);
    facts.zoomedClickCounted = (await counter(page)) !== beforeZoomClick;
    await page.close();
  }

  {
    const page = await ctx.newPage();
    watch(page, 'race');
    await page.goto(`${base}?demo=engine`);
    await page.locator('.start').waitFor();
    await page.route('**/*.js', async (route) => {
      await new Promise((r) => setTimeout(r, 1500));
      await route.continue();
    });
    await page.locator('input[type=file][accept*=".mid"]').setInputFiles(fixture('demo.musicxml'));
    await page.getByRole('button', { name: '没有视频？看一遍演示' }).click();
    await page.waitForTimeout(4000);
    facts.raceSource = (await page.locator('.analysis-source .label').count()) ? await page.locator('.analysis-source .label').first().textContent() : null;
    facts.raceStayedOnDemo = (await page.getByText('来自文件').count()) === 0;
    await page.unroute('**/*.js');
    await page.close();
  }

  {
    const page = await ctx.newPage();
    watch(page, 'canned');
    await page.goto(`${base}?demo`);
    await page.getByRole('button', { name: '没有视频？看一遍演示' }).click();
    await page.getByText('88 键 A0–C8').first().waitFor({ timeout: 90000 });
    await page.waitForTimeout(2000);
    await page.getByRole('button', { name: '停止并出谱' }).first().click();
    await page.locator('.page svg').first().waitFor({ timeout: 120000 });
    await tab(page, '简化');
    facts.cannedPanel = await page.locator('.arrange .hint').first().textContent();
    facts.cannedEditable = await page.locator('.pages.editable').count();
    await page.close();
  }

  for (const [file, theme] of [
    ['demo.mid', 'light'],
    ['demo.musicxml', 'light'],
    ['demo.musicxml', 'dark'],
  ] as const) {
    const label = `import-${file.split('.')[1]}-${theme}`;
    const page = await ctx.newPage();
    watch(page, label);
    await page.emulateMedia({ colorScheme: theme });
    await page.goto(base);
    await page.locator('.start').waitFor();
    const t0 = Date.now();
    await page.locator('input[type=file][accept*=".mid"]').setInputFiles(fixture(file));
    const opened = await Promise.race([
      page.locator('.page svg').first().waitFor({ timeout: 120000 }).then(() => 'score'),
      page.locator('.start .notice').waitFor({ timeout: 120000 }).then(() => 'notice'),
    ]);
    facts[label] = opened;
    if (opened === 'score') {
      await settled(page);
      facts[`${label}-ms-to-pages`] = Date.now() - t0;
      await page.waitForTimeout(300);
      facts[`${label}-title`] = await page.getByRole('textbox', { name: '乐谱标题' }).inputValue();
      facts[`${label}-meta`] = await page.locator('.results-meta').textContent();
      facts[`${label}-tab`] = await page.locator('[role=tab][aria-selected=true]').textContent();
      await shot(page, label);
      await tab(page, '信息');
      facts[`${label}-summary`] = await page.locator('.info .hint').first().textContent();
      await page.locator('.side-panel').screenshot({ path: `${out}${label}-side.png` });
      await tab(page, '修正');
      facts[`${label}-fixes`] = await page.locator('.fixes .fix-label').allTextContents();
      await page.getByRole('button', { name: '下载' }).click();
      facts[`${label}-downloads`] = await page.locator('.dl-title').allTextContents();
      await page.keyboard.press('Escape');
      await tab(page, '简化');
      await level(page, '入门');
      await page.waitForTimeout(300);
      await shot(page, `${label}-easy`);
    } else {
      facts[`${label}-notice`] = await page.locator('.start .notice').textContent();
      await shot(page, `${label}-failed`);
    }
    await page.close();
  }

  {
    const page = await ctx.newPage();
    watch(page, 'import-bad');
    await page.goto(base);
    await page.locator('.start').waitFor();
    await page.locator('input[type=file][accept*=".mid"]').setInputFiles({ name: 'notes.xml', mimeType: 'text/xml', buffer: Buffer.from('<html><body>hi</body></html>') });
    await page.locator('.start .notice').waitFor({ timeout: 30000 });
    facts.badFileNotice = await page.locator('.start .notice span').textContent();
    await page.close();
  }

  {
    const page = await ctx.newPage();
    watch(page, 'narrow');
    await page.emulateMedia({ colorScheme: 'dark' });
    const rows = () => page.evaluate(() => new Set([...document.querySelectorAll('.sources .source')].map((e) => Math.round(e.getBoundingClientRect().top))).size);
    const wrapped = () =>
      page.evaluate(() => [...document.querySelectorAll('.sources .source')].some((e) => (e.querySelector('.btn')?.getBoundingClientRect().top ?? 0) > (e.querySelector('h2')?.getBoundingClientRect().bottom ?? 0) + 24));
    await page.setViewportSize({ width: 860, height: 900 });
    await page.goto(base);
    await page.locator('.start').waitFor();
    facts.sourceRowsAt860 = await rows();
    await page.setViewportSize({ width: 920, height: 900 });
    await page.waitForTimeout(200);
    facts.sourceRowsAt920 = await rows();
    facts.horizontalScrollAt920 = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
    await shot(page, 'start-narrow-dark');
    await page.setViewportSize({ width: 360, height: 780 });
    await page.waitForTimeout(200);
    facts.buttonsWrapAt360 = await wrapped();
    facts.horizontalScrollAt360 = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
    await page.close();
  }
  await ctx.close();
} finally {
  await browser.close();
}
console.log(JSON.stringify(facts, null, 2));
console.log(problems.length ? `problems:\n${problems.join('\n')}` : 'no console errors');
