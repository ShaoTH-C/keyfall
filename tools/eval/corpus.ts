import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import type { CreateSession, FuseWithAudio, RollSegmenter, VisionResult } from '../../src/core/contracts.ts';
import { loadFuse, loadTranscription, type Engine } from './audio.ts';
import { scoreAudio } from './audio-score.ts';
import { cacheDir, logAcceptance, loadVision, log, saveVision, splitList, throttleSelf, videoMeta } from './cli.ts';
import { decodeFrames, probe, type DecodeFormat } from './ffmpeg.ts';
import type { EvalNote, Pair } from './metrics.ts';
import { defaultReportDir, gitCommit, readReport, updateReport, type CorpusAudioReport, type CorpusCaseReport } from './report.ts';
import { evaluateScore } from './score-eval.ts';
import { checkXmlSafe, runScore, saveOutputs } from './score-run.ts';
import { LEARNED_MODEL, loadLearnedSegmenter, runSession, stageError } from './session-run.ts';
import { loadImpl, probeStages, type Impl } from './stages.ts';
import { defaultCorpusDir, loadCorpus, loadPiece, loadVideoTruth, resolveCorpusDir, type CorpusCase, type PieceTruth } from './truth.ts';
import { verovioCheck } from './verovio.ts';
import { checkCalibration, evaluateVisionNotes, timelineSummary } from './vision-eval.ts';
import { loadSchemas, type SchemaFile } from './xsd.ts';

interface CaseOptions {
  reuse: boolean;
  score: boolean;
  every: number;
  format: DecodeFormat;
  maxSeconds?: number;
  learned?: boolean;
  segmenter?: RollSegmenter;
  audio?: string[];
  engine?: Engine;
  fuse?: FuseWithAudio | null;
  schemas: SchemaFile[] | null;
  commit: string;
  code: { vision: string; score: string };
}

export const cacheKind = (set: string, o: Pick<CaseOptions, 'maxSeconds' | 'every' | 'format' | 'learned'>): string =>
  set + (o.maxSeconds ? `-${o.maxSeconds}s` : '') + (o.every > 1 ? `-every${o.every}` : '') + (o.format === 'rgba' ? '-rgba' : '') + (o.learned ? '-learned' : '');

export function caseAudio(c: CorpusCase, variant: string, result: VisionResult, truth: EvalNote[], fps: number, cut: number, o: Pick<CaseOptions, 'engine' | 'fuse'>): CorpusAudioReport {
  const file = c.audio?.[variant];
  if (!file || !fs.existsSync(file)) return { status: 'skipped', note: `no ${variant} sound: tools/synth/make_corpus.py --audio ${variant}` };
  const t = loadTranscription(c.set, c.name, variant, file, o.engine);
  if (!t) return { status: 'skipped', note: 'no transcription of this sound by the current model cached: tools/eval/audio.ts' };
  const rep: CorpusAudioReport = { status: 'ok', engine: t.engine, alone: scoreAudio(truth, t.run.result.notes.filter((n) => n.onset < cut), 0) };
  if (o.fuse) {
    try {
      const fused = o.fuse(result, t.run.result);
      rep.fused = { notes: evaluateVisionNotes(truth, fused.notes.filter((n) => n.onset < cut), fps).report, check: fused.audio };
    } catch (e) {
      rep.fused = { error: stageError('fuseWithAudio', e) };
    }
  }
  return rep;
}

async function scoreCase(impl: Impl, result: VisionResult, pairs: Pair[], truth: PieceTruth, c: CorpusCase, o: CaseOptions): Promise<CorpusCaseReport['score']> {
  const name = c.name;
  const run = runScore(impl, result.notes, { title: name });
  const base = { status: run.status, error: run.error, failed: run.failed, ms: run.ms };
  if (!run.result) return base;
  const inputToTruth = new Int32Array(result.notes.length).fill(-1);
  for (const [i, j] of pairs) inputToTruth[j] = i;
  saveOutputs(cacheKind(c.set, o), name, run.result);
  const mx = run.result.musicxml;
  const xml = mx ? (await checkXmlSafe([{ name, xml: mx }], o.schemas)).get(name) : undefined;
  const verovio = mx ? await verovioCheck(mx) : undefined;
  return { ...base, summary: run.result.summary, eval: evaluateScore(run.result, inputToTruth, truth), xml, verovio };
}

