import type { Calibration, DetectedNote, NoteFlag, VisionResult } from '../../src/core/contracts.ts';
import { estimateShift, evaluateNotes, matchPairs, perKey, quantile, repeatedNotes, repeatedRecall, type Confusion, type EvalNote, type KeyStats, type Pair } from './metrics.ts';
import type { VideoTruth } from './truth.ts';

export interface NotesReport {
  ref: number;
  est: number;
  matched: number;
  precision: number;
  recall: number;
  f1: number;
  f1Frame: number;
  frameTolMs: number;
  f1Offset: number;
  onsetMedMs: number;
  onsetP95Ms: number;
  biasMs: number;
  offsetMedMs: number;
  hand: { agreement: number | null; compared: number; coverage: number };
  repeated: { count: number; matched: number; recall: number | null };
  octaveErrors: number;
  semitoneErrors: number;
  confusions: Confusion[];
  worstKeys: KeyStats[];
  shift: { estimated: number; f1Shifted: number };
  shiftSteps?: { windows: ShiftWindow[]; breakAt: number | null; step: number };
  flags: Partial<Record<NoteFlag, number>>;
  lowConfidence: number;
  falsePositives: { count: number; flags: Partial<Record<NoteFlag, number>>; barOnly: number; keysOnly: number; insideTrueNote: number; medianDurMs: number };
  misses: { count: number; repeated: number; short: number };
}

const f1Of = (matched: number, ref: number, est: number) => (ref + est ? (2 * matched) / (ref + est) : 0);

export interface ShiftWindow {
  t0: number;
  shift: number;
  notes: number;
}

function votes(truth: EvalNote[], est: EvalNote[], shift: number, tol: number): number {
  let n = 0;
  for (const t of truth) for (const e of est) if (e.pitch === t.pitch && Math.abs(e.onset - t.onset - shift) <= tol) n++;
  return n;
}

// repeated patterns alias at their period, so prefer the previous window's shift
export function shiftByWindow(truth: EvalNote[], est: EvalNote[], window = 8, range = 5): ShiftWindow[] {
  const end = extent(truth.map((n) => n.onset))[1];
  const out: ShiftWindow[] = [];
  for (let t0 = 0; t0 <= end; t0 += window) {
    const tw = truth.filter((n) => n.onset >= t0 && n.onset < t0 + window);
    if (tw.length < 5) continue;
    const ew = est.filter((n) => n.onset >= t0 - range && n.onset < t0 + window + range);
    let shift = estimateShift(tw, ew, range, 0.02);
    const prev = out.at(-1)?.shift;
    if (prev !== undefined && votes(tw, ew, prev, 0.02) >= 0.5 * votes(tw, ew, shift, 0.02)) shift = prev;
    out.push({ t0, shift, notes: tw.length });
  }
  return out;
}

export function shiftStep(windows: ShiftWindow[], tol: number): { breakAt: number | null; step: number } {
  if (!windows.length) return { breakAt: null, step: 0 };
  const d = windows.map((w) => w.shift - windows[0].shift);
  const k = d.findIndex((x) => Math.abs(x) > tol);
  return { breakAt: k < 0 ? null : windows[k].t0, step: d.reduce((m, x) => (Math.abs(x) > Math.abs(m) ? x : m), 0) };
}

export function countFlags(notes: DetectedNote[]): Partial<Record<NoteFlag, number>> {
  const out: Partial<Record<NoteFlag, number>> = {};
  for (const n of notes) for (const f of n.flags ?? []) out[f] = (out[f] ?? 0) + 1;
  return out;
}

export function evaluateVisionNotes(truth: EvalNote[], notes: DetectedNote[], fps: number): { report: NotesReport; pairs: Pair[] } {
  const ev = evaluateNotes(truth, notes, { onsetTol: 0.05 });
  const m = ev.metrics;
  const frameTol = 1 / fps;
  const frameMatched = matchPairs(truth, notes, frameTol).length;
  const shift = estimateShift(truth, notes, 2.0, 0.02);
  const f1Shifted = Math.abs(shift) > 0.004 ? evaluateNotes(truth, notes.map((n) => ({ ...n, onset: n.onset - shift, offset: n.offset - shift })), { onsetTol: 0.05 }).metrics.f1 : m.f1;
  const withHand = ev.pairs.filter(([, j]) => notes[j].hand).length;
  const usedE = new Set(ev.pairs.map((p) => p[1]));
  const usedR = new Set(ev.pairs.map((p) => p[0]));
  const fp = notes.filter((_, j) => !usedE.has(j));
  const rep = new Set(repeatedNotes(truth));
  const missed = truth.map((_, i) => i).filter((i) => !usedR.has(i));
  const windows = shiftByWindow(truth, notes);
  return {
    pairs: ev.pairs,
    report: {
      ref: m.ref,
      est: m.est,
      matched: m.matched,
      precision: m.precision,
      recall: m.recall,
      f1: m.f1,
      f1Frame: f1Of(frameMatched, m.ref, m.est),
      frameTolMs: frameTol * 1000,
      f1Offset: m.f1WithOffset,
      onsetMedMs: m.onsetErrMedianMs,
      onsetP95Ms: m.onsetErrP95Ms,
      biasMs: m.onsetBiasMs,
      offsetMedMs: m.offsetErrMedianMs,
      hand: { agreement: m.handAgreement, compared: m.handCompared, coverage: m.matched ? withHand / m.matched : 0 },
      repeated: repeatedRecall(truth, ev.pairs),
      octaveErrors: m.octaveErrors,
      semitoneErrors: ev.confusions.filter((c) => Math.abs(c.ref - c.est) <= 2).reduce((s, c) => s + c.count, 0),
      confusions: ev.confusions.slice(0, 10),
      worstKeys: perKey(truth, notes, ev.pairs)
        .filter((k) => k.ref + k.est > 2 * k.matched)
        .slice(0, 8),
      shift: { estimated: shift, f1Shifted },
      shiftSteps: { windows, ...shiftStep(windows, Math.max(2 * frameTol, 0.05)) },
      flags: countFlags(notes),
      lowConfidence: notes.filter((n) => n.confidence < 0.5).length,
      falsePositives: {
        count: fp.length,
        flags: countFlags(fp),
        barOnly: fp.filter((n) => n.evidence.bar && !n.evidence.keys).length,
        keysOnly: fp.filter((n) => n.evidence.keys && !n.evidence.bar).length,
        insideTrueNote: fp.filter((n) => truth.some((t) => t.pitch === n.pitch && n.onset > t.onset + 0.05 && n.onset < t.offset)).length,
        medianDurMs: quantile(fp.map((n) => (n.offset - n.onset) * 1000), 0.5),
      },
      misses: { count: missed.length, repeated: missed.filter((i) => rep.has(i)).length, short: missed.filter((i) => truth[i].offset - truth[i].onset < 0.1).length },
    },
  };
}

