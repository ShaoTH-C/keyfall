import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import type { CreateSession, DetectedNote, FuseWithAudio, ScoreResult, VisionResult } from '../../src/core/contracts.ts';
import { alignNotes, applyAlignment } from './align.ts';
import { makeLabels } from './audio-labels.ts';
import { estimateAvOffset, restrikeBenchmark, scoreAudio } from './audio-score.ts';
import { loadFuse, loadTranscription, type Engine } from './audio.ts';
import { cacheDir, logAcceptance, loadVision, log, saveVision, splitList, throttleSelf, videoMeta } from './cli.ts';
import { decodeFrames, probe } from './ffmpeg.ts';
import { evaluateNotes, matchPairs } from './metrics.ts';
import { defaultReportDir, gitCommit, readReport, updateReport, type RealAudioReport, type RealAudioSection, type RealPair, type RealSection, type RealSourceReport, type Report, type UnmatchedSide } from './report.ts';
import { tempoClass } from './score-eval.ts';
import { checkXmlSafe, runScore, saveOutputs } from './score-run.ts';
import { LEARNED_MODEL, loadLearnedSegmenter, runSession, stageError } from './session-run.ts';
import { loadImpl, probeStages } from './stages.ts';
import { repoPath } from './truth.ts';
import { verovioCheck } from './verovio.ts';
import { countFlags, extent, shiftByWindow, shiftStep, summarizeNotes, timelineSummary } from './vision-eval.ts';
import { loadSchemas } from './xsd.ts';

// from the arrangement's MyMusicSheet listing
export const EXPECTED = { fifths: 6, tempo: 80 };
export const PAIRS: [string, string][] = [['yt-kzVKNVEeu7k', 'bili-BV1zvcXzAEqe']];

const realDir = () => repoPath('tests', 'media', 'real');

export function unmatchedSide(free: DetectedNote[], other: DetectedNote[]): UnmatchedSide {
  const byPitch = new Map<number, DetectedNote[]>();
  for (const o of other) {
    const a = byPitch.get(o.pitch);
    if (a) a.push(o);
    else byPitch.set(o.pitch, [o]);
  }
  const insideOther = free.filter((n) => (byPitch.get(n.pitch) ?? []).some((o) => n.onset > o.onset + 0.05 && n.onset < o.offset)).length;
  return { count: free.length, insideOther, flags: countFlags(free) };
}

export function comparePair(refName: string, estName: string, ref: DetectedNote[], est: DetectedNote[], estFps: number): RealPair {
  const al = alignNotes(ref, est);
  if (al.pairs < 20) return { ref: refName, est: estName, status: 'error', note: `alignment found only ${al.pairs} pairs`, alignment: al };
  const moved = applyAlignment(est, al);
  const [r0, r1] = extent(ref.map((n) => n.onset));
  const [e0, e1] = extent(moved.map((n) => n.onset));
  const lo = Math.max(r0, e0) - 1;
  const hi = Math.min(r1, e1) + 1;
  const r = ref.filter((n) => n.onset >= lo && n.onset <= hi);
  const e = moved.filter((n) => n.onset >= lo && n.onset <= hi);
  const ev = evaluateNotes(r, e, { onsetTol: 0.05 });
  const m = ev.metrics;
  const frameMatched = matchPairs(r, e, 1 / estFps).length;
  const steps = shiftByWindow(r, e, 30);
  const usedR = new Set(ev.pairs.map((p) => p[0]));
  const usedE = new Set(ev.pairs.map((p) => p[1]));
  const windows = new Map<number, { t0: number; ref: number; est: number }>();
  const win = (t: number) => {
    const t0 = Math.floor(t / 10) * 10;
    let w = windows.get(t0);
    if (!w) windows.set(t0, (w = { t0, ref: 0, est: 0 }));
    return w;
  };
  r.forEach((n, i) => {
    if (!usedR.has(i)) win(n.onset).ref++;
  });
  e.forEach((n, j) => {
    if (!usedE.has(j)) win(n.onset).est++;
  });
  return {
    ref: refName,
    est: estName,
    status: 'ok',
    alignment: al,
    refNotes: r.length,
    estNotes: e.length,
    matched: m.matched,
    precision: m.precision,
    recall: m.recall,
    f1: m.f1,
    f1Frame: r.length + e.length ? (2 * frameMatched) / (r.length + e.length) : 0,
    frameTolMs: 1000 / estFps,
    onsetMedMs: m.onsetErrMedianMs,
    onsetP95Ms: m.onsetErrP95Ms,
    handAgreement: m.handAgreement,
    octaveErrors: m.octaveErrors,
    semitoneErrors: ev.confusions.filter((c) => Math.abs(c.ref - c.est) <= 2).reduce((s, c) => s + c.count, 0),
    confusions: ev.confusions.slice(0, 10),
    unmatched: { ref: unmatchedSide(r.filter((_, i) => !usedR.has(i)), e), est: unmatchedSide(e.filter((_, j) => !usedE.has(j)), r) },
    unmatchedByTime: [...windows.values()].sort((a, b) => a.t0 - b.t0),
    shiftSteps: { ...shiftStep(steps, Math.max(2 / estFps, 0.05)), windows: steps },
  };
}

