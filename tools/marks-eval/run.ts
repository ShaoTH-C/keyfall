import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { TPQ } from '../../src/core/contracts.ts';
import type { ArticulationMark, Arpeggio, DynamicLevel, DynamicMark, ImportedScore, NoteInput, QNote, ScoreOptions, Section, Slur, TimedNote, Wedge } from '../../src/core/contracts.ts';
import { importScore } from '../../src/core/import/index.ts';
import { prepareScore, renderDraft } from '../../src/core/notation/index.ts';
import { alignNotes, pairMidi, type MidiPair } from './align.ts';
import { loadAnalyzers, type Analyzers } from './analyzers.ts';
import { addPrf, emptyPrf, scoreDynamics, scorePerNote, scoreSections, scoreSlurs, scoreWedges, type BarLevel, type Prf, type SlurNotes, type Span, type TextMark, type WedgeScore } from './score.ts';
import { timelineOf } from './timeline.ts';
import { extractTruth, TRUTH_SCHEMA, type Truth } from './truth.ts';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const scratch = path.join(repo, '_scratch', 'marks-eval');
const DEFAULT_DATA = path.join(scratch, 'asap', 'asap-dataset-master');
const TRUTH_DIR = path.join(scratch, 'truth');

const log = (msg: string) => process.stderr.write(msg + '\n');
const pct = (x: number) => (Number.isFinite(x) ? (100 * x).toFixed(1) : 'n/a');
const num = (x: number, d = 1) => (Number.isFinite(x) ? x.toFixed(d) : 'n/a');
const median = (xs: number[]) => {
  const s = xs.filter(Number.isFinite).sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN;
};

interface Piece {
  id: string;
  xml: string;
  midi: string;
}

function pieces(data: string, only: string[] | null, limit: number | null): Piece[] {
  const csv = fs.readFileSync(path.join(data, 'metadata.csv'), 'utf8');
  const seen = new Set<string>();
  const out: Piece[] = [];
  for (const line of csv.split('\n').slice(1)) {
    const cols = line.split(',');
    const xml = cols[3]?.trim();
    if (!xml || seen.has(xml)) continue;
    seen.add(xml);
    const id = path.posix.dirname(xml);
    if (only && !only.some((o) => id.toLowerCase().includes(o.toLowerCase()))) continue;
    out.push({ id, xml: path.join(data, xml), midi: path.join(data, cols[4]?.trim() || path.posix.join(id, 'midi_score.mid')) });
  }
  return limit ? out.slice(0, limit) : out;
}

function truthOf(p: Piece, refresh: boolean): Truth {
  const file = path.join(TRUTH_DIR, `${p.id}.json`);
  if (!refresh && fs.existsSync(file)) {
    const t = JSON.parse(fs.readFileSync(file, 'utf8')) as Truth;
    if (t.schema === TRUTH_SCHEMA) return t;
  }
  const t = extractTruth(fs.readFileSync(p.xml, 'utf8'), p.id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(t));
  return t;
}

interface ListRow {
  piece: string;
  software: string;
  bars: number;
  pages: number;
  notes: number;
  slurs: number;
  levels: number;
  accents: number;
  hairpins: number;
  texts: number;
  staccato: number;
  accent: number;
  tenuto: number;
  arpeggios: number;
  doubleBars: number;
  rehearsal: number;
  repeats: boolean;
  grace: number;
}

function listRow(t: Truth): ListRow {
  const kind = (k: string) => t.articulations.filter((a) => a.kind === k).length;
  return {
    piece: t.piece,
    software: t.software,
    bars: t.measures.length,
    pages: t.pages,
    notes: t.notes.length,
    slurs: t.slurs.length,
    levels: t.dynamics.filter((d) => d.level).length,
    accents: t.dynamics.filter((d) => !d.level).length,
    hairpins: t.wedges.length,
    texts: t.texts.length,
    staccato: kind('staccato'),
    accent: kind('accent'),
    tenuto: kind('tenuto'),
    arpeggios: t.arpeggios.length,
    doubleBars: t.doubleBars.length,
    rehearsal: t.rehearsal.length,
    repeats: t.measures.some((m) => m.marks.backward > 0 || m.marks.dacapo || m.marks.dalsegno !== undefined),
    grace: t.counts.grace,
  };
}

