import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AudioCheck, NoteFlag, ScoreSummary } from '../../src/core/contracts.ts';
import { midiName } from '../../src/core/vision/keyboard.ts';
import type { Alignment } from './align.ts';
import type { AudioNotesReport, RestrikeBenchmark } from './audio-score.ts';
import type { Confusion } from './metrics.ts';
import type { ScoreEval } from './score-eval.ts';
import type { SessionStats, StageError, StageStatus } from './session-run.ts';
import { renderSummary } from './summary.ts';
import type { Stages } from './stages.ts';
import { repoPath, type PieceScore } from './truth.ts';
import type { CalibrationCheck, NotesReport, NotesSummary, ShiftWindow, TimelineSummary } from './vision-eval.ts';
import type { VerovioCheck } from './verovio.ts';
import type { XmlCheck } from './xsd.ts';

export interface VideoMeta {
  width: number;
  height: number;
  fps: number;
  frames: number;
  duration: number;
  codec: string;
  matrix: string;
}

export interface StageOutcome {
  status: StageStatus;
  error?: StageError;
  failed?: string[];
}

export interface CorpusCaseReport {
  set: string;
  name: string;
  style: string;
  colorMode: string;
  piece: string;
  video: VideoMeta;
  truth: { notes: number; speed: number };
  ranAt: string;
  commit: string;
  code: { vision: string; score: string };
  vision: StageOutcome & { reused?: boolean; stats?: SessionStats; notes?: NotesReport; calibration?: CalibrationCheck; timeline?: TimelineSummary };
  score: StageOutcome & { summary?: ScoreSummary; eval?: ScoreEval; xml?: XmlCheck; verovio?: VerovioCheck; ms?: number };
  audio?: Record<string, CorpusAudioReport>;
}

export interface FusedOutcome<N> {
  notes?: N;
  check?: AudioCheck;
  error?: StageError;
}

export interface CorpusAudioReport extends StageOutcome {
  note?: string;
  engine?: string;
  alone?: AudioNotesReport;
  fused?: FusedOutcome<NotesReport>;
}

export interface RealAudioReport extends StageOutcome {
  note?: string;
  engine?: string;
  alone?: AudioNotesReport;
  fused?: FusedOutcome<NotesSummary>;
}

export interface RealAudioSection {
  fuse: string;
  benchmark?: RestrikeBenchmark & { source: string; engine: string; labels: string };
  fusedPair?: RealPair;
  guard?: { source: string; splits: number };
}

export interface NotationRun extends StageOutcome {
  piece: string;
  rung: string;
  inputNotes: number;
  eval?: ScoreEval;
  xml?: XmlCheck;
  verovio?: VerovioCheck;
  ms: number;
}

export interface NotationSection {
  ranAt: string;
  commit?: string;
  code: string;
  pieces: { id: string; source: string; score: PieceScore; notes: number; tempoRange?: [number, number] }[];
  rungs: string[];
  runs: NotationRun[];
}

export interface RealSourceReport {
  name: string;
  video: VideoMeta;
  ranAt: string;
  commit: string;
  code: { vision: string; score: string };
  vision: StageOutcome & { reused?: boolean; stats?: SessionStats; notes?: NotesSummary; calibration?: { lowest: number; highest: number; keys: number; whiteWidth: number; hitY: number; confidence: number; rangeConfidence: number }; timeline?: TimelineSummary };
  score: StageOutcome & { summary?: ScoreSummary; expected: { fifths: number; tempo: number }; keyOk?: boolean; tempoClass?: string; xml?: XmlCheck; verovio?: VerovioCheck; ms?: number };
  audio?: RealAudioReport;
}

export interface UnmatchedSide {
  count: number;
  insideOther: number;
  flags: Partial<Record<NoteFlag, number>>;
}

export interface RealPair {
  ref: string;
  est: string;
  status: StageStatus;
  note?: string;
  alignment?: Alignment;
  refNotes?: number;
  estNotes?: number;
  matched?: number;
  precision?: number;
  recall?: number;
  f1?: number;
  f1Frame?: number;
  frameTolMs?: number;
  onsetMedMs?: number;
  onsetP95Ms?: number;
  handAgreement?: number | null;
  octaveErrors?: number;
  semitoneErrors?: number;
  confusions?: Confusion[];
  unmatched?: { ref: UnmatchedSide; est: UnmatchedSide };
  unmatchedByTime?: { t0: number; ref: number; est: number }[];
  shiftSteps?: { windows: ShiftWindow[]; breakAt: number | null; step: number };
}

export interface RealSection {
  ranAt: string;
  commit: string;
  sources: Record<string, RealSourceReport>;
  pairs: RealPair[];
  audio?: RealAudioSection;
}

export interface Report {
  generated: string;
  commit: string;
  stages?: Stages;
  corpus?: { cases: Record<string, CorpusCaseReport> };
  notation?: NotationSection;
  real?: RealSection;
  realLearned?: RealSection;
}

export const defaultReportDir = (): string => repoPath('docs', 'eval');

export function gitCommit(): string {
  // a plain git status may take index.lock and fail a parallel commit
  const run = (args: string[]) => spawnSync('git', ['--no-optional-locks', ...args], { cwd: repoPath(), encoding: 'utf8' });
  const head = run(['rev-parse', '--short', 'HEAD']);
  if (head.status !== 0) return 'unknown';
  const dirty = run(['status', '--porcelain', '--untracked-files=no', '--', '.', ':!docs/eval/latest.json', ':!docs/eval/latest.md']).stdout.trim() !== '';
  return head.stdout.trim() + (dirty ? '+dirty' : '');
}

export function codeHash(root = repoPath('src', 'core'), keep: (rel: string) => boolean = () => true): string {
  const h = createHash('sha1');
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (keep(path.relative(root, p).split(path.sep).join('/'))) {
        h.update(path.relative(repoPath(), p));
        h.update(fs.readFileSync(p));
      }
    }
  };
  walk(root);
  return h.digest('hex').slice(0, 8);
}

const scorePart = (rel: string) => /^(notation|midi)\//.test(rel) || rel === 'contracts.ts';

