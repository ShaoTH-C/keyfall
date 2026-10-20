import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { TPQ } from '../../src/core/contracts.ts';
import type { ArticulationMark, Arpeggio, DynamicMark, ImportedScore, NoteInput, QNote, ScoreOptions, ScoreSource, Section, Slur, TimedNote, Wedge } from '../../src/core/contracts.ts';
import { importScore } from '../../src/core/import/index.ts';
import { prepareScore, renderDraft } from '../../src/core/notation/index.ts';
import { alignNotes, pairMidi, type Alignment, type MidiPair } from './align.ts';
import { analyzerSources, loadAnalyzers, type Analyzers } from './analyzers.ts';
import {
  addPrf,
  emptyPrf,
  eventKey,
  scoreDynamics,
  scoreEvents,
  scorePerNote,
  scoreSections,
  scoreSlurEnds,
  scoreSlurs,
  scoreSlursContained,
  scoreWedges,
  type NoteMark,
  type PlacedLevel,
  type Prf,
  type SlurSpan,
  type Span,
  type TextMark,
} from './score.ts';
import { subsetOf } from './subset.ts';
import { summaryRow, type Level, type Summary } from './summary.ts';
import { timelineOf, type Timeline } from './timeline.ts';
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

export interface Piece {
  id: string;
  xml: string;
  midi: string;
}

export function pieces(data: string): Piece[] {
  const csv = fs.readFileSync(path.join(data, 'metadata.csv'), 'utf8');
  const seen = new Set<string>();
  const out: Piece[] = [];
  for (const line of csv.split('\n').slice(1)) {
    const cols = line.split(',');
    const xml = cols[3]?.trim();
    if (!xml || seen.has(xml)) continue;
    seen.add(xml);
    const id = path.posix.dirname(xml);
    out.push({ id, xml: path.join(data, xml), midi: path.join(data, cols[4]?.trim() || path.posix.join(id, 'midi_score.mid')) });
  }
  return out;
}