export async function runCase(c: CorpusCase, impl: Impl, o: CaseOptions, prev?: CorpusCaseReport): Promise<CorpusCaseReport> {
  const info = probe(c.video);
  const truth = loadVideoTruth(c.truth);
  const piece = loadPiece(c.score);
  const rep: CorpusCaseReport = {
    set: cacheKind(c.set, o),
    name: c.name,
    style: c.style,
    colorMode: truth.colorMode,
    piece: c.piece,
    video: videoMeta(info),
    truth: { notes: truth.notes.length, speed: truth.speed },
    ranAt: new Date().toISOString(),
    commit: o.commit,
    code: { ...o.code },
    vision: { status: 'skipped' },
    score: { status: 'skipped' },
  };
  let result: VisionResult | null = null;
  const cached = o.reuse ? loadVision(cacheKind(c.set, o), c.name, c.video) : null;
  if (cached) {
    result = cached.result;
    rep.vision = { status: 'ok', reused: true, stats: prev?.vision.stats };
    rep.commit = `${cached.commit} (vision cached ${cached.savedAt})`;
    rep.code.vision = cached.code ?? '?';
  } else if (impl.createSession) {
    const frames = decodeFrames(c.video, { format: o.format, every: o.every, info, duration: o.maxSeconds });
    const run = await runSession(frames, info, { create: impl.createSession as CreateSession, segmenter: o.segmenter });
    rep.vision = { status: run.error ? run.error.status : 'ok', error: run.error ?? undefined, stats: run.stats };
    result = run.result;
    if (result) saveVision(cacheKind(c.set, o), c.name, c.video, { commit: o.commit, code: o.code.vision }, result);
  } else {
    rep.vision = { status: 'error', error: impl.importErrors.find((e) => e.stage.includes('vision')) };
  }
  if (!result) return rep;
  const cut = o.maxSeconds ? o.maxSeconds - 0.1 : Infinity;
  const visible = truth.notes.filter((n) => n.onset < cut);
  if (cut < Infinity) result = { ...result, notes: result.notes.filter((n) => n.onset < cut) };
  const { report, pairs } = evaluateVisionNotes(visible, result.notes, info.fps / o.every);
  rep.vision.notes = report;
  rep.vision.calibration = checkCalibration(result.calibration, truth);
  rep.vision.timeline = timelineSummary(result);
  if (o.score) rep.score = await scoreCase(impl, result, pairs, { score: piece.score, notes: visible }, c, o);
  const audio = c.audio ? o.audio : undefined;
  if (audio?.length) {
    const vision = result;
    rep.audio = Object.fromEntries(audio.map((v) => [v, caseAudio(c, v, vision, visible, info.fps / o.every, cut, o)]));
  }
  return rep;
}

function line(r: CorpusCaseReport): string {
  const n = r.vision.notes;
  const e = r.score.eval;
  const v = n ? `F1 ${n.f1.toFixed(3)} (${n.matched}/${n.ref} ref, ${n.est} est) onset ${n.onsetMedMs.toFixed(1)} ms` : r.vision.status + (r.vision.error ? `: ${r.vision.error.message}` : '');
  const s = e ? `tempo ${e.tempo.est.toFixed(1)}/${e.tempo.truth} ${e.meter.est} key ${e.key.est} pos ${((100 * e.notes.positionOk) / Math.max(1, e.notes.scored)).toFixed(1)}%` : r.score.status + (r.score.error ? `: ${r.score.error.message}` : '');
  const st = r.vision.stats;
  const a = Object.entries(r.audio ?? {})
    .map(([v, x]) => {
      const f = x.fused?.notes;
      return x.alone ? ` | ${v} alone F1 ${x.alone.f1.toFixed(3)} repeats ${x.alone.repeated.matched}/${x.alone.repeated.count}${f ? ` fused F1 ${f.f1.toFixed(3)} repeats ${f.repeated.matched}/${f.repeated.count}` : ''}` : ` | ${v} ${x.status}`;
    })
    .join('');
  return `${r.name}: vision ${v} | score ${s}${st ? ` | ${st.frames} frames ${st.wallSeconds.toFixed(1)} s (${st.fps.toFixed(0)} fps)` : ''}${a}`;
}

