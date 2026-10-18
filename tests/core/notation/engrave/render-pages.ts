import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { chromium } from 'playwright';
import type { ScoreModel } from '../../../../src/core/contracts.ts';
import { toMusicXml } from '../../../../src/core/notation/engrave/index.ts';
import { CHECK_OPTIONS, verovio } from './harness.ts';
import { EDGE, EDGE_SPARSE, corpusPieces, pieceModel } from './models.ts';
import { randomModel } from './random.ts';

const [outDir, ...names] = process.argv.slice(2);
if (!outDir) throw new Error('usage: render-pages.ts <outDir> [name...]');
mkdirSync(outDir, { recursive: true });

const all: [string, () => ScoreModel][] = [
  ...Object.entries(EDGE),
  ...Object.entries(EDGE_SPARSE),
  ...corpusPieces().map((p): [string, () => ScoreModel] => [`piece-${p}`, () => pieceModel(p)]),
];
const randoms = Array.from({ length: 40 }, (_, i): [string, () => ScoreModel] => [`random-${i + 1}`, () => randomModel(i + 1)]);
const sources: [string, () => string][] =
  !names.length || names.includes('all')
    ? all.map(([k, make]) => [k, () => toMusicXml(make())])
    : [
        ...[...all, ...randoms].filter(([k]) => names.includes(k)).map(([k, make]): [string, () => string] => [k, () => toMusicXml(make())]),
        ...names.filter((x) => x.endsWith('.musicxml')).map((f): [string, () => string] => [basename(f, '.musicxml'), () => readFileSync(f, 'utf8')]),
      ];

const tk = await verovio();
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 840, height: 1188 }, deviceScaleFactor: 2 });
  for (const [name, source] of sources) {
    const xml = source();
    writeFileSync(join(outDir, `${name}.musicxml`), xml);
    tk.setOptions(CHECK_OPTIONS);
    if (!tk.loadData(xml)) throw new Error(`${name}: verovio refused the file`);
    const log = tk.getLog().trim();
    const pages = tk.getPageCount();
    for (let p = 1; p <= pages; p++) {
      const svg = tk.renderToSVG(p);
      await page.setContent(`<!doctype html><html><body style="margin:0;background:#fff">${svg}</body></html>`);
      await page.screenshot({ path: join(outDir, `${name}-p${p}.png`), fullPage: true });
    }
    console.log(`${name}: ${pages} page(s)${log ? ` LOG: ${log}` : ''}`);
  }
} finally {
  await browser.close();
}
