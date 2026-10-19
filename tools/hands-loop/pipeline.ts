import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import type { CreateSession, Hand, NoteInput, RollSegmenter, ScoreDraft, ScoreSource, VisionResult } from '../../src/core/contracts.ts';
import { importScore } from '../../src/core/import/index.ts';
import { prepareScore } from '../../src/core/notation/index.ts';
import { splitStaves } from '../../src/core/notation/pitch/index.ts';
import { loadHandsModel, predictHands, type HandsModel } from '../../src/core/notation/pitch/ml/hands.ts';
import { DEFAULT_STAFF_PARAMS } from '../../src/core/notation/pitch/staff.ts';
import { analyzeRhythm } from '../../src/core/notation/rhythm/index.ts';
import { createSession } from '../../src/core/vision/session.ts';
import { decodeFrames, probe } from '../eval/ffmpeg.ts';
import { evaluateNotes, type EvalNote, type Pair } from '../eval/metrics.ts';
import { codeHashes } from '../eval/report.ts';
import { loadLearnedSegmenter, runSession, type SessionStats } from '../eval/session-run.ts';
import { evaluateVisionNotes, type NotesReport } from '../eval/vision-eval.ts';
import { CLASS_NAMES, classify, type ClassName, type NoteFlags, type TruthNote } from './classes.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');

type Finish = 'classical' | 'learned';

interface TruthRec extends TruthNote {
  id: number;
  velocity: number;
  tick?: number;
  beat?: number;
}

interface PieceInfo {
  id: string;
  composer: string;
  title: string;
  group: string;
  notes: string;
  count: number;
  L: number;
  R: number;
  seconds: number;
  timeSignature: [number, number] | null;
  tempos: number[];
}

interface ManifestVideo {
  id: string;
  variant: string;
  video: string;
  truth: string;
  style: string;
  fps: number;
  width: number;
  height: number;
  seconds: number;
  bytes: number;
}

type ClassKey = ClassName | 'none';
const CLASS_KEYS: ClassKey[] = [...CLASS_NAMES, 'none'];

interface ClassScore {
  truth: number;
  n: number;
  correct: number;
  accuracy: number | null;
}

interface HandError {
  id: number;
  pitch: number;
  name: string;
  bar: number | null;
  beat: number | null;
  onset: number;
  truth: Hand;
  got: Hand;
  classes: ClassName[];
}

interface HandScore {
  matched: number;
  staffed: number;
  correct: number;
  accuracy: number;
  strict: number;
  perHand: Record<Hand, { n: number; correct: number }>;
  classes: Record<ClassKey, ClassScore>;
  staffSource: string;
  regime: string;
  timeSignature: string;
  tempo: number;
  warnings: string[];
  worstBars: { bar: number; errors: number; notes: number; detail: string[] }[];
  errors: HandError[];
}

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const noteName = (p: number) => `${NAMES[p % 12]}${Math.floor(p / 12) - 1}`;
const pct = (x: number | null | undefined) => (x === null || x === undefined ? '-' : (100 * x).toFixed(1));

