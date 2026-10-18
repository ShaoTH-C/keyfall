export interface RefNote {
  pitch: number;
  onset: number;
  offset: number;
}

export interface BarScore {
  ref: number;
  est: number;
  matched: number;
  precision: number;
  recall: number;
  f1: number;
  onsetMedianMs: number;
  onsetP95Ms: number;
  // est - ref
  onsetBiasMs: number;
  offsetMedianMs: number;
  repeated: number;
  repeatedFound: number;
  missed: RefNote[];
  extra: RefNote[];
}

function q(xs: number[], p: number): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.round(p * (s.length - 1)))];
}

export function scoreBars(ref: RefNote[], est: RefNote[], tol = 0.05, repeatGap = 0.06): BarScore {
  const pairs: { i: number; j: number; d: number }[] = [];
  const byPitch = new Map<number, number[]>();
  est.forEach((e, j) => {
    const a = byPitch.get(e.pitch) ?? [];
    a.push(j);
    byPitch.set(e.pitch, a);
  });
  ref.forEach((r, i) => {
    for (const j of byPitch.get(r.pitch) ?? []) {
      const d = Math.abs(est[j].onset - r.onset);
      if (d <= tol) pairs.push({ i, j, d });
    }
  });
  pairs.sort((a, b) => a.d - b.d);
  const ur = new Int32Array(ref.length).fill(-1);
  const ue = new Int32Array(est.length).fill(-1);
  for (const p of pairs) {
    if (ur[p.i] >= 0 || ue[p.j] >= 0) continue;
    ur[p.i] = p.j;
    ue[p.j] = p.i;
  }
  const on: number[] = [];
  const signed: number[] = [];
  const off: number[] = [];
  ref.forEach((r, i) => {
    const j = ur[i];
    if (j < 0) return;
    on.push(Math.abs(est[j].onset - r.onset) * 1000);
    signed.push((est[j].onset - r.onset) * 1000);
    off.push(Math.abs(est[j].offset - r.offset) * 1000);
  });
  const sorted = ref.map((r, i) => ({ r, i })).sort((a, b) => a.r.pitch - b.r.pitch || a.r.onset - b.r.onset);
  let repeated = 0;
  let repeatedFound = 0;
  for (let k = 1; k < sorted.length; k++) {
    const a = sorted[k - 1];
    const b = sorted[k];
    if (a.r.pitch !== b.r.pitch || b.r.onset - a.r.offset > repeatGap) continue;
    repeated++;
    if (ur[b.i] >= 0) repeatedFound++;
  }
  const matched = on.length;
  const precision = est.length ? matched / est.length : 0;
  const recall = ref.length ? matched / ref.length : 0;
  return {
    ref: ref.length,
    est: est.length,
    matched,
    precision,
    recall,
    f1: precision + recall ? (2 * precision * recall) / (precision + recall) : 0,
    onsetMedianMs: q(on, 0.5),
    onsetP95Ms: q(on, 0.95),
    onsetBiasMs: q(signed, 0.5),
    offsetMedianMs: q(off, 0.5),
    repeated,
    repeatedFound,
    missed: ref.filter((_, i) => ur[i] < 0),
    extra: est.filter((_, j) => ue[j] < 0),
  };
}
