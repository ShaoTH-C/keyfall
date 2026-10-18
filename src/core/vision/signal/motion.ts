import type { LanePlan } from './plan.ts';

export interface Shift {
  // toward the hit line, negative = away
  bins: number;
  ok: boolean;
  ratio: number;
  active: number;
}

// held notes cover whole lanes and would pull the minimum toward zero
export function edgeCells(prev: Float32Array, plan: LanePlan, r0: number, r1: number, out: Int32Array): number {
  const { nKeys, nBins } = plan;
  let n = 0;
  for (let k = 0; k < nKeys; k++) {
    const o = k * nBins;
    for (let r = Math.max(r0, 1); r < r1 - 1; r++) {
      const a = prev[o + r - 1];
      const b = prev[o + r + 1];
      if (a !== a || b !== b) continue;
      const d = b - a;
      if ((d > 0.3 || d < -0.3) && n < out.length) out[n++] = o + r;
    }
  }
  return n;
}

function sadAt(prev: Float32Array, cur: Float32Array, nBins: number, r0: number, r1: number, s: number, cells: Int32Array, n: number): number {
  let sum = 0;
  let cnt = 0;
  for (let q = 0; q < n; q++) {
    const i = cells[q];
    const r = i % nBins;
    if (r - s < r0 || r - s >= r1) continue;
    const p = prev[i];
    const c = cur[i - s];
    if (c !== c) continue;
    const d = c - p;
    sum += d < 0 ? -d : d;
    cnt++;
  }
  return cnt > 0 ? sum / cnt : Infinity;
}

export function estimateShift(prev: Float32Array, cur: Float32Array, plan: LanePlan, r0: number, r1: number, sMin: number, sMax: number, cells: Int32Array, n: number, sad: Float64Array): Shift {
  const nBins = plan.nBins;
  const span = sMax - sMin + 1;
  if (n < 4 || span < 3) return { bins: 0, ok: false, ratio: 1, active: n };
  for (let s = sMin; s <= sMax; s++) sad[s - sMin] = sadAt(prev, cur, nBins, r0, r1, s, cells, n);
  let best = 0;
  for (let i = 1; i < span; i++) if (sad[i] < sad[best]) best = i;
  const zero = sMin <= 0 && sMax >= 0 ? sad[-sMin] : sadAt(prev, cur, nBins, r0, r1, 0, cells, n);
  const b0 = sad[best];
  if (zero <= b0) {
    const ref = Math.max(sad[0], sad[span - 1]);
    return { bins: 0, ok: Number.isFinite(ref) && zero < 0.5 * ref, ratio: ref > 0 ? zero / ref : 1, active: n };
  }
  const ref = Math.max(zero, sad[0], sad[span - 1]);
  const ratio = ref > 0 && Number.isFinite(ref) ? b0 / ref : 1;
  let off = 0;
  if (best > 0 && best < span - 1) {
    const a = sad[best - 1];
    const c = sad[best + 1];
    const den = Math.max(a, c) - b0;
    if (den > 0 && Number.isFinite(a) && Number.isFinite(c)) off = (a - c) / (2 * den);
  }
  const edge = best === 0 || best === span - 1;
  return { bins: sMin + best + off, ok: !edge && ratio < 0.5 && Number.isFinite(b0), ratio, active: n };
}

// none after a seek, scrolling text spoils only the lanes it crosses
export function continuingLanes(prev: Float32Array, cur: Float32Array, plan: LanePlan, r0: number, r1: number, pred: number, cells: Int32Array, n: number): number {
  const nBins = plan.nBins;
  const p = Math.round(pred);
  const far = Math.max(4, Math.ceil(Math.abs(pred) / 2) + 4);
  const shifts = [p - 1, p, p + 1, 0, p + far, p - far];
  const sum = new Float64Array(shifts.length);
  const cnt = new Float64Array(shifts.length);
  let lanes = 0;
  let q = 0;
  while (q < n) {
    const k = Math.floor(cells[q] / nBins);
    let e = q;
    while (e < n && Math.floor(cells[e] / nBins) === k) e++;
    if (e - q >= 3) {
      sum.fill(0);
      cnt.fill(0);
      for (let c = q; c < e; c++) {
        const i = cells[c];
        const r = i % nBins;
        for (let si = 0; si < shifts.length; si++) {
          const s = shifts[si];
          if (r - s < r0 || r - s >= r1) continue;
          const v = cur[i - s];
          if (v !== v) continue;
          const d = v - prev[i];
          sum[si] += d < 0 ? -d : d;
          cnt[si]++;
        }
      }
      const sad = (si: number) => (cnt[si] ? sum[si] / cnt[si] : NaN);
      let best = Infinity;
      for (let si = 0; si < 3; si++) if (sad(si) < best) best = sad(si);
      let ref = 0;
      for (let si = 3; si < shifts.length; si++) if (sad(si) > ref) ref = sad(si);
      if (best < 0.3 && best < 0.5 * ref) lanes++;
    }
    q = e;
  }
  return lanes;
}

export function changedCells(a: Uint8Array, b: Uint8Array, thr: number, limit: number, span: Int32Array): number {
  let n = 0;
  span[0] = -1;
  span[1] = -1;
  for (let i = 0; i < a.length; i++) {
    const d = a[i] - b[i];
    if ((d < 0 ? -d : d) > thr) {
      if (n === 0) span[0] = i;
      span[1] = i;
      if (++n > limit) return n;
    }
  }
  return n;
}