function scoreHands(truth: TruthRec[], flags: NoteFlags[], pairs: Pair[], draft: ScoreDraft): HandScore {
  const staffOf = new Map<number, 1 | 2>();
  for (const n of draft.notes) staffOf.set(n.id, n.staff);
  const classes = {} as Record<ClassKey, ClassScore>;
  for (const c of CLASS_KEYS) classes[c] = { truth: 0, n: 0, correct: 0, accuracy: null };
  const classesOf = (i: number): ClassKey[] => {
    const cs = CLASS_NAMES.filter((c) => flags[i][c]);
    return cs.length ? cs : ['none'];
  };
  truth.forEach((_, i) => classesOf(i).forEach((c) => classes[c].truth++));
  const perHand: Record<Hand, { n: number; correct: number }> = { L: { n: 0, correct: 0 }, R: { n: 0, correct: 0 } };
  const errors: HandError[] = [];
  let staffed = 0;
  let correct = 0;
  for (const [i, j] of pairs) {
    const staff = staffOf.get(j);
    if (!staff) continue;
    staffed++;
    const got: Hand = staff === 1 ? 'R' : 'L';
    const t = truth[i];
    const ok = got === t.hand;
    perHand[t.hand].n++;
    for (const c of classesOf(i)) classes[c].n++;
    if (ok) {
      correct++;
      perHand[t.hand].correct++;
      for (const c of classesOf(i)) classes[c].correct++;
    } else {
      errors.push({ id: t.id, pitch: t.pitch, name: noteName(t.pitch), bar: t.bar ?? null, beat: t.beat ?? null, onset: t.onset, truth: t.hand, got, classes: CLASS_NAMES.filter((c) => flags[i][c]) });
    }
  }
  for (const c of CLASS_KEYS) classes[c].accuracy = classes[c].n ? classes[c].correct / classes[c].n : null;
  const byBar = new Map<number, { errors: HandError[]; notes: number }>();
  for (const t of truth) {
    const b = t.bar ?? -1;
    const e = byBar.get(b) ?? { errors: [], notes: 0 };
    e.notes++;
    byBar.set(b, e);
  }
  for (const e of errors) byBar.get(e.bar ?? -1)!.errors.push(e);
  const worstBars = [...byBar.entries()]
    .filter(([, v]) => v.errors.length)
    .sort((a, b) => b[1].errors.length - a[1].errors.length || a[0] - b[0])
    .slice(0, 6)
    .map(([bar, v]) => ({
      bar,
      errors: v.errors.length,
      notes: v.notes,
      detail: v.errors.sort((a, b) => a.onset - b.onset).map((e) => `${e.name} beat ${e.beat ?? '?'} ${e.truth}>${e.got}${e.classes.length ? ' [' + e.classes.join(',') + ']' : ''}`),
    }));
  const r = draft.rhythm;
  return {
    matched: pairs.length,
    staffed,
    correct,
    accuracy: staffed ? correct / staffed : 0,
    strict: truth.length ? correct / truth.length : 0,
    perHand,
    classes,
    staffSource: draft.staffSource,
    regime: r.regime,
    timeSignature: r.timeSignature.join('/'),
    tempo: Math.round((r.tempos[0]?.bpm ?? 0) * 10) / 10,
    warnings: draft.warnings,
    worstBars,
    errors: errors.sort((a, b) => a.onset - b.onset),
  };
}

const stripHands = (notes: { pitch: number; onset: number; offset: number; velocity?: number | null }[]): NoteInput[] =>
  notes.map((n) => ({ pitch: n.pitch, onset: n.onset, offset: n.offset, velocity: n.velocity ?? null, hand: null }));

let handsModel: HandsModel | null = null;

async function loadPrior(modelPath: string): Promise<void> {
  const dist = path.dirname(createRequire(import.meta.url).resolve('onnxruntime-web/wasm'));
  handsModel = await loadHandsModel({ modelUrl: '', wasmBase: pathToFileURL(path.join(dist, '/')).href, modelBytes: fs.readFileSync(path.resolve(root, modelPath)), threads: 1 });
}

async function draftOf(source: ScoreSource, title: string): Promise<ScoreDraft> {
  if (!handsModel) return prepareScore(source, { title });
  const opts = { title };
  const rhythm = source.rhythm ?? analyzeRhythm(source.notes, opts);
  // 30 ms on detected notes, a trusted grid is exact
  const prior = await predictHands(handsModel, source.notes, { chordTolerance: source.rhythm ? 0 : 0.03 });
  const split = splitStaves(rhythm, opts, undefined, prior);
  return { opts, source, rhythm, notes: split.notes, staffSource: split.source, warnings: [...rhythm.warnings, ...split.warnings] };
}