export function codeHashes(): { vision: string; score: string } {
  return { vision: codeHash(undefined, (rel) => !/^(notation|midi)\//.test(rel)), score: codeHash(undefined, scorePart) };
}

export function readReport(dir = defaultReportDir()): Report {
  const file = path.join(dir, 'latest.json');
  if (!fs.existsSync(file)) return { generated: new Date().toISOString(), commit: gitCommit() };
  return JSON.parse(fs.readFileSync(file, 'utf8')) as Report;
}

export function stringifyReport(v: unknown, depth = 0): string {
  if (depth >= 3 || v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  const pad = ' '.repeat(depth + 1);
  const end = ' '.repeat(depth);
  if (Array.isArray(v)) return v.length ? `[\n${v.map((x) => pad + stringifyReport(x, depth + 1)).join(',\n')}\n${end}]` : '[]';
  const e = Object.entries(v).filter(([, x]) => x !== undefined);
  return e.length ? `{\n${e.map(([k, x]) => `${pad}${JSON.stringify(k)}: ${stringifyReport(x, depth + 1)}`).join(',\n')}\n${end}}` : '{}';
}

export function writeReport(r: Report, dir = defaultReportDir()): void {
  fs.mkdirSync(dir, { recursive: true });
  r.generated = new Date().toISOString();
  r.commit = gitCommit();
  fs.writeFileSync(path.join(dir, 'latest.json'), stringifyReport(r) + '\n');
  fs.writeFileSync(path.join(dir, 'latest.md'), renderSummary(r));
  fs.writeFileSync(path.join(dir, 'details.md'), renderMarkdown(r));
}

const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export const reportLock = (dir: string): string => path.join(os.tmpdir(), `keyfall-report-${createHash('sha1').update(path.resolve(dir)).digest('hex').slice(0, 12)}.lock`);

export function withReportLock<T>(dir: string, f: () => T, staleMs = 30000): T {
  const lock = reportLock(dir);
  const t0 = Date.now();
  let refused = 0;
  for (;;) {
    try {
      fs.closeSync(fs.openSync(lock, 'wx'));
      break;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      // Windows refuses the name until the other runner's delete is through
      if (code === 'EPERM' && ++refused < 100) {
        pause(20);
        continue;
      }
      if (code !== 'EEXIST') throw e;
    }
    const st = fs.statSync(lock, { throwIfNoEntry: false });
    if (st && Date.now() - st.mtimeMs > staleMs) fs.rmSync(lock, { force: true });
    else if (Date.now() - t0 > 2 * staleMs) throw new Error(`report lock ${lock} still held after ${(2 * staleMs) / 1000} s`);
    else pause(20);
  }
  try {
    return f();
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

export function updateReport(dir: string | undefined, change: (r: Report) => void): Report {
  return withReportLock(dir ?? defaultReportDir(), () => {
    const r = readReport(dir);
    change(r);
    writeReport(r, dir);
    return r;
  });
}

const ok = (x: number | null | undefined) => x !== null && x !== undefined && Number.isFinite(x);
export const pct = (x: number | null | undefined, d = 1) => (ok(x) ? (100 * (x as number)).toFixed(d) : '-');
export const num = (x: number | null | undefined, d = 1) => (ok(x) ? (x as number).toFixed(d) : '-');
const ratio = (a: number, b: number) => (b ? a / b : NaN);
const yes = (b: boolean | undefined) => (b === undefined ? '-' : b ? 'yes' : 'no');
const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');

export function table(head: string[], rows: string[][]): string {
  if (!rows.length) return '';
  return [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.map(cell).join(' | ')} |`)].join('\n') + '\n';
}

function status(o: StageOutcome): string {
  const s = o.status === 'ok' ? 'ok' : o.status === 'not-implemented' ? 'not implemented' : o.status === 'skipped' ? 'skipped' : `error (${o.error?.stage ?? '?'})`;
  return o.failed ? `${s}; stage by stage, failed: ${o.failed.map((f) => f.split(':')[0]).join(', ') || 'none'}` : s;
}


function composedRange(range: [number, number] | undefined): string {
  if (!range || !ok(range[0]) || !ok(range[1]) || range[1] / range[0] <= 1.15) return '';
  return `composed ${num(range[0], 0)}-${num(range[1], 0)}`;
}

function tempoCell(e: ScoreEval): string {
  const c = composedRange(e.tempo.truthRange);
  return `${num(e.tempo.est)} / ${num(e.tempo.truth, 0)} (${e.tempo.cls}${c ? `; ${c}` : ''})`;
}

function xmlCell(x: XmlCheck | undefined, v?: VerovioCheck): string {
  if (!x && !v) return '-';
  const xs = x ? `${x.valid ? 'valid' : 'INVALID'} (${x.mode === 'xsd' ? 'XSD' : 'well-formed only'})` : 'not checked';
  return v ? `${xs}; Verovio ${v.ok ? `${v.pages} p, ${v.warnings.length} warnings` : 'FAILED'}` : xs;
}

export interface AcceptanceRow {
  criterion: string;
  target: string;
  measured: string;
  pass: boolean | undefined;
}

const twoColour = (c: CorpusCaseReport) => c.colorMode === 'hand';

export const setLabel = (set: string) => set.replace(/^corpus-?/, '') || 'v1';

export function corpusSets(r: Report): [string, CorpusCaseReport[]][] {
  const m = new Map<string, CorpusCaseReport[]>();
  for (const c of Object.values(r.corpus?.cases ?? {})) {
    const set = c.set ?? 'corpus';
    m.set(set, [...(m.get(set) ?? []), c]);
  }
  return [...m.entries()].sort((a, b) => (a[0] === 'corpus' ? -1 : b[0] === 'corpus' ? 1 : a[0].localeCompare(b[0])));
}

function corpusRows(label: string, cases: CorpusCaseReport[]): AcceptanceRow[] {
  const rows: AcceptanceRow[] = [];
  const vis = cases.filter((c) => c.vision.notes);
  if (vis.length) {
    const sum = (f: (n: NotesReport) => number) => vis.reduce((s, c) => s + f(c.vision.notes as NotesReport), 0);
    const pooled = (2 * sum((n) => n.matched)) / (sum((n) => n.ref) + sum((n) => n.est));
    const f1Pass = vis.filter((c) => (c.vision.notes as NotesReport).f1 >= 0.98).length;
    rows.push({ criterion: `${label} note F1 (pitch exact, onset 50 ms)`, target: '>= 0.98', measured: `pooled ${num(pooled, 3)}; ${f1Pass}/${vis.length} cases pass; min ${num(Math.min(...vis.map((c) => (c.vision.notes as NotesReport).f1)), 3)}`, pass: f1Pass === vis.length && vis.length === cases.length });
    const meds = vis.map((c) => (c.vision.notes as NotesReport).onsetMedMs).filter(ok);
    rows.push({ criterion: `${label} onset median error`, target: '<= 8 ms', measured: meds.length ? `max ${num(Math.max(...meds))} ms over ${meds.length} cases` : '-', pass: meds.length ? Math.max(...meds) <= 8 : undefined });
    const repN = sum((n) => n.repeated.count);
    const repM = sum((n) => n.repeated.matched);
    rows.push({ criterion: `${label} repeated-note recall`, target: '>= 0.95', measured: repN ? `${num(repM / repN, 3)} (${repM}/${repN})` : 'no repeated notes', pass: repN ? repM / repN >= 0.95 : undefined });
    const hc = vis.filter(twoColour).map((c) => c.vision.notes as NotesReport);
    const cmp = hc.reduce((s, n) => s + n.hand.compared, 0);
    const agree = hc.reduce((s, n) => s + (n.hand.agreement ?? 0) * n.hand.compared, 0);
    const matched = hc.reduce((s, n) => s + n.matched, 0);
    rows.push({ criterion: `${label} two-colour styles: hand agreement`, target: '>= 0.97', measured: hc.length ? `${num(ratio(agree, matched), 3)} of matched (${cmp}/${matched} have a hand)` : '-', pass: hc.length ? ratio(agree, matched) >= 0.97 : undefined });
  } else {
    rows.push({ criterion: `${label} vision criteria`, target: 'F1 >= 0.98 ...', measured: 'vision stage produced no notes', pass: false });
  }
  return rows;
}

export const ROW_VARIANT = 'hall';

interface PooledNotes {
  ref: number;
  est: number;
  matched: number;
  f1: number;
  repeated: { count: number; matched: number };
}

function poolNotes(xs: { name: string; n: PooledNotes }[]) {
  const s = (f: (n: PooledNotes) => number) => xs.reduce((a, x) => a + f(x.n), 0);
  const f1 = (2 * s((n) => n.matched)) / (s((n) => n.ref) + s((n) => n.est));
  const worst = xs.reduce((m, x) => (x.n.f1 < m.n.f1 ? x : m), xs[0]);
  const repN = s((n) => n.repeated.count);
  const repM = s((n) => n.repeated.matched);
  return { repN, repM, text: `pooled ${num(f1, 3)}; min ${num(worst.n.f1, 3)} (${worst.name}); repeats ${num(ratio(repM, repN), 3)} (${repM}/${repN})` };
}

function audioRows(r: Report): AcceptanceRow[] {
  const rows: AcceptanceRow[] = [];
  for (const [set, cs] of corpusSets(r).filter(([s]) => !isDerived(s))) {
    const runs = cs.flatMap((c) => (c.audio?.[ROW_VARIANT]?.alone ? [{ c, a: c.audio[ROW_VARIANT] }] : []));
    if (!runs.length) continue;
    const label = set === 'corpus' ? 'corpus v1' : `corpus ${setLabel(set)}`;
    const fused = runs.flatMap(({ c, a }) => (a.fused?.notes ? [{ name: c.name, n: a.fused.notes }] : []));
    if (fused.length) {
      const p = poolNotes(fused);
      rows.push({ criterion: `${label} + audio (${ROW_VARIANT}), fused: note F1 / repeated-note recall`, target: '>= 0.98 / >= 0.95', measured: `${p.text}; ${fused.length}/${cs.length} cases fused`, pass: fused.length === cs.length && fused.every((x) => x.n.f1 >= 0.98) && ratio(p.repM, p.repN) >= 0.95 });
    } else {
      const p = poolNotes(runs.map(({ c, a }) => ({ name: c.name, n: a.alone as AudioNotesReport })));
      rows.push({ criterion: `${label}, audio alone (${ROW_VARIANT}, Transkun): note F1 / repeated-note recall`, target: 'none: fuse not run', measured: `${p.text}; ${runs.length}/${cs.length} cases`, pass: undefined });
    }
  }
  const heard = ([['classical path', r.real], ['web default path', r.realLearned]] as const).flatMap(([label, s]) => {
    const xs = Object.values(s?.sources ?? {}).filter((x) => x.audio?.alone);
    return xs.length ? [`${label}: ${xs.map((x) => `${x.name} ${num(x.audio?.alone?.f1, 3)} (A/V ${num(x.audio?.alone?.appliedOffsetMs, 0)} ms)`).join(', ')}`] : [];
  });
  if (heard.length) rows.push({ criterion: "real target: Transkun on each upload's own sound vs its vision notes: onset F1", target: 'none: measured only', measured: heard.join('; '), pass: undefined });
  const b = r.real?.audio?.benchmark;
  if (b) rows.push({ criterion: `real-audio re-strike benchmark (${b.source} sound): Transkun onsets at re-strikes its vision merged / at other onsets inside held notes`, target: 'recall >= 0.6 at <= 3 % false alarms', measured: `${b.hits}/${b.positives} (${num(b.recall, 3)}); false alarms ${b.falseAlarms}/${b.negatives} (${pct(b.falseAlarmRate)} %)`, pass: b.recall >= 0.6 && b.falseAlarmRate <= 0.03 });
  for (const [s, label] of [[r.real, 'classical path'], [r.realLearned, 'web default path']] as const) {
    const fp = s?.audio?.fusedPair;
    const base = s?.pairs[0];
    if (fp && base?.f1 !== undefined) rows.push({ criterion: `real target + audio (${label}): mutual note F1 with ${fp.est} fused`, target: `>= vision only - 0.001 (${num(base.f1 - 0.001, 3)})`, measured: fp.status === 'ok' ? num(fp.f1, 3) : status(fp), pass: fp.status === 'ok' && (fp.f1 ?? 0) >= base.f1 - 0.001 });
    const g = s?.audio?.guard;
    if (g) rows.push({ criterion: `real target + audio (${label}): splits in ${g.source}, which draws every re-strike`, target: '<= 3', measured: String(g.splits), pass: g.splits <= 3 });
  }
  return rows;
}

export const ladderSet = (rung: string, source: string): string => (source === 'corpus' ? rung : `${rung}@${source}`);

// suffixes from cacheKind in corpus.ts
const VARIANT = /-(\d+(?:\.\d+)?s|every\d+|rgba|learned)$/;

export function parentSet(set: string): string | null {
  const m = VARIANT.exec(set);
  if (m) return set.slice(0, m.index);
  if (set.startsWith('corpus')) return null;
  return set.includes('@') ? set.slice(set.indexOf('@') + 1) : 'corpus';
}

const isDerived = (set: string) => parentSet(set) !== null;

export function acceptance(r: Report): AcceptanceRow[] {
  const sets = corpusSets(r);
  const truthSets = sets.filter(([s]) => !isDerived(s));
  const rows: AcceptanceRow[] = truthSets.flatMap(([set, cs]) => corpusRows(set === 'corpus' ? 'corpus v1' : `corpus ${setLabel(set)}`, cs));
  if (!truthSets.length) rows.push({ criterion: 'corpus vision criteria', target: 'F1 >= 0.98 ...', measured: 'corpus not run', pass: undefined });
  const cases = sets.flatMap(([, cs]) => cs);
  const runs = r.notation?.runs.filter((x) => x.rung === 'clean') ?? [];
  if (runs.length) {
    const evals = runs.map((x) => x.eval).filter((e): e is ScoreEval => !!e);
    const all = evals.filter((e) => e.allOk).length;
    const viaStages = runs.filter((x) => x.eval && x.status !== 'ok').length;
    const note = viaStages ? ` (${viaStages} scored stage by stage, buildScore threw)` : '';
    const misses = runs.filter((x) => !x.eval?.allOk).map((x) => {
      const c = composedRange(x.eval?.tempo.truthRange);
      return c ? `${x.piece} (${c})` : x.piece;
    });
    rows.push({ criterion: 'notation round trip (clean): metre + key + tempo 2 % all right', target: '>= 90 % of pieces', measured: `${all}/${runs.length} pieces${note}${misses.length ? `; wrong: ${misses.join(', ')}` : ''}`, pass: all >= 0.9 * runs.length });
    const truth = evals.reduce((s, e) => s + e.notes.truth, 0) + runs.filter((x) => !x.eval).reduce((s, x) => s + x.inputNotes, 0);
    const pos = evals.reduce((s, e) => s + e.notes.positionOk, 0);
    const drifting = runs.filter((x) => composedRange(x.eval?.tempo.truthRange));
    const steady = evals.filter((e) => !composedRange(e.tempo.truthRange));
    const steadyPos = ratio(steady.reduce((s, e) => s + e.notes.positionOk, 0), steady.reduce((s, e) => s + e.notes.truth, 0));
    const aside = drifting.length ? `; ${pct(steadyPos)} % without ${drifting.map((x) => x.piece).join(', ')} (no single composed tempo)` : '';
    rows.push({ criterion: 'notation round trip (clean): notes at the right bar + position', target: '>= 95 %', measured: `${pct(ratio(pos, truth))} % (${pos}/${truth})${aside}`, pass: ratio(pos, truth) >= 0.95 });
  }
  const pairRow = (criterion: string, pair: RealPair): AcceptanceRow => ({ criterion, target: '>= 0.95', measured: pair.status === 'ok' ? `${num(pair.f1, 3)} (offset ${num(pair.alignment?.b, 3)} s, rate ${num(pair.alignment?.a, 5)})` : status(pair), pass: pair.status === 'ok' ? (pair.f1 ?? 0) >= 0.95 : false });
  const pair = r.real?.pairs[0];
  if (pair) rows.push(pairRow('real target: mutual note F1 between the two uploads', pair));
  const srcs = Object.values(r.real?.sources ?? {});
  if (srcs.length) {
    const scored = srcs.filter((s) => s.score.summary);
    rows.push({ criterion: 'real target: key F# major', target: 'fifths 6', measured: scored.length ? scored.map((s) => `${s.name}: ${s.score.summary?.keyFifths} ${s.score.summary?.mode}`).join('; ') : 'no score', pass: scored.length === srcs.length ? scored.every((s) => s.score.keyOk) : false });
    rows.push({ criterion: 'real target: tempo about 80 (or x2 / /2)', target: '80 bpm', measured: scored.length ? scored.map((s) => `${s.name}: ${num(s.score.summary?.tempo)} (${s.score.tempoClass})`).join('; ') : 'no score', pass: scored.length === srcs.length ? scored.every((s) => ['exact', 'x2', '/2'].includes(s.score.tempoClass ?? '')) : false });
  }
  const web = r.realLearned?.pairs[0];
  if (web) rows.push(pairRow('real target, web default path (learned segmenter, hybrid re-strikes): mutual note F1', web));
  rows.push(...audioRows(r));
  const allSrcs = [...srcs, ...Object.values(r.realLearned?.sources ?? {})];
  const xmls = [...cases.map((c) => c.score.xml), ...(r.notation?.runs.map((x) => x.xml) ?? []), ...allSrcs.map((s) => s.score.xml)].filter((x): x is XmlCheck => !!x);
  if (xmls.length) {
    const valid = xmls.filter((x) => x.valid).length;
    const xsd = xmls.filter((x) => x.mode === 'xsd').length;
    rows.push({ criterion: 'MusicXML valid against musicxml.xsd 4.0', target: 'all', measured: `${valid}/${xmls.length} valid; ${xsd}/${xmls.length} checked against the XSD`, pass: xsd === xmls.length ? valid === xmls.length : undefined });
  }
  const vrv = [...cases.map((c) => c.score.verovio), ...(r.notation?.runs.map((x) => x.verovio) ?? []), ...allSrcs.map((s) => s.score.verovio)].filter((x): x is VerovioCheck => !!x);
  if (vrv.length) {
    const clean = vrv.filter((v) => v.ok && !v.warnings.length).length;
    rows.push({ criterion: 'Verovio loads the MusicXML without warnings', target: 'all', measured: `${clean}/${vrv.length}`, pass: clean === vrv.length });
  }
  return rows;
}

export function pooledVision(cs: CorpusCaseReport[]) {
  const ns = cs.map((c) => c.vision.notes).filter((n): n is NotesReport => !!n);
  const hs = cs.filter(twoColour).map((c) => c.vision.notes).filter((n): n is NotesReport => !!n);
  const s = (xs: NotesReport[], f: (n: NotesReport) => number) => xs.reduce((a, n) => a + f(n), 0);
  return {
    cases: ns.length,
    f1: (2 * s(ns, (n) => n.matched)) / (s(ns, (n) => n.ref) + s(ns, (n) => n.est)),
    hand: s(hs, (n) => (n.hand.agreement ?? 0) * n.hand.compared) / s(hs, (n) => n.matched),
    onsetMed: ns.length ? Math.max(...ns.map((n) => n.onsetMedMs).filter(ok)) : NaN,
    repeats: ratio(s(ns, (n) => n.repeated.matched), s(ns, (n) => n.repeated.count)),
  };
}

function derivedBlock(r: Report): string {
  const sets = corpusSets(r);
  const derived = sets.filter(([s]) => isDerived(s));
  if (!derived.length) return '';
  const rows = derived.map(([set, cs]) => {
    const parent = parentSet(set) as string;
    const base = sets.find(([s]) => s === parent)?.[1] ?? [];
    const same = base.filter((c) => cs.some((x) => x.name === c.name));
    const p = pooledVision(cs);
    const b = pooledVision(same);
    const v = cs[0]?.video;
    const codes = new Set([...cs, ...same].map((c) => c.code?.vision ?? '?'));
    return [set, parent, v ? `${v.width}x${v.height} ${num(v.fps, 2)} fps` : '-', `${p.cases}/${cs.length}`, num(p.f1, 3), num(b.f1, 3), num(p.f1 - b.f1, 3), pct(p.hand), pct(p.hand - b.hand), num(p.onsetMed), `${num(p.repeats, 3)} / ${num(b.repeats, 3)}`, codes.size === 1 ? 'same' : `DIFFERENT (${[...codes].join(', ')})`];
  });
  const intro =
    'Each run is compared with its parent on the same cases: a ladder rung (tools/eval/ladder.ts) with the corpus it was encoded from (v1 unless named rung@set), ' +
    'a --max-seconds / --every / --format rgba run (suffix -Ns, -everyN, -rgba) with the set it was cut from, ' +
    'a --learned run (suffix -learned: the web app\'s default path, learned roll segmenter and hybrid re-strikes) with the classical run of its set. ' +
    'Deltas only mean something when the vision code is the same; a -Ns run saw less of the video than its parent.';
  return `## Derived runs: ladder re-encodes and corpus.ts variants\n\n${intro}\n\n${table(['run', 'parent', 'video', 'scored', 'pooled F1', 'parent F1', 'F1 delta', 'two-colour hand %', 'hand delta', 'worst onset median ms', 'repeated-note recall / parent', 'vision code vs parent'], rows)}\n`;
}

function stagesBlock(r: Report): string {
  if (!r.stages) return '';
  const s = r.stages;
  const row = (name: string, p: { state: string; detail?: string }) => [name, p.state, p.detail ?? ''];
  return `## Stages\n\n${table(['stage', 'state', 'detail'], [row('vision session', s.session), row('rhythm', s.rhythm), row('pitch', s.pitch), row('MusicXML', s.musicxml), row('MIDI', s.midi)])}\n`;
}

function corpusBlock(set: string, cases: CorpusCaseReport[]): string {
  let md = `## Corpus ${setLabel(set)}: vision\n\n`;
  md += table(
    ['case', 'style', 'fps', 'vision', 'F1', 'F1 1 frame', 'F1 +offset', 'P', 'R', 'onset med / p95 ms', 'bias ms', 'hand', 'repeats', 'oct', 'semi', 'frames/s', 'push p95 ms', 'code'],
    cases.map((c) => {
      const n = c.vision.notes;
      const st = c.vision.stats;
      return [
        c.name,
        c.style,
        num(c.video.fps, 0),
        status(c.vision) + (c.vision.reused ? ' (cached)' : ''),
        num(n?.f1, 3),
        num(n?.f1Frame, 3),
        num(n?.f1Offset, 3),
        num(n?.precision, 3),
        num(n?.recall, 3),
        n ? `${num(n.onsetMedMs)} / ${num(n.onsetP95Ms)}` : '-',
        num(n?.biasMs),
        n ? `${pct(n.hand.agreement)} %` : '-',
        n?.repeated.count ? `${n.repeated.matched}/${n.repeated.count}` : '-',
        n ? String(n.octaveErrors) : '-',
        n ? String(n.semitoneErrors) : '-',
        num(st?.fps, 0),
        num(st?.pushMs.p95, 2),
        c.code?.vision ?? '-',
      ];
    }),
  );
  const cal = cases.filter((c) => c.vision.calibration || c.vision.timeline);
  if (cal.length) {
    md += '\n### Calibration and timeline\n\n';
    md += table(
      ['case', 'keys', 'range ok', 'hitY est / truth', 'white px est / truth', 'speed est / truth px/s', 'colour scheme', 'clusters', 'unique frames', 'frames per phase', 'paused s', 'onset shift step', 'warnings'],
      cal.map((c) => {
        const k = c.vision.calibration;
        const t = c.vision.timeline;
        const st = c.vision.notes?.shiftSteps;
        return [
          c.name,
          k ? `${k.keys} (${midiName(k.lowest)}-${midiName(k.highest)})` : '-',
          yes(k?.rangeOk),
          k ? `${num(k.hitY, 0)} / ${k.truthHitY}` : '-',
          k ? `${num(k.whiteWidth, 2)} / ${num(k.truthWhiteWidth, 2)}` : '-',
          t ? `${num(t.speed)} / ${num(c.truth.speed, 0)}` : '-',
          t?.colorScheme ?? '-',
          t ? t.clusters.map((x) => `${x.hand ?? '?'}:${x.count}`).join(' ') : '-',
          t ? `${t.uniqueFrames}/${t.frames}` : '-',
          c.vision.stats ? Object.entries(c.vision.stats.phases).map(([p, n]) => `${p} ${n}`).join(', ') : '-',
          t ? num(t.pausedSeconds, 2) : '-',
          st ? (st.breakAt === null ? 'none' : `${num(st.step, 2)} s from ${st.breakAt} s`) : '-',
          t ? t.warnings.slice(0, 3).join('; ') : '-',
        ];
      }),
    );
  }
  const fps = cases.filter((c) => c.vision.notes?.falsePositives);
  if (fps.length) {
    md += '\n### Unmatched notes (false positives by evidence and flag; misses)\n\n';
    md += table(
      ['case', 'false pos.', 'bar only', 'keys only', 'inside a true note', 'median ms', 'flags', 'missed', 'missed re-strikes', 'missed < 100 ms'],
      fps.map((c) => {
        const n = c.vision.notes as NotesReport;
        const f = n.falsePositives;
        return [c.name, String(f.count), String(f.barOnly), String(f.keysOnly), String(f.insideTrueNote), num(f.medianDurMs, 0), Object.entries(f.flags).map(([k, v]) => `${k} ${v}`).join(', ') || '-', String(n.misses.count), String(n.misses.repeated), String(n.misses.short)];
      }),
    );
  }
  const errs = cases.filter((c) => c.vision.notes && (c.vision.notes.confusions.length || c.vision.notes.worstKeys.length));
  if (errs.length) {
    md += '\n### Pitch errors (truth > detected) and worst keys (truth / detected / matched)\n\n';
    md += table(
      ['case', 'confusions', 'worst keys'],
      errs.map((c) => {
        const n = c.vision.notes as NotesReport;
        return [c.name, n.confusions.map((x) => `${midiName(x.ref)}>${midiName(x.est)} x${x.count}`).join(', ') || '-', n.worstKeys.map((k) => `${midiName(k.pitch)} ${k.ref}/${k.est}/${k.matched}`).join(', ') || '-'];
      }),
    );
  }
  md += `\n## Corpus ${setLabel(set)}: score from the detected notes\n\n`;
  md += table(
    ['case', 'score', 'tempo est / true', 'metre', 'key', 'pickup', 'bar+pos %', 'in-bar %', 'dur %', 'ioi %', 'staff %', 'spell %', 'reached', 'MusicXML'],
    cases.map((c) => {
      const e = c.score.eval;
      const n = e?.notes;
      return [
        c.name,
        status(c.score),
        e ? tempoCell(e) : '-',
        e ? `${e.meter.est}${e.meter.ok ? '' : ` (true ${e.meter.truth})`}` : '-',
        e ? `${e.key.est} ${e.key.estMode}${e.key.ok ? '' : ` (true ${e.key.truth})`}` : '-',
        e ? `${num(e.pickup.est, 2)}${e.pickup.ok ? '' : ` (true ${num(e.pickup.truth, 2)})`}` : '-',
        n ? pct(ratio(n.positionOk, n.scored)) : '-',
        n ? pct(ratio(n.inBarOk, n.scored)) : '-',
        n ? pct(ratio(n.durationOk, n.scored)) : '-',
        n ? `${pct(ratio(n.ioiOk, n.ioiTotal))}${n.ioiScale !== 1 ? ` (x${n.ioiScale})` : ''}` : '-',
        n ? pct(ratio(n.staffOk, n.scored)) : '-',
        n ? pct(ratio(n.spellingOk, n.scored)) : '-',
        n ? `${n.scored}/${n.truth}` : '-',
        xmlCell(c.score.xml, c.score.verovio),
      ];
    }),
  );
  return md + '\n';
}

function notationBlock(r: Report): string {
  const s = r.notation;
  if (!s) return '';
  let md = `## Notation round trip (truth notes, video-like damage)\n\nRun ${s.ranAt}${s.commit ? ` at ${s.commit}` : ''}. ${s.pieces.length} pieces: ${s.pieces.map((p) => `${p.id} ${p.score.time.join('/')} ${p.score.key} ${p.score.tempo} bpm${composedRange(p.tempoRange) ? ` (${composedRange(p.tempoRange)})` : ''}${p.score.pickup ? ` pickup ${p.score.pickup}` : ''}`).join('; ')}.\n\n`;
  md += table(
    ['rung', 'scored', 'all right', 'tempo', 'main tempo', 'tempo x2 ok', 'metre', 'key', 'mode', 'pickup', 'bar+pos %', 'in-bar %', 'dur %', 'ioi %', 'staff %', 'spell %', 'MusicXML valid', 'Verovio clean', 'ms / piece'],
    s.rungs.map((rung) => {
      const runs = s.runs.filter((x) => x.rung === rung);
      const ev = runs.map((x) => x.eval).filter((e): e is ScoreEval => !!e);
      const c = (f: (e: ScoreEval) => boolean) => `${ev.filter(f).length}/${runs.length}`;
      const tot = (f: (e: ScoreEval) => number) => ev.reduce((a, e) => a + f(e), 0);
      const truth = tot((e) => e.notes.truth);
      const xmls = runs.map((x) => x.xml).filter((x): x is XmlCheck => !!x);
      const vrv = runs.map((x) => x.verovio).filter((x): x is VerovioCheck => !!x);
      return [
        rung,
        `${ev.length}/${runs.length}`,
        c((e) => e.allOk),
        c((e) => e.tempo.ok),
        c((e) => e.tempo.mainCls === 'exact'),
        c((e) => e.tempo.okModulo2),
        c((e) => e.meter.ok),
        c((e) => e.key.ok),
        c((e) => e.key.modeOk),
        c((e) => e.pickup.ok),
        pct(ratio(tot((e) => e.notes.positionOk), truth)),
        pct(ratio(tot((e) => e.notes.inBarOk), truth)),
        pct(ratio(tot((e) => e.notes.durationOk), truth)),
        pct(ratio(tot((e) => e.notes.ioiOk), tot((e) => e.notes.ioiTotal))),
        pct(ratio(tot((e) => e.notes.staffOk), truth)),
        pct(ratio(tot((e) => e.notes.spellingOk), truth)),
        xmls.length ? `${xmls.filter((x) => x.valid).length}/${xmls.length}` : '-',
        vrv.length ? `${vrv.filter((v) => v.ok && !v.warnings.length).length}/${vrv.length}` : '-',
        num(runs.reduce((a, x) => a + x.ms, 0) / Math.max(1, runs.length), 0),
      ];
    }),
  );
  const focus = s.rungs.includes('fps30-all') ? ['clean', 'fps30-all'] : s.rungs.slice(0, 1);
  for (const rung of focus) {
    md += `\n### Per piece, rung ${rung}\n\n`;
    md += table(
      ['piece', 'status', 'tempo est / true', 'tempo changes', 'metre', 'key', 'pickup', 'bar+pos %', 'in-bar %', 'dur %', 'staff %', 'spell %', 'regime', 'quant err ms'],
      s.runs
        .filter((x) => x.rung === rung)
        .map((x) => {
          const e = x.eval;
          const n = e?.notes;
          return [
            x.piece,
            status(x),
            e ? tempoCell(e) : '-',
            e ? (e.tempoChanges ? `${e.tempoChanges} (main ${num(e.tempo.main)})` : '0') : '-',
            e ? `${e.meter.est}${e.meter.ok ? '' : ` (true ${e.meter.truth})`}` : '-',
            e ? `${e.key.est} ${e.key.estMode}${e.key.ok && e.key.modeOk ? '' : ` (true ${e.key.truth} ${e.key.truthMode})`}` : '-',
            e ? `${num(e.pickup.est, 2)}${e.pickup.ok ? '' : ` (true ${num(e.pickup.truth, 2)})`}` : '-',
            n ? pct(ratio(n.positionOk, n.truth)) : '-',
            n ? pct(ratio(n.inBarOk, n.truth)) : '-',
            n ? pct(ratio(n.durationOk, n.truth)) : '-',
            n ? pct(ratio(n.staffOk, n.truth)) : '-',
            n ? pct(ratio(n.spellingOk, n.truth)) : '-',
            e?.regime ?? '-',
            num(e?.quantizeErrorMs),
          ];
        }),
    );
  }
  return md + '\n';
}

function realBlock(s: RealSection | undefined, title: string): string {
  if (!s) return '';
  const srcs = Object.values(s.sources);
  let md = `## ${title}\n\n`;
  md += table(
    ['source', 'video', 'vision', 'notes', 'span s', 'notes/s', 'pitch range', 'hands L/R/none', 'keys', 'speed px/s', 'scheme', 'frames/s', 'push p95 ms', 'score', 'key', 'tempo', 'metre', 'MusicXML'],
    srcs.map((x) => {
      const n = x.vision.notes;
      const t = x.vision.timeline;
      const sm = x.score.summary;
      return [
        x.name,
        `${x.video.width}x${x.video.height} ${num(x.video.fps, 2)} fps`,
        status(x.vision) + (x.vision.reused ? ' (cached)' : ''),
        n ? String(n.notes) : '-',
        n ? `${num(n.span[0])}-${num(n.span[1])}` : '-',
        num(n?.notesPerSecond, 2),
        n ? `${midiName(n.pitchRange[0])}-${midiName(n.pitchRange[1])}` : '-',
        n ? `${n.hands.L}/${n.hands.R}/${n.hands.none}` : '-',
        x.vision.calibration ? `${x.vision.calibration.keys} (${midiName(x.vision.calibration.lowest)}-${midiName(x.vision.calibration.highest)})` : '-',
        num(t?.speed),
        t?.colorScheme ?? '-',
        num(x.vision.stats?.fps, 0),
        num(x.vision.stats?.pushMs.p95, 2),
        status(x.score),
        sm ? `${sm.keyFifths} ${sm.mode}${x.score.keyOk ? '' : ' (expected 6)'}` : '-',
        sm ? `${num(sm.tempo)} (${x.score.tempoClass})` : '-',
        sm ? sm.timeSignature.join('/') : '-',
        xmlCell(x.score.xml, x.score.verovio),
      ];
    }),
  );
  if (s.pairs.length) {
    md += '\n### Cross-source agreement (same arrangement, two uploads)\n\n';
    md += table(
      ['ref', 'est', 'status', 'rate a', 'offset b s', 'fit pairs', 'residual med / p95 ms', 'notes ref / est', 'F1 50 ms', 'F1 1 frame', 'P', 'R', 'hand agreement', 'oct', 'semi'],
      s.pairs.map((p) => [
        p.ref,
        p.est,
        p.status === 'ok' ? 'ok' : `${p.status}${p.note ? `: ${p.note}` : ''}`,
        num(p.alignment?.a, 5),
        num(p.alignment?.b, 3),
        p.alignment ? String(p.alignment.pairs) : '-',
        p.alignment ? `${num(p.alignment.residualMs.median)} / ${num(p.alignment.residualMs.p95)}` : '-',
        p.refNotes !== undefined ? `${p.refNotes} / ${p.estNotes}` : '-',
        num(p.f1, 3),
        num(p.f1Frame, 3),
        num(p.precision, 3),
        num(p.recall, 3),
        p.handAgreement === undefined ? '-' : `${pct(p.handAgreement)} %`,
        p.octaveErrors === undefined ? '-' : String(p.octaveErrors),
        p.semitoneErrors === undefined ? '-' : String(p.semitoneErrors),
      ]),
    );
    for (const p of s.pairs.filter((x) => x.unmatched)) {
      const side = (name: string, u: UnmatchedSide, other: string) =>
        `${name} ${u.count}, of which ${u.insideOther} start inside a same-pitch note of ${other} (flags: ${Object.entries(u.flags).map(([k, v]) => `${k} ${v}`).join(', ') || '-'})`;
      const u = p.unmatched as NonNullable<RealPair['unmatched']>;
      md += `\nUnmatched: ${side(p.ref, u.ref, p.est)}; ${side(p.est, u.est, p.ref)}. A note that starts inside a note of the other upload is a split/merge disagreement, not a missed or invented note.\n`;
      const st = p.shiftSteps;
      if (st) md += `\nTimeline after the alignment, per 30 s: ${st.breakAt === null ? 'no step' : `step of ${num(st.step, 2)} s from ${st.breakAt} s`} (${st.windows.map((w) => `${w.t0}s ${num(w.shift * 1000, 0)} ms`).join(', ')}).\n`;
    }
    for (const p of s.pairs.filter((x) => x.unmatchedByTime?.length)) {
      const bad = (p.unmatchedByTime ?? []).filter((w) => w.ref + w.est > 0).sort((a, b) => b.ref + b.est - (a.ref + a.est)).slice(0, 8);
      if (bad.length) md += `\nWorst 10 s windows (${p.ref} unmatched / ${p.est} unmatched): ${bad.map((w) => `${w.t0}s ${w.ref}/${w.est}`).join(', ')}\n`;
    }
  }
  return md + '\n';
}

function errorsBlock(r: Report): string {
  const items: string[] = [];
  for (const c of Object.values(r.corpus?.cases ?? {})) {
    for (const [stage, o] of [['vision', c.vision], ['score', c.score]] as const) if (o.error) items.push(`- ${c.set ?? 'corpus'} ${c.name} ${stage}: ${o.error.status} at ${o.error.stage}: ${o.error.message}${o.error.at ? ` (${o.error.at})` : ''}`);
  }
  const seen = new Set<string>();
  for (const x of r.notation?.runs ?? []) {
    if (!x.error) continue;
    const key = `${x.error.stage}:${x.error.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(`- notation ${x.piece}/${x.rung} (first of its kind): ${x.error.status} at ${x.error.stage}: ${x.error.message}${x.error.at ? ` (${x.error.at})` : ''}`);
  }
  for (const c of Object.values(r.corpus?.cases ?? {})) {
    for (const [v, a] of Object.entries(c.audio ?? {})) if (a.fused?.error) items.push(`- ${c.set ?? 'corpus'} ${c.name} fuseWithAudio (${v}): ${a.fused.error.status}: ${a.fused.error.message}${a.fused.error.at ? ` (${a.fused.error.at})` : ''}`);
  }
  for (const [label, s] of [['real', r.real], ['real, web default path,', r.realLearned]] as const) {
    for (const x of Object.values(s?.sources ?? {})) {
      for (const [stage, o] of [['vision', x.vision], ['score', x.score], ['fuseWithAudio', x.audio?.fused]] as const) if (o?.error) items.push(`- ${label} ${x.name} ${stage}: ${o.error.status} at ${o.error.stage}: ${o.error.message}${o.error.at ? ` (${o.error.at})` : ''}`);
    }
  }
  return items.length ? `## Stage errors\n\n${items.join('\n')}\n\n` : '';
}

function audioBlock(r: Report): string {
  const cases = Object.values(r.corpus?.cases ?? {}).filter((c) => c.audio && Object.keys(c.audio).length);
  const secs = ([['classical path', r.real], ['web default path', r.realLearned]] as const).filter(([, s]) => Object.values(s?.sources ?? {}).some((x) => x.audio));
  if (!cases.length && !secs.length) return '';
  let md = '## Audio: Transkun transcription of the sound\n\n';
  md +=
    'Transkun V2 (tools/eval/audio.ts; engine py = tools/eval/transkun_ref.py, ts = the app\'s decoder in src/core/audio/transkun on onnxruntime-node), cached per audio file. ' +
    'Corpus sound is rendered from each case\'s truth with the FluidR3 samples (tools/synth/audio.py; fluid = dry and lossless, hall = reverb then AAC 128 kb/s) on the video clock, so "alone" is the transcription against the truth at offset 0; ' +
    'the estimated offset is the transcription\'s own onset bias. Real uploads: each upload\'s own sound against its own vision notes of that run, after the estimated A/V offset. ' +
    '"fused" is fuseWithAudio(vision, transcription) (src/core/audio/fuse.ts) scored like the vision rows. ' +
    'A derived run (such as corpus-learned) hears the same sound as its parent run, so it is listed only where its numbers differ.\n\n';
  if (cases.length) {
    const order = corpusSets(r).map(([s]) => s);
    const sameAsParent = (c: CorpusCaseReport, v: string, a: CorpusAudioReport) => {
      const parent = parentSet(c.set);
      return !!parent && !a.fused && JSON.stringify(a.alone) === JSON.stringify(r.corpus?.cases[`${parent}/${c.name}`]?.audio?.[v]?.alone);
    };
    const rows = [...cases]
      .sort((a, b) => order.indexOf(a.set) - order.indexOf(b.set))
      .flatMap((c) =>
        Object.entries(c.audio ?? {}).filter(([v, a]) => !sameAsParent(c, v, a)).map(([v, a]) => {
          const n = a.alone;
          const f = a.fused?.notes;
          return [
            c.set,
            c.name,
            v,
            a.status === 'ok' ? (a.engine ?? '-') : `${a.status}${a.note ? `: ${a.note}` : ''}`,
            n ? String(n.est) : '-',
            num(n?.f1, 3),
            num(n?.precision, 3),
            num(n?.recall, 3),
            n ? `${num(n.onsetMedMs)} / ${num(n.onsetP95Ms)}` : '-',
            num(n?.estimatedOffsetMs),
            n?.repeated.count ? `${n.repeated.matched}/${n.repeated.count}` : '-',
            num(f?.f1, 3),
            f?.repeated.count ? `${f.repeated.matched}/${f.repeated.count}` : '-',
            a.fused?.check ? String(a.fused.check.splits) : '-',
            a.fused?.check ? yes(a.fused.check.used) : a.fused?.error ? 'error' : '-',
          ];
        }),
      );
    md += `### Corpus\n\n${table(['run', 'case', 'sound', 'engine', 'notes', 'F1', 'P', 'R', 'onset med / p95 ms', 'est. offset ms', 'repeats', 'fused F1', 'fused repeats', 'splits', 'audio used'], rows)}\n`;
    if (!cases.some((c) => Object.values(c.audio ?? {}).some((a) => a.fused))) md += 'No fused results in this run.\n\n';
  }
  if (secs.length) {
    const rows = secs.flatMap(([label, s]) =>
      Object.values(s?.sources ?? {}).map((x) => {
        const a = x.audio;
        const n = a?.alone;
        const k = a?.fused?.check;
        return [label, x.name, a?.status === 'ok' ? (a.engine ?? '-') : a ? `${a.status}${a.note ? `: ${a.note}` : ''}` : '-', num(n?.appliedOffsetMs), num(n?.f1, 3), num(n?.precision, 3), num(n?.recall, 3), num(n?.onsetMedMs), k ? `${k.matched} / ${k.visualOnly} / ${k.audioOnly} / ${k.splits}${k.used ? '' : ' (not used)'}` : '-'];
      }),
    );
    md += `### Real uploads\n\n${table(['run', 'source', 'engine', 'A/V offset ms', 'F1 vs own vision', 'P', 'R', 'onset med ms', 'fused: matched / vision only / audio only / splits'], rows)}\n`;
    for (const [label, s] of secs) if (s?.audio?.fuse) md += `${label}: ${s.audio.fuse}.\n`;
    const b = r.real?.audio?.benchmark;
    if (b) md += `\nRe-strike benchmark (${b.labels}): Transkun (${b.engine}) on the ${b.source} sound has an onset of the pitch within ${num(b.tolMs, 0)} ms at ${b.hits} of ${b.positives} re-strikes that upload's vision merged, and at ${b.falseAlarms} of ${b.negatives} other onsets inside held notes (A/V offset ${num(b.offsetMs)} ms).\n`;
    md += '\n';
  }
  return md;
}

export function renderMarkdown(r: Report): string {
  let md = `# keyfall eval report\n\nGenerated ${r.generated} at ${r.commit}. Produced by tools/eval (corpus.ts, notation.ts, real.ts, audio.ts); numbers come from latest.json.\n\n`;
  const acc = acceptance(r);
  if (acc.length) md += `## Acceptance\n\n${table(['criterion', 'target', 'measured', 'pass'], acc.map((a) => [a.criterion, a.target, a.measured, a.pass === undefined ? 'n/a' : a.pass ? 'PASS' : 'FAIL']))}\n`;
  md += stagesBlock(r);
  for (const [set, cs] of corpusSets(r)) if (!isDerived(set)) md += corpusBlock(set, cs);
  md += derivedBlock(r);
  md += notationBlock(r);
  md += realBlock(r.real, 'Real videos (no ground truth)');
  md += realBlock(r.realLearned, 'Real videos, web default path (learned segmenter, hybrid re-strikes)');
  md += audioBlock(r);
  md += errorsBlock(r);
  return md;
}