export function truthOf(p: Piece, refresh = false): Truth {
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

export type Timing = 'midi' | 'xml';
export type StaccatoSlurs = 'predicted' | 'none';
export interface RunOptions {
  timing: Timing;
  staccatoSlurs: StaccatoSlurs;
}

interface Metric {
  key: string;
  family: string;
  level: Level;
  name: string;
  note?: string;
}

const ARTICULATIONS = ['staccato', 'accent', 'tenuto'] as const;
const METRICS: Metric[] = [
  { key: 'slurs', family: 'slurs', level: 'mark', name: "slurs (same staff, each holds >= 70 % of the other's notes, one to one)" },
  { key: 'slurEnds', family: 'slurs-ends', level: 'mark', name: '  slurs, both ends within one onset of the staff, one to one' },
  { key: 'slursContained', family: 'slurs-contained', level: 'mark', name: '  slurs, first-run rule (one holds >= 70 % of the other, not one to one)' },
  { key: 'dynamics', family: 'dynamics', level: 'mark', name: 'dynamics (same bar, level within one step)' },
  { key: 'dynamicsExact', family: 'dynamics-exact', level: 'mark', name: '  same bar, same level' },
  { key: 'dynamicsNear', family: 'dynamics-near', level: 'mark', name: '  within one bar either way, level within one step' },
  { key: 'dynamicsNearExact', family: 'dynamics-near-exact', level: 'mark', name: '  within one bar either way, same level' },
  { key: 'wedges', family: 'hairpins', level: 'mark', name: 'hairpins (same direction, overlap >= half the shorter)' },
  { key: 'articulations', family: 'articulations', level: 'event', name: 'articulations (per staff onset and kind)', note: 'articulationsNote' },
  ...ARTICULATIONS.map((k): Metric => ({ key: k, family: k, level: 'event', name: `  of which ${k}`, note: `${k}Note` })),
  { key: 'arpeggios', family: 'arpeggios', level: 'event', name: 'arpeggio signs (per staff onset)', note: 'arpeggiosNote' },
  { key: 'sections', family: 'sections', level: 'mark', name: 'rehearsal letters (double bars, within one bar)' },
  { key: 'articulationsNote', family: 'articulations', level: 'note', name: 'articulations per note' },
  ...ARTICULATIONS.map((k): Metric => ({ key: `${k}Note`, family: k, level: 'note', name: `${k} per note` })),
  { key: 'arpeggiosNote', family: 'arpeggios', level: 'note', name: 'arpeggio signs per note' },
];
const SHOWN = METRICS.filter((m) => m.level !== 'note');

export interface Row {
  piece: string;
  software: string;
  notes: number;
  bars: number;
  timing: Timing;
  ms: number;
  align: { expected: number; matched: number; rate: number };
  midi: { total: number; matched: number; tolerance: number } | null;
  truth: Record<string, number>;
  scores: Record<string, Prf>;
  wedgeText?: { onText: number; truth: number; found: number };
  accentsOnSf?: { inBar: number; atTick: number; notes: number; events: number };
  errors: string[];
  warnings: string[];
}

export interface Predicted {
  slurs?: Slur[];
  articulations?: ArticulationMark[];
  arpeggios?: Arpeggio[];
  sections?: Section[];
  dynamics?: DynamicMark[];
  wedges?: Wedge[];
}

export interface TruthMarks {
  slurs: SlurSpan[];
  dynamics: PlacedLevel[];
  wedges: Span[];
  texts: TextMark[];
  articulations: NoteMark[];
  arpeggios: NoteMark[];
  sections: number[];
  sfTicks: number[];
}

type Grid = { beatTicks: number; barTicks: number; pickupTicks: number; beats: number[]; measures: number };

export function runAnalyzers(an: Analyzers, qnotes: QNote[], timed: TimedNote[], inputs: NoteInput[], grid: Grid, o: RunOptions, errors: string[]): Predicted {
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
  if (o.staccatoSlurs === 'none' && an.staccato && out.articulations) {
    const rule = an.staccato;
    const kept = out.articulations.filter((a) => a.kind !== 'staccato');
    attempt('staccato without slurs', () => {
      out.articulations = [...kept, ...rule(qnotes, timed, grid, [])];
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

interface Pos {
  staff: 1 | 2;
  start: number;
}

function lowerBound(xs: number[], x: number): number {
  let lo = 0;
  let hi = xs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function slurSpans(at: Map<number, Pos>): (from: number, to: number) => SlurSpan | null {
  const onsets: Record<1 | 2, number[]> = { 1: [], 2: [] };
  const ids: Record<1 | 2, number[][]> = { 1: [], 2: [] };
  for (const staff of [1, 2] as const) {
    const list = [...at].filter(([, p]) => p.staff === staff).sort((a, b) => a[1].start - b[1].start || a[0] - b[0]);
    for (const [id, p] of list) {
      if (onsets[staff][onsets[staff].length - 1] !== p.start) {
        onsets[staff].push(p.start);
        ids[staff].push([]);
      }
      ids[staff][ids[staff].length - 1].push(id);
    }
  }
  return (from, to) => {
    const a = at.get(from);
    const b = at.get(to);
    if (!a || !b) return null;
    const ticks = onsets[a.staff];
    const first = lowerBound(ticks, Math.min(a.start, b.start));
    const last = lowerBound(ticks, Math.max(a.start, b.start) + 1) - 1;
    if (last < first) return null;
    const notes = new Set<number>();
    for (let k = first; k <= last; k++) for (const id of ids[a.staff][k]) notes.add(id);
    return { staff: a.staff, first, last, notes };
  };
}

const unique = <T>(xs: T[], key: (x: T) => string): T[] => {
  const seen = new Set<string>();
  return xs.filter((x) => {
    const k = key(x);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
};

export function truthMarks(truth: Truth, tl: Timeline, al: Alignment, span: (from: number, to: number) => SlurSpan | null): TruthMarks {
  const ids = (i: number) => (al.ids[i] ?? []).filter((id) => id >= 0);
  const slurs: SlurSpan[] = [];
  for (const s of truth.slurs) {
    const from = al.ids[s.from] ?? [];
    const to = al.ids[s.to] ?? [];
    for (let k = 0; k < Math.min(from.length, to.length); k++) {
      if (from[k] < 0 || to[k] < 0) continue;
      const x = span(from[k], to[k]);
      if (x) slurs.push(x);
    }
  }
  const dynamics = truth.dynamics.flatMap((d) => (d.level ? tl.ticks(d.m, d.pos).map((tick): PlacedLevel => ({ tick, bar: tl.bar(tick), level: d.level! })) : []));
  const wedges = truth.wedges.flatMap((w) => {
    const from = tl.ticks(w.from.m, w.from.pos);
    const to = tl.ticks(w.to.m, w.to.pos);
    return from.slice(0, to.length).map((start, k): Span => ({ start, end: Math.max(start, to[k]), kind: w.kind }));
  });
  return {
    slurs: unique(slurs, (s) => `${s.staff}:${s.first}:${s.last}`),
    dynamics: unique(dynamics, (d) => `${d.tick}:${d.level}`),
    wedges: unique(wedges, (w) => `${w.kind}:${w.start}:${w.end}`),
    texts: truth.texts.flatMap((x) => tl.ticks(x.m, x.pos).map((tick) => ({ tick, kind: x.kind }))),
    articulations: truth.articulations.flatMap((a) => ids(a.note).map((id) => ({ id, kind: a.kind }))),
    arpeggios: truth.arpeggios.flatMap((chord) => chord.flatMap((i) => ids(i).map((id) => ({ id, kind: 'arpeggio' })))),
    sections: [...new Set([...truth.rehearsal.map((r) => r.m), ...truth.doubleBars])].flatMap((m) => tl.ticks(m, 0).map(tl.bar)),
    sfTicks: truth.dynamics.flatMap((d) => (d.level ? [] : tl.ticks(d.m, d.pos))),
  };
}

const NONE: Required<Predicted> = { slurs: [], articulations: [], arpeggios: [], sections: [], dynamics: [], wedges: [] };

export function evaluate(pred: Predicted, t: TruthMarks, at: Map<number, Pos>, span: (from: number, to: number) => SlurSpan | null, tl: Timeline): Record<string, Prf> {
  const out: Record<string, Prf> = {};
  const eventOf = (id: number) => {
    const p = at.get(id);
    return p ? eventKey(p.staff, p.start) : undefined;
  };
  const noteKeys = (marks: NoteMark[]) => marks.map((m) => `${m.id}:${m.kind}`);
  if (pred.slurs) {
    const ps = pred.slurs.map((s) => span(s.from, s.to)).filter((s): s is SlurSpan => !!s);
    out.slurs = scoreSlurs(ps, t.slurs);
    out.slurEnds = scoreSlurEnds(ps, t.slurs);
    out.slursContained = scoreSlursContained(ps, t.slurs);
  }
  if (pred.articulations) {
    const pa: NoteMark[] = pred.articulations.map((a) => ({ id: a.id, kind: a.kind }));
    out.articulations = scoreEvents(pa, t.articulations, eventOf);
    out.articulationsNote = scorePerNote(noteKeys(pa), noteKeys(t.articulations));
    for (const kind of ARTICULATIONS) {
      const p = pa.filter((m) => m.kind === kind);
      const x = t.articulations.filter((m) => m.kind === kind);
      out[kind] = scoreEvents(p, x, eventOf);
      out[`${kind}Note`] = scorePerNote(noteKeys(p), noteKeys(x));
    }
  }
  if (pred.arpeggios) {
    const pa = pred.arpeggios.flatMap((a) => a.ids.map((id) => ({ id, kind: 'arpeggio' })));
    out.arpeggios = scoreEvents(pa, t.arpeggios, eventOf);
    out.arpeggiosNote = scorePerNote(noteKeys(pa), noteKeys(t.arpeggios));
  }
  if (pred.sections) out.sections = scoreSections(pred.sections.map((s) => tl.bar(s.tick)), t.sections);
  if (pred.dynamics) {
    const pd = pred.dynamics.map((d): PlacedLevel => ({ tick: d.tick, bar: tl.bar(d.tick), level: d.level }));
    out.dynamics = scoreDynamics(pd, t.dynamics, 1);
    out.dynamicsExact = scoreDynamics(pd, t.dynamics, 0);
    out.dynamicsNear = scoreDynamics(pd, t.dynamics, 1, tl.barTicks);
    out.dynamicsNearExact = scoreDynamics(pd, t.dynamics, 0, tl.barTicks);
  }
  if (pred.wedges) out.wedges = scoreWedges(pred.wedges, t.wedges, t.texts, tl.barTicks).hairpins;
  return out;
}

export interface Built {
  qnotes: QNote[];
  timed: TimedNote[];
  grid: Grid;
  tl: Timeline;
  at: Map<number, Pos>;
  span: (from: number, to: number) => SlurSpan | null;
  pred: Predicted;
  truth: TruthMarks;
}

export function buildPiece(p: Piece, truth: Truth, an: Analyzers, o: RunOptions, row: Row): Built | null {
  let imp: ImportedScore;
  try {
    imp = importScore(new Uint8Array(fs.readFileSync(p.xml)), 'xml_score.musicxml');
  } catch (e) {
    row.errors.push(`import: ${(e as Error).message}`);
    return null;
  }
  const rhythm = imp.source.rhythm;
  if (!rhythm) {
    row.errors.push('import: no trusted grid');
    return null;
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

  const heard = rhythm.notes.map((n) => ({ ...n, velocity: pairs[n.id]?.velocity ?? n.velocity }));
  const source: ScoreSource = { ...imp.source, rhythm: { ...rhythm, notes: heard } };
  const opts: ScoreOptions = { title: p.id, chordSymbols: 'off', dynamics: 'off', marks: 'off' };
  if (imp.hints.keyFifths !== undefined) opts.keyFifths = imp.hints.keyFifths;
  if (imp.hints.mode) opts.mode = imp.hints.mode;
  let qnotes: QNote[];
  let measures: number;
  try {
    const res = renderDraft(prepareScore(source, opts));
    qnotes = res.model.notes;
    measures = res.model.measures;
  } catch (e) {
    row.errors.push(`score: ${(e as Error).message}`);
    return null;
  }
  const barTicks = Math.round((rhythm.timeSignature[0] * 4 * TPQ) / rhythm.timeSignature[1]);
  const grid: Grid = { beatTicks: rhythm.beatTicks, barTicks, pickupTicks: rhythm.pickupTicks, beats: rhythm.beats, measures };
  const timed: TimedNote[] = heard.map((n) => {
    const m = pairs[n.id];
    return m && o.timing === 'midi' ? { ...n, srcOnset: m.onset, srcOffset: Math.max(m.offset, m.onset + 1e-3) } : n;
  });
  const inputs: NoteInput[] = timed.map((n) => ({ pitch: n.pitch, onset: n.srcOnset, offset: n.srcOffset, velocity: n.velocity, hand: n.hand }));
  const pred = runAnalyzers(an, qnotes, timed, inputs, grid, o, row.errors);

  const at = new Map<number, Pos>(rhythm.notes.map((n) => [n.id, { staff: n.hand === 'R' ? 1 : 2, start: n.start }]));
  for (const q of qnotes) at.set(q.id, { staff: q.staff, start: q.start });
  const span = slurSpans(at);
  return { qnotes, timed, grid, tl, at, span, pred, truth: truthMarks(truth, tl, al, span) };
}

function emptyRow(p: Piece, truth: Truth | null, timing: Timing): Row {
  return { piece: p.id, software: truth?.software ?? '', notes: truth?.notes.length ?? 0, bars: truth?.measures.length ?? 0, timing, ms: 0, align: { expected: 0, matched: 0, rate: NaN }, midi: null, truth: {}, scores: {}, errors: [], warnings: [...(truth?.warnings ?? [])] };
}

export function scorePiece(p: Piece, truth: Truth, an: Analyzers, o: RunOptions): Row {
  const t0 = performance.now();
  const row = emptyRow(p, truth, o.timing);
  const b = buildPiece(p, truth, an, o, row);
  if (b) {
    row.truth = Object.fromEntries(Object.entries(evaluate(NONE, b.truth, b.at, b.span, b.tl)).map(([k, s]) => [k, s.truth]));
    row.scores = evaluate(b.pred, b.truth, b.at, b.span, b.tl);
    if (b.pred.wedges) {
      const w = scoreWedges(b.pred.wedges, b.truth.wedges, b.truth.texts, b.tl.barTicks);
      row.wedgeText = { onText: w.onText, truth: w.texts.truth, found: w.texts.found };
    }
    if (b.pred.articulations) {
      const sfBars = new Set(b.truth.sfTicks.map(b.tl.bar));
      const sfTicks = new Set(b.truth.sfTicks);
      const accents = b.pred.articulations.flatMap((a) => (a.kind === 'accent' && b.at.has(a.id) ? [b.at.get(a.id)!] : []));
      const events = unique(accents, (x) => eventKey(x.staff, x.start));
      row.accentsOnSf = { inBar: accents.filter((x) => sfBars.has(b.tl.bar(x.start))).length, atTick: events.filter((x) => sfTicks.has(x.start)).length, notes: accents.length, events: events.length };
    }
  }
  row.ms = performance.now() - t0;
  return row;
}

const RANKED = ['slurs', 'dynamics', 'wedges', 'articulations', 'arpeggios', 'sections'];

const meanF1 = (r: Row) => {
  const xs = RANKED.filter((k) => r.scores[k] && (r.truth[k] ?? 0) > 0).map((k) => r.scores[k].f1).filter(Number.isFinite);
  return xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : NaN;
};

const failed = (r: Row) => r.errors.some((e) => /^(import|score|truth)/.test(e));

function totals(rows: Row[], key: string): Prf | null {
  const scored = rows.filter((r) => !failed(r) && r.scores[key]);
  return scored.length ? scored.reduce((s, r) => addPrf(s, r.scores[key]), emptyPrf()) : null;
}

function scoreReport(rows: Row[], an: Analyzers, o: RunOptions): string {
  const lines: string[] = [];
  const ok = rows.filter((r) => !failed(r));
  lines.push(`${rows.length} scores, ${ok.length} through the pipeline, ${rows.length - ok.length} failed; analyzers on the ${o.timing === 'midi' ? 'score MIDI timing and velocities' : 'written timing, score MIDI velocities'}; staccato rule ${o.staccatoSlurs === 'none' ? 'without slurs' : 'outside the predicted slurs'}`);
  const rates = ok.map((r) => r.align.rate);
  lines.push(`note alignment (truth -> keyfall ids): median ${pct(median(rates))} %, ${rates.filter((x) => x < 0.99).length} scores under 99 %, ${rates.filter((x) => x < 0.9).length} under 90 %`);
  const midi = ok.filter((r) => r.midi);
  lines.push(`score MIDI velocities paired: median ${pct(median(midi.map((r) => (r.midi!.total ? r.midi!.matched / r.midi!.total : NaN))))} % of the notes (${midi.filter((r) => r.midi!.tolerance > 0.05).length} scores needed the loose tolerance)`);
  if (an.missing.length) lines.push(`analyzers missing: ${an.missing.join('; ')}`);
  lines.push('');
  lines.push('| Mark | truth | predicted | hits | precision | recall | F1 | per note: truth / predicted / hits, P / R / F1 |');
  lines.push('|---|---|---|---|---|---|---|---|');
  for (const m of SHOWN) {
    const tot = totals(rows, m.key);
    const nt = m.note ? totals(rows, m.note) : null;
    const note = nt ? `${nt.truth} / ${nt.predicted} / ${nt.hits}, ${pct(nt.precision)} / ${pct(nt.recall)} / ${pct(nt.f1)}` : '';
    if (!tot) lines.push(`| ${m.name} | ${ok.reduce((s, r) => s + (r.truth[m.key] ?? 0), 0)} | n/a | n/a | n/a | n/a | n/a | ${note} |`);
    else lines.push(`| ${m.name} | ${tot.truth} | ${tot.predicted} | ${tot.hits === tot.found ? tot.hits : `${tot.hits} (${tot.found} found)`} | ${pct(tot.precision)} | ${pct(tot.recall)} | ${pct(tot.f1)} | ${note} |`);
  }
  const wt = ok.filter((r) => r.wedgeText);
  if (wt.length) {
    const s = (f: (x: NonNullable<Row['wedgeText']>) => number) => wt.reduce((a, r) => a + f(r.wedgeText!), 0);
    lines.push('');
    lines.push(`hairpins predicted where the score writes cresc. / dim. as text: ${s((x) => x.onText)} (left out of the precision above); text marks with a predicted hairpin within a bar: ${s((x) => x.found)} of ${s((x) => x.truth)}`);
  }
  const sf = ok.filter((r) => r.accentsOnSf);
  if (sf.length) {
    const s = (f: (x: NonNullable<Row['accentsOnSf']>) => number) => sf.reduce((a, r) => a + f(r.accentsOnSf!), 0);
    lines.push(`predicted accents near an sf / fz / fp sign (not an accent in the truth): ${s((x) => x.inBar)} of ${s((x) => x.notes)} accented notes in its bar, ${s((x) => x.atTick)} of ${s((x) => x.events)} accented staff onsets at its tick`);
  }
  const worst = [...ok].filter((r) => Number.isFinite(meanF1(r))).sort((a, b) => meanF1(a) - meanF1(b)).slice(0, 20);
  if (worst.length) {
    lines.push('');
    lines.push('20 worst scores by mean F1 over the mark types present:');
    lines.push('');
    lines.push('| Piece | notes | align % | slurs | dyn | hairpins | artic | arp | sections | errors |');
    lines.push('|---|---|---|---|---|---|---|---|---|---|');
    const cell = (r: Row, k: string) => `${r.scores[k] ? pct(r.scores[k].f1) : 'n/a'} (${r.truth[k] ?? 0})`;
    for (const r of worst) lines.push(`| ${r.piece} | ${r.notes} | ${pct(r.align.rate)} | ${cell(r, 'slurs')} | ${cell(r, 'dynamics')} | ${cell(r, 'wedges')} | ${cell(r, 'articulations')} | ${cell(r, 'arpeggios')} | ${cell(r, 'sections')} | ${r.errors.join('; ')} |`);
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
  const t0 = performance.now();
  const { values } = parseArgs({
    options: {
      list: { type: 'boolean', default: false },
      subset: { type: 'boolean', default: false },
      only: { type: 'string' },
      limit: { type: 'string' },
      out: { type: 'string' },
      data: { type: 'string' },
      timing: { type: 'string', default: 'midi' },
      'staccato-slurs': { type: 'string', default: 'predicted' },
      truth: { type: 'boolean', default: false },
      'no-throttle': { type: 'boolean', default: false },
    },
  });
  if (values.timing !== 'midi' && values.timing !== 'xml') throw new Error(`--timing must be midi or xml, not ${values.timing}`);
  const ss = values['staccato-slurs'];
  if (ss !== 'predicted' && ss !== 'none') throw new Error(`--staccato-slurs must be predicted or none, not ${ss}`);
  const o: RunOptions = { timing: values.timing, staccatoSlurs: ss };
  if (!values['no-throttle']) {
    try {
      os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL);
    } catch {
      log('priority unchanged');
    }
  }
  const data = values.data ?? DEFAULT_DATA;
  if (!fs.existsSync(path.join(data, 'metadata.csv'))) throw new Error(`no metadata.csv under ${data}`);
  let list = pieces(data);
  if (values.subset) {
    const keep = new Set(subsetOf(list.map((p) => p.id)));
    list = list.filter((p) => keep.has(p.id));
  }
  const only = values.only ? values.only.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean) : null;
  if (only) list = list.filter((p) => only.some((x) => p.id.toLowerCase().includes(x)));
  if (values.limit) list = list.slice(0, Number(values.limit));
  const set = only || values.limit ? 'custom' : values.subset ? 'subset' : 'full';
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
  if (o.staccatoSlurs === 'none' && !an.staccato) throw new Error('--staccato-slurs none needs staccatos, events, Clock and DEFAULT_PHRASING_PARAMS exported from src/core/notation/phrasing/index.ts');
  const rows: Row[] = [];
  for (const p of list) {
    let truth: Truth;
    try {
      truth = truthOf(p, values.truth);
    } catch (e) {
      const r = emptyRow(p, null, o.timing);
      r.errors.push(`truth: ${(e as Error).message}`);
      rows.push(r);
      log(`${p.id}: truth failed: ${(e as Error).message}`);
      continue;
    }
    const r = scorePiece(p, truth, an, o);
    rows.push(r);
    log(`${p.id}: ${r.notes} notes, align ${pct(r.align.rate)} %, ${Math.round(r.ms)} ms${r.errors.length ? `, errors: ${r.errors.join('; ')}` : ''}`);
  }
  const md = scoreReport(rows, an, o);
  const ranAt = new Date().toISOString();
  const summary: Summary = {
    ranAt,
    timing: o.timing,
    set,
    staccatoSlurs: o.staccatoSlurs,
    scores: rows.length,
    failed: rows.filter(failed).length,
    seconds: Math.round((performance.now() - t0) / 100) / 10,
    sources: analyzerSources(),
    pieces: list.map((p) => p.id),
    rows: METRICS.flatMap((m) => {
      const tot = totals(rows, m.key);
      return tot ? [summaryRow(m.family, m.level, o.timing, set, tot)] : [];
    }),
  };
  fs.writeFileSync(path.join(out, 'marks-eval.md'), md + '\n');
  fs.writeFileSync(path.join(out, 'marks-eval.json'), JSON.stringify({ ranAt, data, timing: o.timing, staccatoSlurs: o.staccatoSlurs, set, missing: an.missing, rows }, null, 1));
  fs.writeFileSync(path.join(out, 'summary.json'), JSON.stringify(summary, null, 1));
  process.stdout.write(md + '\n');
  log(`written: ${path.join(out, 'marks-eval.md')}, summary.json (${summary.seconds} s)`);
}

if (import.meta.main) await main();