function loadTruth(file: string): TruthRec[] {
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  return (j.notes as Record<string, unknown>[]).map((n, i) => ({
    id: (n.id as number) ?? i,
    pitch: n.pitch as number,
    onset: n.onset as number,
    offset: n.offset as number,
    hand: n.hand === 'L' ? 'L' : 'R',
    velocity: (n.velocity as number) ?? 80,
    tick: n.tick as number | undefined,
    bar: n.bar as number | undefined,
    beat: n.beat as number | undefined,
  }));
}

interface MidiResult {
  id: string;
  seconds: HandScore;
  grid: HandScore | null;
  scoreMs: { seconds: number; grid: number };
}

async function runMidi(p: PieceInfo, mediaDir: string, midiDir: string): Promise<MidiResult> {
  const truth = loadTruth(path.join(mediaDir, p.notes));
  const { flags } = classify(truth);
  const identity: Pair[] = truth.map((_, i) => [i, i]);
  let t0 = performance.now();
  const draftSeconds = await draftOf({ notes: stripHands(truth) }, p.id);
  const msSeconds = performance.now() - t0;
  const seconds = scoreHands(truth, flags, identity, draftSeconds);
  let grid: HandScore | null = null;
  let msGrid = 0;
  const mid = path.join(midiDir, `${p.id}.mid`);
  if (fs.existsSync(mid)) {
    const imported = importScore(new Uint8Array(fs.readFileSync(mid)), `${p.id}.mid`);
    const src = imported.source;
    if (src.rhythm && src.notes.length === truth.length) {
      t0 = performance.now();
      const draftGrid = await draftOf({ notes: stripHands(src.notes), rhythm: { ...src.rhythm, notes: src.rhythm.notes.map((n) => ({ ...n, hand: null })) } }, p.id);
      msGrid = performance.now() - t0;
      grid = scoreHands(truth, flags, identity, draftGrid);
    }
  }
  return { id: p.id, seconds, grid, scoreMs: { seconds: Math.round(msSeconds), grid: Math.round(msGrid) } };
}

interface Detection {
  ref: number;
  est: number;
  matched: number;
  precision: number;
  recall: number;
  f1: number;
  onsetMedMs: number;
  onsetP95Ms: number;
  shift: number;
  colorScheme: string;
  clusters: number;
  speed: number;
  calibration: { lowest: number; highest: number; whiteWidth: number; hitY: number; source: string };
  warnings: string[];
  f1Frame: number;
  falsePositives: NotesReport['falsePositives'];
  misses: NotesReport['misses'];
  octaveErrors: number;
  worstKeys: NotesReport['worstKeys'];
  flags: NotesReport['flags'];
}

interface VideoResult {
  id: string;
  variant: string;
  finish: Finish;
  video: string;
  error: string | null;
  detection: Detection | null;
  hands: HandScore | null;
  timing: { wallSeconds: number; fps: number; finishSeconds: number; scoreMs: number; cached: boolean };
}

interface CachedRun {
  size: number;
  savedAt: string;
  finish: Finish;
  stats: SessionStats;
  error: string | null;
  result: VisionResult | null;
}

export function cachedRun(cacheDir: string, video: string, finish: Finish): CachedRun | null {
  const file = path.join(cacheDir, `${video}${finish === 'learned' ? '.learned' : ''}.json`);
  return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8')) as CachedRun) : null;
}

