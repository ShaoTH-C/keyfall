import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import type { DetectedNote, NoteInput, RhythmResult, ScoreModel, ScoreOptions, ScoreResult, VisionResult } from '../../src/core/contracts.ts';
import type { EngravedScore } from '../../src/core/notation/engrave/index.ts';
import { engrave as ownEngrave } from '../../src/core/notation/engrave/index.ts';
import { buildScore as ownBuild } from '../../src/core/notation/index.ts';
import { analyzeRhythm as ownRhythm } from '../../src/core/notation/rhythm/index.ts';
import { LAYOUT } from '../../src/web/render/verovio.ts';
import { alignNotes, applyAlignment } from './align.ts';
import { cacheDir, log, throttleSelf } from './cli.ts';
import { PAIRS } from './real.ts';
import { checkXmlSafe } from './score-run.ts';
import { barAgreement, junctionReferee, readability, writtenAgreement, type JunctionReferee, type Readability } from './score-quality-metrics.ts';
import { loadSchemas } from './xsd.ts';

const TARGET_TITLE = '青夏轨迹 ED - Blue, Summertime Blue.';

const { values } = parseArgs({
  options: {
    out: { type: 'string' },
    render: { type: 'boolean', default: false },
    title: { type: 'string', default: TARGET_TITLE },
    json: { type: 'string' },
    scale: { type: 'string' },
    opts: { type: 'string' },
    cache: { type: 'string' },
    impl: { type: 'string' },
    'no-throttle': { type: 'boolean', default: false },
  },
});
if (!values['no-throttle']) log(throttleSelf());

const extra = (values.opts ? JSON.parse(values.opts) : {}) as Partial<ScoreOptions>;
const sources = PAIRS.flat();
const cache = values.cache ?? cacheDir('vision', 'real');
let buildScore: (notes: NoteInput[], opts: ScoreOptions) => ScoreResult = ownBuild;
let engrave: (m: ScoreModel) => EngravedScore = ownEngrave;
let analyzeRhythm: (notes: NoteInput[], opts: ScoreOptions) => RhythmResult = ownRhythm;
if (values.impl) {
  const url = (f: string) => pathToFileURL(path.join(values.impl!, f)).href;
  buildScore = (await import(url('index.ts'))).buildScore;
  engrave = (await import(url(path.join('engrave', 'index.ts')))).engrave;
  analyzeRhythm = (await import(url(path.join('rhythm', 'index.ts')))).analyzeRhythm;
}
const notes = new Map<string, DetectedNote[]>();
const results = new Map<string, ScoreResult>();
const kept = new Map<string, Set<number>>();
const metrics: Record<string, Readability & { ms: number }> = {};
for (const name of sources) {
  const file = path.join(cache, `${name}.json`);
  const cached = JSON.parse(fs.readFileSync(file, 'utf8')) as { result: VisionResult };
  const opts = { ...extra, title: values.title! };
  const t0 = performance.now();
  const r = buildScore(cached.result.notes, opts);
  const ms = Math.round(performance.now() - t0);
  const rhythm = analyzeRhythm(cached.result.notes, opts);
  notes.set(name, cached.result.notes);
  results.set(name, r);
  kept.set(name, new Set(rhythm.notes.map((n) => n.id)));
  metrics[name] = { ...readability(r, engrave, rhythm), ms };
}

const agreement = PAIRS.map(([ref, est]) => ({
  ref,
  est,
  ...barAgreement(notes.get(ref)!, results.get(ref)!.model, notes.get(est)!, results.get(est)!.model),
  written: writtenAgreement(results.get(ref)!.model, results.get(est)!.model),
}));
const referee: Record<string, JunctionReferee> = {};
for (const [a, b] of PAIRS) {
  for (const [x, y] of [[a, b], [b, a]]) {
    const other = applyAlignment(notes.get(y)!, alignNotes(notes.get(x)!, notes.get(y)!));
    referee[x] = junctionReferee(notes.get(x)!, kept.get(x)!, other);
  }
}

