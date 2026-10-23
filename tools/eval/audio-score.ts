import type { NoteInput } from '../../src/core/contracts.ts';
import { evaluateNotes, quantile, repeatedRecall, type EvalNote } from './metrics.ts';

function median(xs: number[]): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function onsetsByPitch(notes: EvalNote[]): Map<number, number[]> {
  const by = new Map<number, number[]>();
  for (const n of notes) {
    const a = by.get(n.pitch);
    if (a) a.push(n.onset);
    else by.set(n.pitch, [n.onset]);
  }
  for (const a of by.values()) a.sort((x, y) => x - y);
  return by;
}

function lowerBound(sorted: number[], x: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (sorted[m] < x) lo = m + 1;
    else hi = m;
  }
  return lo;
}

function nearest(sorted: number[], x: number): number {
  const lo = lowerBound(sorted, x);
  if (lo === 0) return sorted[0];
  if (lo === sorted.length) return sorted[lo - 1];
  return x - sorted[lo - 1] <= sorted[lo] - x ? sorted[lo - 1] : sorted[lo];
}

// audio time = video time + seconds
export function estimateAvOffset(ref: EvalNote[], est: EvalNote[]): { seconds: number; pairs: number } {
  const by = onsetsByPitch(ref);
  const deltas = (win: number, shift: number) => {
    const out: number[] = [];
    for (const n of est) {
      const a = by.get(n.pitch);
      if (!a) continue;
      const t = n.onset - shift;
      const d = t - nearest(a, t);
      if (Math.abs(d) <= win) out.push(d);
    }
    return out;
  };
  const d0 = deltas(0.3, 0);
  if (!d0.length) return { seconds: 0, pairs: 0 };
  const m0 = median(d0);
  const d1 = deltas(0.05, m0);
  return { seconds: d1.length ? m0 + median(d1) : m0, pairs: d1.length };
}

export interface AudioNotesReport {
  ref: number;
  est: number;
  matched: number;
  precision: number;
  recall: number;
  f1: number;
  onsetMedMs: number;
  onsetP95Ms: number;
  biasMs: number;
  repeated: { count: number; matched: number; recall: number | null };
  appliedOffsetMs: number;
  estimatedOffsetMs: number;
  offsetPairs: number;
}

export function scoreAudio(ref: EvalNote[], notes: NoteInput[], offset?: number): AudioNotesReport {
  const est = estimateAvOffset(ref, notes);
  const applied = offset ?? est.seconds;
  const moved = notes.map((n) => ({ pitch: n.pitch, onset: n.onset - applied, offset: n.offset - applied }));
  const ev = evaluateNotes(ref, moved, { onsetTol: 0.05 });
  const m = ev.metrics;
  return {
    ref: m.ref,
    est: m.est,
    matched: m.matched,
    precision: m.precision,
    recall: m.recall,
    f1: m.f1,
    onsetMedMs: m.onsetErrMedianMs,
    onsetP95Ms: m.onsetErrP95Ms,
    biasMs: m.onsetBiasMs,
    repeated: repeatedRecall(ref, ev.pairs),
    appliedOffsetMs: applied * 1000,
    estimatedOffsetMs: est.seconds * 1000,
    offsetPairs: est.pairs,
  };
}

export interface RestrikeLabel {
  t: number;
  pitch: number;
  cover: { onset: number; offset: number };
}

export interface RestrikeLabels {
  positives: RestrikeLabel[];
  negatives: RestrikeLabel[];
}

export function restrikeLabels(ref: EvalNote[], est: EvalNote[]): RestrikeLabels {
  const group = (ns: EvalNote[]) => {
    const m = new Map<number, EvalNote[]>();
    for (const n of ns) {
      const a = m.get(n.pitch);
      if (a) a.push(n);
      else m.set(n.pitch, [n]);
    }
    return m;
  };
  const byEst = group(est);
  const byRef = group(ref);
  const cover = (n: EvalNote) => ({ onset: n.onset, offset: n.offset });
  const positives: RestrikeLabel[] = [];
  for (const [p, rs] of byRef) {
    const sorted = [...rs].sort((a, b) => a.onset - b.onset);
    for (let i = 1; i < sorted.length; i++) {
      const b = sorted[i];
      if (b.onset - sorted[i - 1].offset > 0.06) continue;
      const c = (byEst.get(p) ?? []).find((m) => m.onset < b.onset - 0.1 && m.offset > b.onset + 0.1);
      if (c) positives.push({ t: b.onset, pitch: p, cover: cover(c) });
    }
  }
  const onsets = [...ref].sort((a, b) => a.onset - b.onset || a.pitch - b.pitch);
  const times = onsets.map((o) => o.onset);
  const negatives: RestrikeLabel[] = [];
  for (const [p, rs] of byRef) {
    for (const n of rs) {
      if (n.offset - n.onset < 0.3) continue;
      const c = (byEst.get(p) ?? []).find((m) => m.onset < n.onset + 0.1 && m.offset > n.offset - 0.1);
      if (!c) continue;
      for (let k = lowerBound(times, n.onset + 0.12); k < onsets.length && onsets[k].onset <= n.offset - 0.12; k++) {
        if (onsets[k].pitch !== p) negatives.push({ t: onsets[k].onset, pitch: p, cover: cover(c) });
      }
    }
  }
  return { positives, negatives };
}

export interface RestrikeBenchmark {
  positives: number;
  hits: number;
  recall: number;
  negatives: number;
  falseAlarms: number;
  falseAlarmRate: number;
  tolMs: number;
  offsetMs: number;
}

export function restrikeBenchmark(labels: RestrikeLabels, notes: NoteInput[], offset: number, tol = 0.05): RestrikeBenchmark {
  const by = onsetsByPitch(notes.map((n) => ({ pitch: n.pitch, onset: n.onset - offset, offset: n.offset - offset })));
  const heard = (l: RestrikeLabel) => {
    const a = by.get(l.pitch);
    return !!a && Math.abs(nearest(a, l.t) - l.t) <= tol + 1e-9;
  };
  const hits = labels.positives.filter(heard).length;
  const falseAlarms = labels.negatives.filter(heard).length;
  return {
    positives: labels.positives.length,
    hits,
    recall: labels.positives.length ? hits / labels.positives.length : NaN,
    negatives: labels.negatives.length,
    falseAlarms,
    falseAlarmRate: labels.negatives.length ? falseAlarms / labels.negatives.length : NaN,
    tolMs: tol * 1000,
    offsetMs: offset * 1000,
  };
}

export function transcriptionParity(a: NoteInput[], b: NoteInput[]): { f1: number; matched: number; a: number; b: number; onsetMaxMs: number; onsetP95Ms: number; velocityEqual: number } {
  const ev = evaluateNotes(a, b, { onsetTol: 0.05 });
  const d = ev.pairs.map(([i, j]) => Math.abs(a[i].onset - b[j].onset) * 1000);
  const vel = ev.pairs.filter(([i, j]) => a[i].velocity === b[j].velocity).length;
  return {
    f1: ev.metrics.f1,
    matched: ev.metrics.matched,
    a: a.length,
    b: b.length,
    onsetMaxMs: d.reduce((m, x) => (x > m ? x : m), 0),
    onsetP95Ms: quantile(d, 0.95),
    velocityEqual: ev.pairs.length ? vel / ev.pairs.length : NaN,
  };
}