function listReport(rows: ListRow[]): string {
  const lines: string[] = [];
  const sum = (f: (r: ListRow) => number) => rows.reduce((s, r) => s + f(r), 0);
  const with_ = (f: (r: ListRow) => number) => rows.filter((r) => f(r) > 0).length;
  // only scores that have the mark, a median over all of them reads 0
  const perBar = (f: (r: ListRow) => number) => median(rows.filter((r) => f(r) > 0 && r.bars > 0).map((r) => (10 * f(r)) / r.bars));
  const perPage = (f: (r: ListRow) => number) => median(rows.filter((r) => f(r) > 0 && r.pages > 0).map((r) => f(r) / r.pages));
  lines.push(`${rows.length} scores, ${sum((r) => r.bars)} written bars, ${sum((r) => r.notes)} notes, ${sum((r) => r.pages)} pages (${with_((r) => r.pages)} scores with page breaks), ${rows.filter((r) => r.repeats).length} with repeats or jumps`);
  lines.push('');
  lines.push('| Mark | total | scores with any | median per 10 bars (scores with any) | median per page (scores with any) |');
  lines.push('|---|---|---|---|---|');
  const row = (name: string, f: (r: ListRow) => number) => lines.push(`| ${name} | ${sum(f)} | ${with_(f)} | ${num(perBar(f))} | ${num(perPage(f))} |`);
  row('slurs', (r) => r.slurs);
  row('dynamics with a level (pp..ff)', (r) => r.levels);
  row('sf / fp / rfz (no level)', (r) => r.accents);
  row('hairpins', (r) => r.hairpins);
  row('cresc. / dim. as text', (r) => r.texts);
  row('staccato (incl. staccatissimo)', (r) => r.staccato);
  row('accent (incl. marcato)', (r) => r.accent);
  row('tenuto (incl. portato)', (r) => r.tenuto);
  row('arpeggio chords', (r) => r.arpeggios);
  row('double bar lines', (r) => r.doubleBars);
  row('rehearsal marks', (r) => r.rehearsal);
  row('grace notes (skipped by the importer)', (r) => r.grace);
  lines.push('');
  lines.push('| Piece | software | bars | pages | notes | slurs | slurs/bar | levels | sf | hairpins | text | stacc | acc | ten | arp | dbl | reh |');
  lines.push('|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const r of rows) {
    lines.push(`| ${r.piece} | ${r.software} | ${r.bars} | ${r.pages} | ${r.notes} | ${r.slurs} | ${num(r.bars ? r.slurs / r.bars : NaN, 2)} | ${r.levels} | ${r.accents} | ${r.hairpins} | ${r.texts} | ${r.staccato} | ${r.accent} | ${r.tenuto} | ${r.arpeggios} | ${r.doubleBars} | ${r.rehearsal} |`);
  }
  return lines.join('\n');
}

type Kind = 'slurs' | 'dynamics' | 'dynamicsExact' | 'wedges' | 'articulations' | 'staccato' | 'accent' | 'tenuto' | 'arpeggios' | 'sections';
const KINDS: Kind[] = ['slurs', 'dynamics', 'dynamicsExact', 'wedges', 'articulations', 'staccato', 'accent', 'tenuto', 'arpeggios', 'sections'];
const ARTICULATIONS = ['staccato', 'accent', 'tenuto'] as const;
const KIND_NAMES: Record<Kind, string> = {
  slurs: 'slurs (>= 70 % of the notes shared, same staff)',
  dynamics: 'dynamics (same bar, level within one step)',
  dynamicsExact: 'dynamics (same bar, same level)',
  wedges: 'hairpins (same direction, overlap >= half the shorter)',
  articulations: 'articulations (per note and kind)',
  staccato: '  of which staccato',
  accent: '  of which accent',
  tenuto: '  of which tenuto',
  arpeggios: 'arpeggio signs (per note)',
  sections: 'rehearsal letters (double bars, within one bar)',
};
const zeroCounts = (): Record<Kind, number> => Object.fromEntries(KINDS.map((k) => [k, 0])) as Record<Kind, number>;

type Timing = 'midi' | 'xml';

interface Row {
  piece: string;
  software: string;
  notes: number;
  bars: number;
  timing: Timing;
  ms: number;
  align: { expected: number; matched: number; rate: number };
  midi: { total: number; matched: number; tolerance: number } | null;
  truth: Record<Kind, number>;
  scores: Partial<Record<Kind, Prf>>;
  wedgeText?: { onText: number; truth: number; found: number };
  accentsOnSf?: { onSf: number; predicted: number };
  errors: string[];
  warnings: string[];
}