const pct = (x: number) => `${(100 * x).toFixed(1)}%`;
const rows: [string, (m: Readability) => string][] = [
  ['tempo (first) / segments', (m) => `${m.tempo} / ${m.tempos}`],
  ['metre / pickup q / bars', (m) => `${m.timeSignature} / ${m.pickupQuarters} / ${m.measures}`],
  ['regime / quant err ms', (m) => `${m.regime} / ${m.quantizeErrorMs}`],
  ['notes', (m) => `${m.notes}`],
  ['onsets on 16th grid', (m) => pct(m.onsets16)],
  ['notes < 16th (model)', (m) => pct(m.notesUnder16)],
  ['written chords < 16th', (m) => pct(m.chordsUnder16)],
  ['tuplets', (m) => `${m.tuplets}`],
  ['ties', (m) => `${m.ties}`],
  ['voice-2 notes', (m) => pct(m.voice2)],
  ['two-voice bars (RH / LH staff-bars)', (m) => `${m.twoVoiceBars} (${m.twoVoiceRH} / ${m.twoVoiceLH})`],
  ['voice-2 fragments / merged / redundant', (m) => `${m.fragments} / ${m.merged} / ${m.redundant}`],
  ['notes cut to half or less', (m) => `${m.cutHalf}`],
  ['rests (32nd or shorter)', (m) => `${m.rests} (${m.rests32})`],
  ['ragged chords', (m) => `${m.raggedChords}`],
  ['elements per bar', (m) => m.elementsPerBar.toFixed(1)],
];
console.log(`| metric | ${sources.join(' | ')} |`);
console.log(`|---|${sources.map(() => '---').join('|')}|`);
for (const [label, f] of rows) console.log(`| ${label} | ${sources.map((s) => f(metrics[s])).join(' | ')} |`);
const ref = (j: JunctionReferee) => `${j.junctions}: re-strikes kept ${j.restrikeKept} joined ${j.restrikeJoined}, splits joined ${j.splitJoined} kept ${j.splitKept}, unclear ${j.unclear}`;
console.log(`| junction referee | ${sources.map((s) => ref(referee[s])).join(' | ')} |`);
for (const a of agreement) {
  console.log(
    `bar lines ${a.est} vs ${a.ref}: ${a.matched} matched notes, same bar+position ${pct(a.exact)}, same position in bar ${pct(a.inBar)}, bar shift ${a.barShift}, same tick after shift ${pct(a.sameTick)}`,
  );
  const w = a.written;
  console.log(`written staff-bars ${a.est} vs ${a.ref}: ${w.bars}, identical ${w.identical}, same onsets with other values or voices ${w.values}, other onsets or pitches ${w.content}`);
}

if (values.json) fs.writeFileSync(values.json, JSON.stringify({ metrics, agreement, referee }, null, 2));

if (values.out) {
  fs.mkdirSync(values.out, { recursive: true });
  for (const [name, r] of results) fs.writeFileSync(path.join(values.out, `${name}.musicxml`), r.musicxml);
  const checks = await checkXmlSafe([...results].map(([name, r]) => ({ name, xml: r.musicxml })), loadSchemas());
  for (const [name, c] of checks) log(`${name}: MusicXML ${c.valid ? 'valid' : 'INVALID'} (${c.mode})${c.errors.length ? `: ${c.errors.slice(0, 3).join('; ')}` : ''}`);
  if (values.render) await renderPages(values.out, results, values.scale ? Number(values.scale) : undefined);
}

async function renderPages(out: string, scores: Map<string, ScoreResult>, scale?: number): Promise<void> {
  // not literals, verovio ships no types
  const wasm: string = 'verovio/wasm';
  const esm: string = 'verovio/esm';
  const { default: createModule } = await import(wasm);
  const { VerovioToolkit, enableLogToBuffer } = await import(esm);
  const mod = await createModule();
  enableLogToBuffer(true, mod);
  const tk = new VerovioToolkit(mod);
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 840, height: 1188 }, deviceScaleFactor: 2.5 });
    for (const [name, r] of scores) {
      for (const f of fs.readdirSync(out)) if (f.startsWith(`${name}-p`) && f.endsWith('.png')) fs.rmSync(path.join(out, f));
      tk.setOptions({ ...LAYOUT, ...(scale ? { scale } : {}), svgViewBox: true });
      if (!tk.loadData(r.musicxml)) throw new Error(`${name}: verovio refused the file`);
      const vlog = String(tk.getLog()).trim();
      const pages = tk.getPageCount();
      for (let p = 1; p <= pages; p++) {
        const svg = tk.renderToSVG(p);
        await page.setContent(`<!doctype html><html><body style="margin:0;background:#fff"><div style="width:840px;height:1188px">${svg}</div></body></html>`);
        await page.screenshot({ path: path.join(out, `${name}-p${p}.png`), fullPage: true });
      }
      log(`${name}: ${pages} pages${vlog ? `, verovio log: ${vlog.slice(0, 300)}` : ''}`);
    }
  } finally {
    await browser.close();
  }
}