async function runVideo(v: ManifestVideo, mediaDir: string, cacheDir: string, fresh: boolean, finish: Finish, segmenter: RollSegmenter | null): Promise<VideoResult> {
  const videoPath = path.join(mediaDir, v.video);
  const cacheFile = path.join(cacheDir, `${v.video}${finish === 'learned' ? '.learned' : ''}.json`);
  const size = fs.statSync(videoPath).size;
  let run = fresh ? null : cachedRun(cacheDir, v.video, finish);
  if (run && run.size !== size) run = null;
  let cached = true;
  if (!run) {
    cached = false;
    const info = probe(videoPath);
    const frames = decodeFrames(videoPath, { format: 'i420', info, threads: 2 });
    const r = await runSession(frames, info, { create: createSession as CreateSession, ...(segmenter ? { segmenter } : {}) });
    run = { size, savedAt: new Date().toISOString(), finish, stats: r.stats, error: r.error ? `${r.error.stage}: ${r.error.message}` : null, result: r.result };
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(cacheFile, JSON.stringify(run));
  }
  const timing = { wallSeconds: run.stats.wallSeconds, fps: run.stats.fps, finishSeconds: run.stats.finishSeconds, scoreMs: 0, cached };
  if (!run.result) return { id: v.id, variant: v.variant, finish, video: v.video, error: run.error ?? 'no result', detection: null, hands: null, timing };
  const result = run.result;
  const detectedFile = v.video.replace(/\.mp4$/, finish === 'learned' ? '.detected-learned.json' : '.detected.json');
  fs.writeFileSync(path.join(mediaDir, detectedFile), JSON.stringify({ video: v.video, finish, colorScheme: result.colorScheme, speed: result.speed, calibration: result.calibration, warnings: result.warnings, notes: result.notes }));
  const truth = loadTruth(path.join(mediaDir, v.truth));
  const { flags } = classify(truth);
  const est = stripHands(result.notes).map((n, j) => ({ ...n, onsetSigma: result.notes[j].onsetSigma, confidence: result.notes[j].confidence }));
  const t0 = performance.now();
  const draft = await draftOf({ notes: est }, v.id);
  timing.scoreMs = Math.round(performance.now() - t0);
  const ev = evaluateNotes(truth as EvalNote[], est, { onsetTol: 0.05, alignShift: true, shiftRange: 1.0 });
  const m = ev.metrics;
  const c = result.calibration;
  const vr = evaluateVisionNotes(truth as EvalNote[], result.notes, v.fps).report;
  const detection: Detection = {
    ref: m.ref,
    est: m.est,
    matched: m.matched,
    precision: m.precision,
    recall: m.recall,
    f1: m.f1,
    onsetMedMs: m.onsetErrMedianMs,
    onsetP95Ms: m.onsetErrP95Ms,
    shift: m.timeShift,
    colorScheme: result.colorScheme,
    clusters: result.clusters.length,
    speed: result.speed,
    calibration: { lowest: c.lowest, highest: c.highest, whiteWidth: c.whiteWidth, hitY: c.hitY, source: c.source },
    warnings: result.warnings.slice(0, 10),
    f1Frame: vr.f1Frame,
    falsePositives: vr.falsePositives,
    misses: vr.misses,
    octaveErrors: vr.octaveErrors,
    worstKeys: vr.worstKeys,
    flags: vr.flags,
  };
  return { id: v.id, variant: v.variant, finish, video: v.video, error: null, detection, hands: scoreHands(truth, flags, ev.pairs, draft), timing };
}

function aggregate(scores: HandScore[]): { pieces: number; staffed: number; correct: number; accuracy: number | null; classes: Record<ClassKey, ClassScore> } {
  const classes = {} as Record<ClassKey, ClassScore>;
  for (const c of CLASS_KEYS) classes[c] = { truth: 0, n: 0, correct: 0, accuracy: null };
  let staffed = 0;
  let correct = 0;
  for (const s of scores) {
    staffed += s.staffed;
    correct += s.correct;
    for (const c of CLASS_KEYS) {
      classes[c].truth += s.classes[c].truth;
      classes[c].n += s.classes[c].n;
      classes[c].correct += s.classes[c].correct;
    }
  }
  for (const c of CLASS_KEYS) classes[c].accuracy = classes[c].n ? classes[c].correct / classes[c].n : null;
  return { pieces: scores.length, staffed, correct, accuracy: staffed ? correct / staffed : null, classes };
}