export interface CalibrationCheck {
  lowest: number;
  highest: number;
  truthLowest: number;
  truthHighest: number;
  rangeOk: boolean;
  keys: number;
  hitY: number;
  truthHitY: number;
  whiteWidth: number;
  truthWhiteWidth: number;
  whiteWidthErrPct: number;
  confidence: number;
  rangeConfidence: number;
  source: string;
}

export function checkCalibration(c: Calibration, t: VideoTruth): CalibrationCheck {
  return {
    lowest: c.lowest,
    highest: c.highest,
    truthLowest: t.lowest,
    truthHighest: t.highest,
    rangeOk: c.lowest === t.lowest && c.highest === t.highest,
    keys: c.keys.length,
    hitY: c.hitY,
    truthHitY: t.hitY,
    whiteWidth: c.whiteWidth,
    truthWhiteWidth: t.whiteWidth,
    whiteWidthErrPct: (100 * (c.whiteWidth - t.whiteWidth)) / t.whiteWidth,
    confidence: c.confidence,
    rangeConfidence: c.rangeConfidence,
    source: c.source,
  };
}

export interface TimelineSummary {
  speed: number;
  speedVaries: boolean;
  direction: 1 | -1;
  colorScheme: VisionResult['colorScheme'];
  clusters: { rgb: [number, number, number]; count: number; meanPitch: number; hand: string | null }[];
  seconds: number;
  frames: number;
  uniqueFrames: number;
  pausedSeconds: number;
  seeks: number;
  awaySeconds: number;
  medianFps: number;
  warnings: string[];
}

export function timelineSummary(r: VisionResult): TimelineSummary {
  return {
    speed: r.speed,
    speedVaries: r.speedVaries,
    direction: r.direction,
    colorScheme: r.colorScheme,
    clusters: r.clusters.map((c) => ({ rgb: c.rgb.map((v) => Math.round(v)) as [number, number, number], count: c.count, meanPitch: Math.round(c.meanPitch * 10) / 10, hand: c.hand })),
    seconds: r.timeline.seconds,
    frames: r.timeline.frames,
    uniqueFrames: r.timeline.uniqueFrames,
    pausedSeconds: r.timeline.pausedSeconds,
    seeks: r.timeline.seeks,
    awaySeconds: r.timeline.awaySeconds,
    medianFps: r.timeline.medianFps,
    warnings: r.warnings.slice(0, 20),
  };
}

export interface NotesSummary {
  notes: number;
  span: [number, number];
  notesPerSecond: number;
  pitchRange: [number, number];
  hands: { L: number; R: number; none: number };
  meanPitch: { L: number; R: number };
  durationS: { p10: number; median: number; p90: number };
  confidence: { median: number; low: number };
  chords: Record<string, number>;
  flags: Partial<Record<NoteFlag, number>>;
}

// no spread, the lists can be long
export function extent(xs: number[]): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const x of xs) {
    if (x < lo) lo = x;
    if (x > hi) hi = x;
  }
  return [lo, hi];
}

export function summarizeNotes(notes: DetectedNote[]): NotesSummary {
  const span: [number, number] = notes.length ? [extent(notes.map((n) => n.onset))[0], extent(notes.map((n) => n.offset))[1]] : [0, 0];
  const mean = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : NaN);
  const L = notes.filter((n) => n.hand === 'L');
  const R = notes.filter((n) => n.hand === 'R');
  const durs = notes.map((n) => n.offset - n.onset);
  const sorted = [...notes].sort((a, b) => a.onset - b.onset);
  const chords: Record<string, number> = {};
  for (let i = 0; i < sorted.length; ) {
    let j = i + 1;
    while (j < sorted.length && sorted[j].onset - sorted[i].onset <= 0.03) j++;
    chords[j - i] = (chords[j - i] ?? 0) + 1;
    i = j;
  }
  return {
    notes: notes.length,
    span,
    notesPerSecond: span[1] > span[0] ? notes.length / (span[1] - span[0]) : 0,
    pitchRange: notes.length ? extent(notes.map((n) => n.pitch)) : [0, 0],
    hands: { L: L.length, R: R.length, none: notes.length - L.length - R.length },
    meanPitch: { L: mean(L.map((n) => n.pitch)), R: mean(R.map((n) => n.pitch)) },
    durationS: { p10: quantile(durs, 0.1), median: quantile(durs, 0.5), p90: quantile(durs, 0.9) },
    confidence: { median: quantile(notes.map((n) => n.confidence), 0.5), low: notes.filter((n) => n.confidence < 0.5).length },
    chords,
    flags: countFlags(notes),
  };
}