export function sourceAudio(name: string, file: string, result: VisionResult, engine: Engine | undefined, fuse: FuseWithAudio | null): { report: RealAudioReport; fused: VisionResult | null } {
  const t = loadTranscription('real', name, 'own', file, engine);
  if (!t) return { report: { status: 'skipped', note: 'no transcription of this file by the current model cached: tools/eval/audio.ts --real' }, fused: null };
  const report: RealAudioReport = { status: 'ok', engine: t.engine, alone: scoreAudio(result.notes, t.run.result.notes) };
  if (!fuse) return { report, fused: null };
  try {
    const fused = fuse(result, t.run.result);
    report.fused = { notes: summarizeNotes(fused.notes), check: fused.audio };
    return { report, fused };
  } catch (e) {
    report.fused = { error: stageError('fuseWithAudio', e) };
    return { report, fused: null };
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      only: { type: 'string' },
      out: { type: 'string' },
      'reuse-vision': { type: 'boolean', default: false },
      'max-seconds': { type: 'string' },
      'no-score': { type: 'boolean', default: false },
      'no-throttle': { type: 'boolean', default: false },
      learned: { type: 'boolean', default: false },
      model: { type: 'string', default: LEARNED_MODEL },
      audio: { type: 'boolean', default: false },
      engine: { type: 'string' },
    },
  });
  if (values.engine && !['py', 'ts'].includes(values.engine)) throw new Error(`--engine ${values.engine}: py or ts`);
  if (!fs.existsSync(realDir())) {
    log(`no ${realDir()}`);
    process.exitCode = 2;
    return;
  }
  if (!values['no-throttle']) log(`throttle: ${throttleSelf()}`);
  const only = splitList(values.only);
  const files = fs
    .readdirSync(realDir())
    .filter((f) => /\.(mp4|webm|mkv)$/i.test(f) && !/\.f\d+\./.test(f))
    .filter((f) => !only || only.some((o) => f.includes(o)));
  const impl = await loadImpl();
  const stages = probeStages(impl);
  log(`stages: ${Object.entries(stages).map(([k, v]) => `${k} ${v.state}`).join(', ')}`);
  const maxSeconds = values['max-seconds'] ? Number(values['max-seconds']) : undefined;
  const kind = `${values.learned ? 'real-learned' : 'real'}${maxSeconds ? `-${maxSeconds}s` : ''}`;
  const out = values.out ?? (maxSeconds ? cacheDir('reports', kind) : undefined);
  const key = values.learned ? 'realLearned' : 'real';
  const segmenter = values.learned && !values['reuse-vision'] ? await loadLearnedSegmenter(values.model) : undefined;
  const engine = values.engine as Engine | undefined;
  const fuse = values.audio ? await loadFuse() : null;
  if (fuse) log(`audio: ${fuse.note}`);
  updateReport(out, (r) => {
    r.stages = stages;
  });
  const section = (r: Report): RealSection => (r[key] ??= { ranAt: '', commit: '', sources: {}, pairs: [] });
  const schemas = loadSchemas();
  const commit = gitCommit();
  const code = impl.code;
  const results = new Map<string, { result: VisionResult; fps: number; file: string }>();
  const fusedResults = new Map<string, VisionResult | null>();
  for (const f of files) {
    const file = path.join(realDir(), f);
    const name = f.replace(/\.[^.]+$/, '');
    const info = probe(file);
    const rep: RealSourceReport = { name, video: videoMeta(info), ranAt: new Date().toISOString(), commit, code: { ...code }, vision: { status: 'skipped' }, score: { status: 'skipped', expected: EXPECTED } };
    let result: VisionResult | null = null;
    let alternatives: ScoreResult['alternatives'] = [];
    const cached = values['reuse-vision'] ? loadVision(kind, name, file) : null;
    if (cached) {
      result = cached.result;
      rep.vision = { status: 'ok', reused: true, stats: readReport(out)[key]?.sources[name]?.vision.stats };
      rep.commit = `${cached.commit} (vision cached ${cached.savedAt})`;
      rep.code.vision = cached.code ?? '?';
    } else if (impl.createSession) {
      log(`${name}: ${info.width}x${info.height} ${info.fps.toFixed(2)} fps ${info.duration.toFixed(1)} s`);
      const t0 = performance.now();
      const run = await runSession(decodeFrames(file, { format: 'i420', info, duration: maxSeconds }), info, {
        create: impl.createSession as CreateSession,
        segmenter,
        progressEvery: 30,
        onProgress: (fr, live, st) => log(`  t=${fr.t.toFixed(0)}s ${live?.phase ?? '-'}, ${st.frames} frames at ${(st.frames / ((performance.now() - t0) / 1000)).toFixed(0)} fps, ${(st.maxMemoryBytes / 1e6).toFixed(0)} MB held`),
      });
      rep.vision = { status: run.error ? run.error.status : 'ok', error: run.error ?? undefined, stats: run.stats };
      result = run.result;
      if (result) saveVision(kind, name, file, { commit, code: code.vision }, result);
    } else {
      rep.vision = { status: 'error', error: impl.importErrors.find((e) => e.stage.includes('vision')) };
    }
    if (result) {
      results.set(name, { result, fps: info.fps, file });
      rep.vision.notes = summarizeNotes(result.notes);
      const c = result.calibration;
      rep.vision.calibration = { lowest: c.lowest, highest: c.highest, keys: c.keys.length, whiteWidth: c.whiteWidth, hitY: c.hitY, confidence: c.confidence, rangeConfidence: c.rangeConfidence };
      rep.vision.timeline = timelineSummary(result);
      if (!values['no-score']) {
        const run = runScore(impl, result.notes, { title: name });
        rep.score = { status: run.status, error: run.error, failed: run.failed, expected: EXPECTED, ms: run.ms };
        if (run.result) {
          const s = run.result.summary;
          rep.score.summary = s;
          alternatives = run.result.alternatives;
          rep.score.keyOk = s.keyFifths === EXPECTED.fifths && s.mode === 'major';
          rep.score.tempoClass = tempoClass(s.tempo, EXPECTED.tempo, 0.05).cls;
          const mx = run.result.musicxml;
          if (mx) {
            rep.score.xml = (await checkXmlSafe([{ name, xml: mx }], schemas)).get(name);
            rep.score.verovio = await verovioCheck(mx);
          }
          saveOutputs(kind, name, run.result);
        }
      }
      if (fuse) {
        const a = sourceAudio(name, file, result, engine, fuse.fuse);
        rep.audio = a.report;
        fusedResults.set(name, a.fused);
      }
    }
    updateReport(out, (r) => {
      section(r).sources[name] = rep;
    });
    const n = rep.vision.notes;
    const s = rep.score.summary;
    log(`${name}: vision ${rep.vision.status}${rep.vision.error ? ` (${rep.vision.error.message})` : ''}${n ? `, ${n.notes} notes` : ''}; score ${rep.score.status}${s ? ` key ${s.keyFifths} tempo ${s.tempo.toFixed(1)} ${s.timeSignature.join('/')} ${s.measures} bars ${s.notes} notes` : ''}`);
    if (alternatives.length) log(`  alternatives: ${alternatives.map((a) => `${a.timeSignature.join('/')} x${a.tempoScale} ${a.score.toFixed(3)}`).join(', ')}`);
    const al = rep.audio?.alone;
    if (rep.audio) log(`  audio: ${al ? `${rep.audio.engine}, A/V offset ${al.appliedOffsetMs.toFixed(1)} ms, onset F1 ${al.f1.toFixed(3)} vs these vision notes` : `${rep.audio.status} (${rep.audio.note})`}${rep.audio.fused?.check ? `; fused: ${rep.audio.fused.check.splits} splits, used ${rep.audio.fused.check.used}` : ''}`);
  }
  const findResult = (prefix: string) => {
    for (const [k, v] of results) if (k.startsWith(prefix)) return { name: k, ...v };
    const f = fs.readdirSync(realDir()).find((x) => x.startsWith(prefix) && /\.(mp4|webm|mkv)$/i.test(x) && !/\.f\d+\./.test(x));
    if (!f) return null;
    const file = path.join(realDir(), f);
    const name = f.replace(/\.[^.]+$/, '');
    const cached = loadVision(kind, name, file);
    return cached ? { name, file, result: cached.result, fps: probe(file).fps } : null;
  };
  const fusedOf = (x: { name: string; file: string; result: VisionResult }) => {
    if (!fusedResults.has(x.name) && fuse) fusedResults.set(x.name, sourceAudio(x.name, x.file, x.result, engine, fuse.fuse).fused);
    return fusedResults.get(x.name) ?? null;
  };
  let audio: RealAudioSection | undefined;
  const pairs: RealPair[] = PAIRS.map(([a, b]) => {
    const ref = findResult(a);
    const est = findResult(b);
    if (!ref || !est) return { ref: a, est: b, status: 'skipped', note: 'needs vision results for both uploads' };
    if (fuse) {
      audio = { fuse: fuse.note };
      const fe = fusedOf(est);
      const fr = fusedOf(ref);
      if (fe) audio.fusedPair = comparePair(ref.name, est.name, ref.result.notes, fe.notes, est.fps);
      if (fr?.audio) audio.guard = { source: ref.name, splits: fr.audio.splits };
      const t = loadTranscription('real', est.name, 'own', est.file, engine);
      const labels = values.learned ? null : makeLabels(kind, new Map([[ref.name, ref.result.notes], [est.name, est.result.notes]]));
      if (t && labels && typeof labels !== 'string') {
        const off = estimateAvOffset(est.result.notes, t.run.result.notes).seconds;
        audio.benchmark = { ...restrikeBenchmark(labels, t.run.result.notes, off), source: est.name, engine: t.engine, labels: `${labels.positives.length} re-strikes and ${labels.negatives.length} hard negatives from this run's ${kind} vision of ${ref.name} and ${est.name}, tools/eval/audio-labels.ts rules` };
      } else if (typeof labels === 'string') log(`  re-strike benchmark: ${labels}`);
    }
    return comparePair(ref.name, est.name, ref.result.notes, est.result.notes, est.fps);
  });
  const report = updateReport(out, (r) => {
    const s = section(r);
    s.pairs = pairs;
    s.ranAt = new Date().toISOString();
    s.commit = commit;
    s.audio = audio;
  });
  for (const p of pairs) log(`pair ${p.ref} vs ${p.est}: ${p.status}${p.f1 !== undefined ? ` F1 ${p.f1.toFixed(3)} rate ${p.alignment?.a.toFixed(5)} offset ${p.alignment?.b.toFixed(3)} s` : p.note ? ` (${p.note})` : ''}`);
  const b = audio?.benchmark;
  if (b) log(`re-strike benchmark (${b.source}, ${b.engine}): ${b.hits}/${b.positives} re-strikes heard, ${b.falseAlarms}/${b.negatives} false alarms`);
  if (audio?.fusedPair) log(`pair with ${audio.fusedPair.est} fused: ${audio.fusedPair.status}${audio.fusedPair.f1 !== undefined ? ` F1 ${audio.fusedPair.f1.toFixed(3)}` : ''}; guard ${audio.guard?.splits ?? '-'} splits in ${audio.guard?.source ?? '-'}`);
  logAcceptance(report);
  log(`report: ${path.join(out ?? defaultReportDir(), 'latest.md')}; outputs: ${cacheDir('out', kind)}`);
}

if (import.meta.main) await main();