async function main() {
  const { values } = parseArgs({
    options: {
      only: { type: 'string' },
      corpus: { type: 'string' },
      out: { type: 'string' },
      'reuse-vision': { type: 'boolean', default: false },
      'no-score': { type: 'boolean', default: false },
      every: { type: 'string', default: '1' },
      format: { type: 'string', default: 'i420' },
      'max-seconds': { type: 'string' },
      fresh: { type: 'boolean', default: false },
      'no-throttle': { type: 'boolean', default: false },
      learned: { type: 'boolean', default: false },
      model: { type: 'string', default: LEARNED_MODEL },
      audio: { type: 'string' },
      engine: { type: 'string' },
    },
  });
  if (values.engine && !['py', 'ts'].includes(values.engine)) throw new Error(`--engine ${values.engine}: py or ts`);
  if (!values['no-throttle']) log(`throttle: ${throttleSelf()}`);
  const dirs = splitList(values.corpus)?.map(resolveCorpusDir) ?? [defaultCorpusDir()];
  const sets: CorpusCase[][] = [];
  for (const dir of dirs) {
    const cases = loadCorpus(dir);
    if (!cases) {
      log(`no corpus.json in ${dir}; build it with tools/synth/make_corpus.py`);
      process.exitCode = 2;
      return;
    }
    sets.push(cases);
  }
  const only = splitList(values.only);
  const all = sets.flat();
  if (only) {
    const unknown = only.filter((n) => !all.some((c) => c.name === n));
    if (unknown.length) log(`unknown cases: ${unknown.join(', ')}`);
  }
  const format = values.format === 'rgba' ? 'rgba' : 'i420';
  const impl = await loadImpl();
  const stages = probeStages(impl);
  log(`stages: ${Object.entries(stages).map(([k, v]) => `${k} ${v.state}`).join(', ')}`);
  const audio = splitList(values.audio) ?? undefined;
  const fuse = audio ? await loadFuse() : null;
  if (fuse) log(`audio ${audio?.join(', ')}: ${fuse.note}`);
  const o: CaseOptions = {
    reuse: values['reuse-vision'],
    score: !values['no-score'],
    every: Math.max(1, Number(values.every)),
    format,
    maxSeconds: values['max-seconds'] ? Number(values['max-seconds']) : undefined,
    learned: values.learned,
    segmenter: values.learned && !values['reuse-vision'] ? await loadLearnedSegmenter(values.model) : undefined,
    audio,
    engine: values.engine as Engine | undefined,
    fuse: fuse?.fuse,
    schemas: loadSchemas(),
    commit: gitCommit(),
    code: impl.code,
  };
  const runSets = sets.map((cases) => cacheKind(cases[0].set, o));
  let report = updateReport(values.out, (r) => {
    r.stages = stages;
    if (values.fresh && r.corpus) for (const k of Object.keys(r.corpus.cases)) if (runSets.some((s) => k.startsWith(`${s}/`))) delete r.corpus.cases[k];
  });
  if (!o.schemas) log('no MusicXML XSD in tests/fixtures/musicxml: checking well-formedness only');
  log(`code vision ${impl.code.vision} score ${impl.code.score}; sets ${runSets.join(', ')}`);
  for (const c of only ? all.filter((x) => only.includes(x.name)) : all) {
    const key = `${cacheKind(c.set, o)}/${c.name}`;
    const r = await runCase(c, impl, o, readReport(values.out).corpus?.cases[key]);
    report = updateReport(values.out, (x) => {
      (x.corpus ??= { cases: {} }).cases[key] = r;
    });
    log(`${r.set}/${line(r)}`);
  }
  logAcceptance(report);
  log(`report: ${path.join(values.out ?? defaultReportDir(), 'latest.md')}; outputs: ${runSets.map((s) => cacheDir('out', s)).join(', ')}`);
}

if (import.meta.main) await main();