interface Predicted {
  slurs?: Slur[];
  articulations?: ArticulationMark[];
  arpeggios?: Arpeggio[];
  sections?: Section[];
  dynamics?: DynamicMark[];
  wedges?: Wedge[];
}

function runAnalyzers(an: Analyzers, qnotes: QNote[], timed: TimedNote[], inputs: NoteInput[], grid: { beatTicks: number; barTicks: number; pickupTicks: number; beats: number[]; measures: number }, errors: string[]): Predicted {
  const out: Predicted = {};
  const attempt = (name: string, f: () => void) => {
    try {
      f();
    } catch (e) {
      errors.push(`${name}: ${(e as Error).message}`);
    }
  };
  if (an.phrasing) {
    const fn = an.phrasing;
    attempt('phrasing', () => {
      const r = fn(qnotes, timed, grid);
      out.slurs = r.slurs;
      out.articulations = r.articulations;
      out.arpeggios = r.arpeggios;
    });
  }
  if (an.sections) {
    const fn = an.sections;
    attempt('sections', () => {
      out.sections = fn(qnotes, grid).sections;
    });
  }
  if (an.dynamics) {
    const dy = an.dynamics;
    attempt('dynamics', () => {
      const r = dy.analyze(timed, dy.loudness(inputs), grid);
      out.dynamics = r.marks;
      out.wedges = r.wedges;
    });
  }
  return out;
}