function table(header: string[], rows: string[][]): string {
  return [`| ${header.join(' | ')} |`, `|${header.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');
}

function codeState() {
  const git = (args: string[]) => (spawnSync('git', args, { cwd: root, encoding: 'utf8' }).stdout ?? '').trim();
  const sha = (rel: string) => createHash('sha1').update(fs.readFileSync(path.join(root, rel))).digest('hex').slice(0, 10);
  return {
    at: new Date().toISOString(),
    commit: git(['rev-parse', '--short', 'HEAD']),
    dirty: git(['status', '--porcelain', 'src/core']).split('\n').filter(Boolean).map((l) => l.slice(3)),
    staffSha: sha('src/core/notation/pitch/staff.ts'),
    staffParams: DEFAULT_STAFF_PARAMS,
    hashes: codeHashes(),
  };
}

async function main() {
  const { values } = parseArgs({
    options: {
      only: { type: 'string' },
      variants: { type: 'string', default: 'main,hz60,nolit' },
      finish: { type: 'string', default: 'both' },
      'no-video': { type: 'boolean', default: false },
      'no-midi': { type: 'boolean', default: false },
      fresh: { type: 'boolean', default: false },
      'ml-prior': { type: 'string' },
      tag: { type: 'string' },
      media: { type: 'string', default: 'tests/media/hands' },
      midi: { type: 'string', default: '_scratch/hands-loop/data/mutopia' },
      out: { type: 'string', default: '_scratch/hands-loop/results' },
    },
  });
  const mediaDir = path.resolve(root, values.media!);
  const midiDir = path.resolve(root, values.midi!);
  const outDir = path.resolve(root, values.out!);
  fs.mkdirSync(outDir, { recursive: true });
  const only = values.only ? new Set(values.only.split(',')) : null;
  const variants = new Set(values.variants!.split(','));
  const finishes: Finish[] = values.finish === 'both' ? ['classical', 'learned'] : [values.finish as Finish];
  const pieces = (JSON.parse(fs.readFileSync(path.join(mediaDir, 'pieces.json'), 'utf8')).pieces as PieceInfo[]).filter((p) => !only || only.has(p.id));
  const manifestFile = path.join(mediaDir, 'manifest.json');
  const videos = (fs.existsSync(manifestFile) ? (JSON.parse(fs.readFileSync(manifestFile, 'utf8')).videos as ManifestVideo[]) : []).filter((v) => variants.has(v.variant) && (!only || only.has(v.id)));
  const byId = new Map(pieces.map((p) => [p.id, p]));
  const modelPath = values['ml-prior'] === undefined ? null : values['ml-prior'] || 'public/vendor/keyfall-ml/hands-v1.onnx';
  const modelBytes = modelPath ? fs.readFileSync(path.resolve(root, modelPath)) : null;
  const state = {
    ...codeState(),
    mlPrior: modelPath,
    mlPriorFile: modelBytes ? { bytes: modelBytes.length, sha: createHash('sha1').update(modelBytes).digest('hex').slice(0, 10), mtime: fs.statSync(path.resolve(root, modelPath!)).mtime.toISOString() } : null,
  };
  if (modelPath) await loadPrior(modelPath);
  console.log(`code: commit ${state.commit}, dirty ${state.dirty.length ? state.dirty.join(' ') : 'none'}, staff.ts ${state.staffSha} label ${state.staffParams.label}, vision ${state.hashes.vision}${handsModel ? `, ml prior ${state.mlPrior || 'hands-v1'}` : ''}`);

  const midi: MidiResult[] = [];
  if (!values['no-midi']) {
    for (const p of pieces) {
      const r = await runMidi(p, mediaDir, midiDir);
      midi.push(r);
      console.log(`${p.id} midi: seconds ${pct(r.seconds.accuracy)}% (${r.seconds.timeSignature} ${r.seconds.tempo} bpm, ${r.seconds.regime})${r.grid ? ` grid ${pct(r.grid.accuracy)}%` : ''}`);
    }
  }
  const video: VideoResult[] = [];
  if (!values['no-video']) {
    const segmenter = finishes.includes('learned') ? await loadLearnedSegmenter() : null;
    for (const finish of finishes) {
      for (const v of videos) {
        if (!byId.has(v.id)) continue;
        const r = await runVideo(v, mediaDir, path.join(outDir, 'vision'), values.fresh!, finish, finish === 'learned' ? segmenter : null);
        video.push(r);
        fs.writeFileSync(path.join(outDir, `${v.video}.${finish}.json`), JSON.stringify(r, null, 1));
        if (r.error) console.log(`${v.video} ${finish}: ERROR ${r.error}`);
        else {
          const d = r.detection!;
          const h = r.hands!;
          console.log(`${v.video} ${finish}: F1 ${d.f1.toFixed(3)} (${d.matched}/${d.ref} ref, ${d.est} est, onset ${d.onsetMedMs.toFixed(1)} ms, shift ${(1000 * d.shift).toFixed(0)} ms, ${d.colorScheme}) hands ${pct(h.accuracy)}% (${h.correct}/${h.staffed}, ${h.timeSignature} ${h.tempo} bpm) ${r.timing.cached ? 'cached' : `${r.timing.wallSeconds.toFixed(0)} s (${r.timing.fps.toFixed(1)} fps)`}`);
        }
      }
    }
  }

  const lines: string[] = [];
  const priorNote = state.mlPriorFile ? `${state.mlPrior} (${state.mlPriorFile.bytes} bytes, sha ${state.mlPriorFile.sha}, ${state.mlPriorFile.mtime})` : 'off';
  lines.push(`Code: commit ${state.commit}; dirty in src/core: ${state.dirty.length ? state.dirty.join(', ') : 'none'}; staff.ts sha ${state.staffSha}, label cost ${state.staffParams.label}; vision hash ${state.hashes.vision}; ml prior ${priorNote}; run ${state.at}.`, '');
  const groups = [...new Set(pieces.map((p) => p.group))];
  const vidOf = (id: string, variant: string, finish: Finish) => video.find((v) => v.id === id && v.variant === variant && v.finish === finish && !v.error);
  const midiOf = (id: string) => midi.find((m) => m.id === id);
  const rows = pieces.map((p) => {
    const c = vidOf(p.id, 'main', 'classical');
    const l = vidOf(p.id, 'main', 'learned');
    const m = midiOf(p.id);
    return [
      p.id,
      p.group,
      String(p.count),
      p.seconds.toFixed(0),
      c ? c.detection!.f1.toFixed(3) : '-',
      l ? l.detection!.f1.toFixed(3) : '-',
      c ? pct(c.hands!.accuracy) : '-',
      l ? pct(l.hands!.accuracy) : '-',
      m ? pct(m.seconds.accuracy) : '-',
      m?.grid ? pct(m.grid.accuracy) : '-',
      c ? (c.timing.cached ? 'cached' : c.timing.wallSeconds.toFixed(0)) : '-',
    ];
  });
  lines.push('## Per piece (main variant: artwork-mono 1080p30)', '', table(['piece', 'group', 'notes', 's', 'F1 classical', 'F1 learned', 'hands classical %', 'hands learned %', 'hands midi-seconds %', 'hands midi-grid %', 'vision s'], rows), '');
  interface PathDef {
    name: string;
    of: (id: string) => HandScore | null;
  }
  const paths: PathDef[] = [];
  for (const variant of ['main', 'hz60', 'nolit']) {
    for (const finish of finishes) {
      if (video.some((v) => v.variant === variant && v.finish === finish && v.hands)) paths.push({ name: `video ${variant} ${finish}`, of: (id) => vidOf(id, variant, finish)?.hands ?? null });
    }
  }
  if (midi.length) {
    paths.push({ name: 'midi seconds', of: (id) => midiOf(id)?.seconds ?? null });
    paths.push({ name: 'midi grid', of: (id) => midiOf(id)?.grid ?? null });
  }
  const scoresOf = (p: PathDef, ids: string[]) => ids.map((id) => p.of(id)).filter((s): s is HandScore => !!s);
  const allIds = pieces.map((p) => p.id);
  lines.push('## Overall and per class (accuracy % over matched notes; n = matched notes in the class)', '');
  lines.push(
    table(
      ['path', 'pieces', 'staffed', 'all', ...CLASS_KEYS],
      paths.map((p) => {
        const a = aggregate(scoresOf(p, allIds));
        return [p.name, String(a.pieces), String(a.staffed), pct(a.accuracy), ...CLASS_KEYS.map((c) => `${pct(a.classes[c].accuracy)} (n ${a.classes[c].n})`)];
      }),
    ),
    '',
  );
  const videoIds = allIds.filter((id) => paths.every((p) => p.of(id)));
  if (videoIds.length && videoIds.length < allIds.length) {
    lines.push(`## Same ${videoIds.length} pieces on every path`, '');
    lines.push(
      table(
        ['path', 'staffed', 'all', ...CLASS_KEYS],
        paths.map((p) => {
          const a = aggregate(scoresOf(p, videoIds));
          return [p.name, String(a.staffed), pct(a.accuracy), ...CLASS_KEYS.map((c) => `${pct(a.classes[c].accuracy)} (n ${a.classes[c].n})`)];
        }),
      ),
      '',
    );
  }
  lines.push('## Per group', '');
  lines.push(
    table(
      ['group', 'pieces', ...paths.map((p) => p.name)],
      groups.map((g) => {
        const ids = pieces.filter((p) => p.group === g).map((p) => p.id);
        return [g, String(ids.length), ...paths.map((p) => pct(aggregate(scoresOf(p, ids)).accuracy))];
      }),
    ),
    '',
  );
  const other = video.filter((v) => v.variant !== 'main' && !v.error);
  if (other.length) {
    lines.push('## Other variants', '');
    lines.push(
      table(
        ['video', 'finish', 'F1', 'hands %', 'main F1', 'main hands %', 'vision s'],
        other.map((v) => {
          const m = vidOf(v.id, 'main', v.finish);
          return [v.video, v.finish, v.detection!.f1.toFixed(3), pct(v.hands!.accuracy), m ? m.detection!.f1.toFixed(3) : '-', m ? pct(m.hands!.accuracy) : '-', v.timing.cached ? 'cached' : v.timing.wallSeconds.toFixed(0)];
        }),
      ),
      '',
    );
  }
  for (const finish of finishes) {
    const det = video.filter((v) => v.detection && v.finish === finish);
    if (!det.length) continue;
    const f1s = det.map((v) => v.detection!.f1);
    lines.push(`Detection (${finish}) over ${det.length} videos: F1 mean ${(f1s.reduce((s, x) => s + x, 0) / f1s.length).toFixed(3)}, min ${Math.min(...f1s).toFixed(3)}; colour schemes ${[...new Set(det.map((v) => v.detection!.colorScheme))].join(', ')}; vision time total ${det.reduce((s, v) => s + v.timing.wallSeconds, 0).toFixed(0)} s.`, '');
  }
  const summary = { generated: new Date().toISOString(), code: state, pieces: pieces.length, midi, video, aggregate: Object.fromEntries(paths.map((p) => [p.name, aggregate(scoresOf(p, allIds))])) };
  for (const name of values.tag ? ['summary', `summary-${values.tag}`] : ['summary']) {
    fs.writeFileSync(path.join(outDir, `${name}.json`), JSON.stringify(summary, null, 1));
    fs.writeFileSync(path.join(outDir, `${name}.md`), lines.join('\n'));
  }
  console.log(lines.join('\n'));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
