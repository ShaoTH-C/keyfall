export interface EvalNote {
  pitch: number;
  onset: number;
  offset: number;
  hand?: 'L' | 'R' | null;
}

export interface NoteMetrics {
  ref: number;
  est: number;
  matched: number;
  precision: number;
  recall: number;
  f1: number;
  offsetMatched: number;
  f1WithOffset: number;
  onsetErrMedianMs: number;
  onsetErrP95Ms: number;
  offsetErrMedianMs: number;
  handAgreement: number | null;
  octaveErrors: number;
  timeShift: number; // s, removed before matching
}

export interface MatchOptions {
  onsetTol?: number; // s
  offsetRatio?: number;
  offsetMin?: number; // s
  alignShift?: boolean;
  shiftRange?: number; // s
}

function quantile(xs: number[], q: number): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * (s.length - 1) + 0.5))];
}

export function estimateShift(ref: EvalNote[], est: EvalNote[], range = 1.0, tol = 0.05): number {
  const diffs: number[] = [];
  const byPitch = new Map<number, number[]>();
  for (const r of ref) {
    const a = byPitch.get(r.pitch) ?? [];
    a.push(r.onset);
    byPitch.set(r.pitch, a);
  }
  for (const e of est) {
    for (const o of byPitch.get(e.pitch) ?? []) {
      const d = e.onset - o;
      if (Math.abs(d) <= range) diffs.push(d);
    }
  }
  if (!diffs.length) return 0;
  diffs.sort((a, b) => a - b);
  let best = 0;
  let bestCount = -1;
  let j = 0;
  for (let i = 0; i < diffs.length; i++) {
    while (diffs[j] < diffs[i] - tol) j++;
    let k = i;
    while (k + 1 < diffs.length && diffs[k + 1] <= diffs[i] + tol) k++;
    const count = k - j + 1;
    if (count > bestCount) {
      bestCount = count;
      best = quantile(diffs.slice(j, k + 1), 0.5);
    }
  }
  return best;
}

export function matchNotes(ref: EvalNote[], estIn: EvalNote[], opts: MatchOptions = {}): NoteMetrics {
  const onsetTol = opts.onsetTol ?? 0.05;
  const offsetRatio = opts.offsetRatio ?? 0.2;
  const offsetMin = opts.offsetMin ?? 0.05;
  const shift = opts.alignShift ? estimateShift(ref, estIn, opts.shiftRange ?? 1.0) : 0;
  const est = estIn.map((n) => ({ ...n, onset: n.onset - shift, offset: n.offset - shift }));
  const pairs: { i: number; j: number; d: number }[] = [];
  const estByPitch = new Map<number, number[]>();
  est.forEach((e, j) => {
    const a = estByPitch.get(e.pitch) ?? [];
    a.push(j);
    estByPitch.set(e.pitch, a);
  });
  ref.forEach((r, i) => {
    for (const j of estByPitch.get(r.pitch) ?? []) {
      const d = Math.abs(est[j].onset - r.onset);
      if (d <= onsetTol) pairs.push({ i, j, d });
    }
  });
  pairs.sort((a, b) => a.d - b.d);
  const usedR = new Set<number>();
  const usedE = new Set<number>();
  const matched: { i: number; j: number }[] = [];
  for (const p of pairs) {
    if (usedR.has(p.i) || usedE.has(p.j)) continue;
    usedR.add(p.i);
    usedE.add(p.j);
    matched.push(p);
  }
  const onErr: number[] = [];
  const offErr: number[] = [];
  let offOk = 0;
  let handBoth = 0;
  let handEq = 0;
  for (const { i, j } of matched) {
    const r = ref[i];
    const e = est[j];
    onErr.push(Math.abs(e.onset - r.onset) * 1000);
    const oe = Math.abs(e.offset - r.offset);
    offErr.push(oe * 1000);
    if (oe <= Math.max(offsetMin, offsetRatio * (r.offset - r.onset))) offOk++;
    if (r.hand && e.hand) {
      handBoth++;
      if (r.hand === e.hand) handEq++;
    }
  }
  let octaveErrors = 0;
  est.forEach((e, j) => {
    if (usedE.has(j)) return;
    if (ref.some((r, i) => !usedR.has(i) && Math.abs(r.pitch - e.pitch) % 12 === 0 && r.pitch !== e.pitch && Math.abs(r.onset - e.onset) <= onsetTol)) octaveErrors++;
  });
  const precision = est.length ? matched.length / est.length : 0;
  const recall = ref.length ? matched.length / ref.length : 0;
  const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
  const p2 = est.length ? offOk / est.length : 0;
  const r2 = ref.length ? offOk / ref.length : 0;
  return {
    ref: ref.length,
    est: est.length,
    matched: matched.length,
    precision,
    recall,
    f1,
    offsetMatched: offOk,
    f1WithOffset: p2 + r2 ? (2 * p2 * r2) / (p2 + r2) : 0,
    onsetErrMedianMs: quantile(onErr, 0.5),
    onsetErrP95Ms: quantile(onErr, 0.95),
    offsetErrMedianMs: quantile(offErr, 0.5),
    handAgreement: handBoth ? handEq / handBoth : null,
    octaveErrors,
    timeShift: shift,
  };
}