function scorePiece(p: Piece, truth: Truth, an: Analyzers, timing: Timing): Row {
  const t0 = performance.now();
  const row: Row = { piece: p.id, software: truth.software, notes: truth.notes.length, bars: truth.measures.length, timing, ms: 0, align: { expected: 0, matched: 0, rate: NaN }, midi: null, truth: zeroCounts(), scores: {}, errors: [], warnings: [...truth.warnings] };
  let imp: ImportedScore;
  try {
    imp = importScore(new Uint8Array(fs.readFileSync(p.xml)), 'xml_score.musicxml');
  } catch (e) {
    row.errors.push(`import: ${(e as Error).message}`);
    row.ms = performance.now() - t0;
    return row;
  }
  const rhythm = imp.source.rhythm;
  if (!rhythm) {
    row.errors.push('import: no trusted grid');
    row.ms = performance.now() - t0;
    return row;
  }
  const tl = timelineOf(truth);
  if (tl.ts[0] !== rhythm.timeSignature[0] || tl.ts[1] !== rhythm.timeSignature[1] || tl.pickupTicks !== rhythm.pickupTicks) row.warnings.push(`timeline differs from the importer: ${tl.ts.join('/')} pickup ${tl.pickupTicks} vs ${rhythm.timeSignature.join('/')} pickup ${rhythm.pickupTicks}`);
  const al = alignNotes(truth, tl, rhythm.notes);
  row.align = { expected: al.expected, matched: al.matched, rate: al.expected ? al.matched / al.expected : NaN };

  let pairs: (MidiPair | null)[] = imp.source.notes.map(() => null);
  if (fs.existsSync(p.midi)) {
    try {
      const midi = importScore(new Uint8Array(fs.readFileSync(p.midi)), 'midi_score.mid');
      const v = pairMidi(imp.source.notes, midi.source.notes);
      pairs = v.pairs;
      row.midi = { total: imp.source.notes.length, matched: v.matched, tolerance: v.tolerance };
    } catch (e) {
      row.errors.push(`midi: ${(e as Error).message}`);
    }
  } else row.warnings.push('no midi_score.mid');

  const opts: ScoreOptions = { title: p.id, chordSymbols: 'off', dynamics: 'off', marks: 'off' };
  if (imp.hints.keyFifths !== undefined) opts.keyFifths = imp.hints.keyFifths;
  if (imp.hints.mode) opts.mode = imp.hints.mode;
  let qnotes: QNote[];
  let measures: number;
  try {
    const draft = prepareScore(imp.source, opts);
    const res = renderDraft(draft);
    qnotes = res.model.notes;
    measures = res.model.measures;
  } catch (e) {
    row.errors.push(`score: ${(e as Error).message}`);
    row.ms = performance.now() - t0;
    return row;
  }
  const barTicks = Math.round((rhythm.timeSignature[0] * 4 * TPQ) / rhythm.timeSignature[1]);
  const grid = { beatTicks: rhythm.beatTicks, barTicks, pickupTicks: rhythm.pickupTicks, beats: rhythm.beats, measures };
  const timed: TimedNote[] = rhythm.notes.map((n) => {
    const m = pairs[n.id];
    if (!m) return n;
    return timing === 'midi' ? { ...n, velocity: m.velocity, srcOnset: m.onset, srcOffset: Math.max(m.offset, m.onset + 1e-3) } : { ...n, velocity: m.velocity };
  });
  const inputs: NoteInput[] = timed.map((n) => ({ pitch: n.pitch, onset: n.srcOnset, offset: n.srcOffset, velocity: n.velocity, hand: n.hand }));
  const pred = runAnalyzers(an, qnotes, timed, inputs, grid, row.errors);

  const byId = new Map(qnotes.map((q) => [q.id, q]));
  const slurNotes = (from: number, to: number): SlurNotes | null => {
    const a = byId.get(from);
    const b = byId.get(to);
    if (!a || !b) return null;
    const lo = Math.min(a.start, b.start);
    const hi = Math.max(a.start, b.start);
    const notes = new Set<number>();
    for (const q of qnotes) if (q.staff === a.staff && q.start >= lo && q.start <= hi) notes.add(q.id);
    return { staff: a.staff, notes };
  };
  const bar = tl.bar;

  const tSlurs: SlurNotes[] = [];
  for (const s of truth.slurs) {
    const from = al.ids[s.from] ?? [];
    const to = al.ids[s.to] ?? [];
    for (let k = 0; k < Math.min(from.length, to.length); k++) {
      if (from[k] < 0 || to[k] < 0) continue;
      const set = slurNotes(from[k], to[k]);
      if (set) tSlurs.push(set);
    }
  }
  const tDyn: BarLevel[] = truth.dynamics.flatMap((d) => (d.level ? tl.ticks(d.m, d.pos).map((tick) => ({ bar: bar(tick), level: d.level as DynamicLevel })) : []));
  const tWedges: Span[] = truth.wedges.flatMap((w) => {
    const from = tl.ticks(w.from.m, w.from.pos);
    const to = tl.ticks(w.to.m, w.to.pos);
    return from.slice(0, to.length).map((start, k) => ({ start, end: Math.max(start, to[k]), kind: w.kind }));
  });
  const tTexts: TextMark[] = truth.texts.flatMap((x) => tl.ticks(x.m, x.pos).map((tick) => ({ tick, kind: x.kind })));
  const tArt = truth.articulations.flatMap((a) => (al.ids[a.note] ?? []).filter((id) => id >= 0).map((id) => `${id}:${a.kind}`));
  const tArp = truth.arpeggios.flatMap((chord) => chord.flatMap((i) => (al.ids[i] ?? []).filter((id) => id >= 0).map(String)));
  const tSec = [...new Set([...truth.rehearsal.map((r) => r.m), ...truth.doubleBars])].flatMap((m) => tl.ticks(m, 0).map(bar));
  const ofKind = (list: string[], kind: string) => list.filter((x) => x.endsWith(`:${kind}`));
  row.truth = { slurs: tSlurs.length, dynamics: tDyn.length, dynamicsExact: tDyn.length, wedges: tWedges.length, articulations: new Set(tArt).size, staccato: new Set(ofKind(tArt, 'staccato')).size, accent: new Set(ofKind(tArt, 'accent')).size, tenuto: new Set(ofKind(tArt, 'tenuto')).size, arpeggios: new Set(tArp).size, sections: tSec.length };

  if (pred.slurs) {
    const pSlurs = pred.slurs.map((s) => slurNotes(s.from, s.to)).filter((s): s is SlurNotes => !!s);
    row.scores.slurs = scoreSlurs(pSlurs, tSlurs);
  }
  if (pred.articulations) {
    const pArt = pred.articulations.map((a) => `${a.id}:${a.kind}`);
    row.scores.articulations = scorePerNote(pArt, tArt);
    for (const kind of ARTICULATIONS) row.scores[kind] = scorePerNote(ofKind(pArt, kind), ofKind(tArt, kind));
    const sfBars = new Set(truth.dynamics.filter((d) => !d.level).flatMap((d) => tl.ticks(d.m, d.pos).map(bar)));
    const accents = pred.articulations.filter((a) => a.kind === 'accent');
    row.accentsOnSf = { onSf: accents.filter((a) => byId.has(a.id) && sfBars.has(bar(byId.get(a.id)!.start))).length, predicted: accents.length };
  }
  if (pred.arpeggios) row.scores.arpeggios = scorePerNote(pred.arpeggios.flatMap((a) => a.ids.map(String)), tArp);
  if (pred.sections) row.scores.sections = scoreSections(pred.sections.map((s) => bar(s.tick)), tSec);
  if (pred.dynamics) {
    const pDyn = pred.dynamics.map((d) => ({ bar: bar(d.tick), level: d.level }));
    row.scores.dynamics = scoreDynamics(pDyn, tDyn, 1);
    row.scores.dynamicsExact = scoreDynamics(pDyn, tDyn, 0);
  }
  if (pred.wedges) {
    const w: WedgeScore = scoreWedges(pred.wedges, tWedges, tTexts, barTicks);
    row.scores.wedges = w.hairpins;
    row.wedgeText = { onText: w.onText, truth: w.texts.truth, found: w.texts.found };
  }
  row.ms = performance.now() - t0;
  return row;
}

const RANKED: Kind[] = ['slurs', 'dynamics', 'wedges', 'articulations', 'arpeggios', 'sections'];

const meanF1 = (r: Row) => {
  const xs = RANKED.filter((k) => r.scores[k] && r.truth[k] > 0).map((k) => r.scores[k]!.f1).filter(Number.isFinite);
  return xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : NaN;
};

function scoreReport(rows: Row[], an: Analyzers, truthOnly: boolean, timing: Timing): string {
  const lines: string[] = [];
  const ok = rows.filter((r) => !r.errors.some((e) => e.startsWith('import') || e.startsWith('score')));
  lines.push(`${rows.length} scores, ${ok.length} through the pipeline, ${rows.length - ok.length} failed; analyzers on the ${timing === 'midi' ? 'score MIDI timing and velocities' : 'written timing, score MIDI velocities'}`);
  const rates = ok.map((r) => r.align.rate);
  lines.push(`note alignment (truth -> keyfall ids): median ${pct(median(rates))} %, ${rates.filter((x) => x < 0.99).length} scores under 99 %, ${rates.filter((x) => x < 0.9).length} under 90 %`);
  const midi = ok.filter((r) => r.midi);
  lines.push(`score MIDI velocities paired: median ${pct(median(midi.map((r) => (r.midi!.total ? r.midi!.matched / r.midi!.total : NaN))))} % of the notes (${midi.filter((r) => r.midi!.tolerance > 0.05).length} scores needed the loose tolerance)`);
  if (an.missing.length) lines.push(`analyzers missing: ${an.missing.join('; ')}`);
  lines.push('');
  lines.push('| Mark | truth | predicted | hits | precision | recall | F1 |');
  lines.push('|---|---|---|---|---|---|---|');
  for (const k of KINDS) {
    const truth = ok.reduce((s, r) => s + r.truth[k], 0);
    const scored = ok.filter((r) => r.scores[k]);
    if (!scored.length) {
      lines.push(`| ${KIND_NAMES[k]} | ${truth} | n/a | n/a | n/a | n/a | n/a |`);
      continue;
    }
    const tot = scored.reduce((s, r) => addPrf(s, r.scores[k]!), emptyPrf());
    lines.push(`| ${KIND_NAMES[k]} | ${tot.truth} | ${tot.predicted} | ${tot.hits} | ${pct(tot.precision)} | ${pct(tot.recall)} | ${pct(tot.f1)} |`);
  }
  const wt = ok.filter((r) => r.wedgeText);
  if (wt.length) {
    const onText = wt.reduce((s, r) => s + r.wedgeText!.onText, 0);
    const found = wt.reduce((s, r) => s + r.wedgeText!.found, 0);
    const truth = wt.reduce((s, r) => s + r.wedgeText!.truth, 0);
    lines.push('');
    lines.push(`hairpins predicted where the score writes cresc. / dim. as text: ${onText} (left out of the precision above); text marks with a predicted hairpin within a bar: ${found} of ${truth}`);
  }
  const sf = ok.filter((r) => r.accentsOnSf);
  if (sf.length) lines.push(`predicted accents in a bar with an sf / fz / fp sign: ${sf.reduce((s, r) => s + r.accentsOnSf!.onSf, 0)} of ${sf.reduce((s, r) => s + r.accentsOnSf!.predicted, 0)}`);
  if (!truthOnly) {
    const worst = [...ok].filter((r) => Number.isFinite(meanF1(r))).sort((a, b) => meanF1(a) - meanF1(b)).slice(0, 20);
    if (worst.length) {
      lines.push('');
      lines.push(`20 worst scores by mean F1 over the mark types present:`);
      lines.push('');
      lines.push('| Piece | notes | align % | slurs | dyn | hairpins | artic | arp | sections | errors |');
      lines.push('|---|---|---|---|---|---|---|---|---|---|');
      const cell = (r: Row, k: Kind) => (r.scores[k] ? `${pct(r.scores[k]!.f1)} (${r.truth[k]})` : `n/a (${r.truth[k]})`);
      for (const r of worst) lines.push(`| ${r.piece} | ${r.notes} | ${pct(r.align.rate)} | ${cell(r, 'slurs')} | ${cell(r, 'dynamics')} | ${cell(r, 'wedges')} | ${cell(r, 'articulations')} | ${cell(r, 'arpeggios')} | ${cell(r, 'sections')} | ${r.errors.join('; ')} |`);
    }
  }
  const bad = rows.filter((r) => r.errors.length || r.align.rate < 0.99 || r.warnings.some((w) => w.startsWith('timeline')));
  if (bad.length) {
    lines.push('');
    lines.push('| Piece | align % | errors and warnings |');
    lines.push('|---|---|---|');
    for (const r of bad) lines.push(`| ${r.piece} | ${pct(r.align.rate)} | ${[...r.errors, ...r.warnings].join('; ')} |`);
  }
  return lines.join('\n');
}

async function main() {
  const { values } = parseArgs({
    options: {
      list: { type: 'boolean', default: false },
      only: { type: 'string' },
      limit: { type: 'string' },
      out: { type: 'string' },
      data: { type: 'string' },
      timing: { type: 'string', default: 'midi' },
      truth: { type: 'boolean', default: false },
      'no-throttle': { type: 'boolean', default: false },
    },
  });
  if (values.timing !== 'midi' && values.timing !== 'xml') throw new Error(`--timing must be midi or xml, not ${values.timing}`);
  const timing: Timing = values.timing;
  if (!values['no-throttle']) {
    try {
      os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL);
    } catch {
      log('priority unchanged');
    }
  }
  const data = values.data ?? DEFAULT_DATA;
  if (!fs.existsSync(path.join(data, 'metadata.csv'))) throw new Error(`no metadata.csv under ${data}`);
  const only = values.only ? values.only.split(',').map((s) => s.trim()).filter(Boolean) : null;
  const list = pieces(data, only, values.limit ? Number(values.limit) : null);
  if (!list.length) {
    log('no scores selected');
    process.exitCode = 2;
    return;
  }
  const out = values.out ?? path.join(scratch, 'out');
  fs.mkdirSync(out, { recursive: true });

  if (values.list) {
    const rows: ListRow[] = [];
    for (const p of list) {
      try {
        rows.push(listRow(truthOf(p, values.truth)));
      } catch (e) {
        log(`${p.id}: ${(e as Error).message}`);
      }
    }
    const md = listReport(rows);
    fs.writeFileSync(path.join(out, 'list.md'), md + '\n');
    fs.writeFileSync(path.join(out, 'list.json'), JSON.stringify({ ranAt: new Date().toISOString(), data, rows }, null, 1));
    process.stdout.write(md + '\n');
    log(`written: ${path.join(out, 'list.md')}`);
    return;
  }

  const an = await loadAnalyzers();
  for (const m of an.missing) log(`missing: ${m}`);
  const rows: Row[] = [];
  for (const p of list) {
    let truth: Truth;
    try {
      truth = truthOf(p, values.truth);
    } catch (e) {
      rows.push({ piece: p.id, software: '', notes: 0, bars: 0, timing, ms: 0, align: { expected: 0, matched: 0, rate: NaN }, midi: null, truth: zeroCounts(), scores: {}, errors: [`truth: ${(e as Error).message}`], warnings: [] });
      log(`${p.id}: truth failed: ${(e as Error).message}`);
      continue;
    }
    const r = scorePiece(p, truth, an, timing);
    rows.push(r);
    log(`${p.id}: ${r.notes} notes, align ${pct(r.align.rate)} %, ${Math.round(r.ms)} ms${r.errors.length ? `, errors: ${r.errors.join('; ')}` : ''}`);
  }
  const md = scoreReport(rows, an, !an.phrasing && !an.sections && !an.dynamics, timing);
  fs.writeFileSync(path.join(out, 'marks-eval.md'), md + '\n');
  fs.writeFileSync(path.join(out, 'marks-eval.json'), JSON.stringify({ ranAt: new Date().toISOString(), data, timing, missing: an.missing, rows }, null, 1));
  process.stdout.write(md + '\n');
  log(`written: ${path.join(out, 'marks-eval.md')}`);
}

if (import.meta.main) await main();
