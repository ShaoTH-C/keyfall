import type { LanePlan } from './plan.ts';

export const DIST_STEP = 2;
export const DIST_BINS = 320;

export function addDistances(hist: Float64Array, D: Float32Array, plan: LanePlan, r0: number, r1: number): void {
  const { nKeys, nBins } = plan;
  for (let k = 0; k < nKeys; k++) {
    const o = k * nBins;
    for (let r = r0; r < r1; r++) {
      const b = (D[o + r] / DIST_STEP) | 0;
      hist[b < DIST_BINS ? b : DIST_BINS - 1]++;
    }
  }
}

export function otsu(hist: Float64Array): number {
  let total = 0;
  let sum = 0;
  for (let i = 0; i < hist.length; i++) {
    total += hist[i];
    sum += i * hist[i];
  }
  let wB = 0;
  let sB = 0;
  let best = -1;
  let thr = 0;
  for (let i = 0; i < hist.length; i++) {
    wB += hist[i];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sB += i * hist[i];
    const mB = sB / wB;
    const mF = (sum - sB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) {
      best = between;
      thr = i;
    }
  }
  return thr + 0.5;
}

export interface Levels {
  t: number;
  w: number;
  barShare: number;
}

export const DEFAULT_LEVELS: Levels = { t: 60, w: 15, barShare: 0 };

export const CORE_SHARE = 0.55;

// glow lands in Otsu's upper class, hence CORE_SHARE of the core level
export function levelsFrom(hist: Float64Array): Levels {
  let total = 0;
  for (let i = 0; i < hist.length; i++) total += hist[i];
  if (!total) return DEFAULT_LEVELS;
  const b0 = Math.floor(otsu(hist));
  let upper = 0;
  for (let i = b0; i < hist.length; i++) upper += hist[i];
  const barShare = upper / total;
  if (barShare < 0.001) return { ...DEFAULT_LEVELS, barShare };
  let acc = 0;
  let core = (hist.length - 1) * DIST_STEP;
  for (let i = b0; i < hist.length; i++) {
    acc += hist[i];
    if (acc >= 0.95 * upper) {
      core = (i + 0.5) * DIST_STEP;
      break;
    }
  }
  const t = Math.min(300, Math.max(25, b0 * DIST_STEP, CORE_SHARE * core));
  return { t, w: 0.25 * t, barShare };
}

export function hitLineOffset(act: Float64Array, plan: LanePlan): number {
  const { nBins, hb } = plan;
  const ref = median(Array.from(act.subarray(Math.floor(nBins * 0.1), Math.max(Math.floor(nBins * 0.1) + 1, Math.floor(nBins * 0.3)))));
  if (!(ref > 0.1)) return 0;
  const maxBins = Math.max(1, Math.ceil((0.012 * plan.height) / hb));
  let k = 0;
  while (k < maxBins && act[k] < 0.25 * ref) k++;
  return k * hb;
}

// bars cover every row alike, extra near the keys is glow or particles
export function guardBand(cov: Float64Array, chroma: Float64Array, plan: LanePlan, offPx: number): number {
  const { nBins, hb } = plan;
  const minBins = Math.ceil((Math.max(4, 0.04 * nBins * hb) + offPx) / hb);
  const maxBins = Math.floor(0.45 * nBins);
  const up0 = Math.floor(nBins * 0.5);
  const up1 = Math.floor(nBins * 0.92);
  const refCov = median(Array.from(cov.subarray(up0, up1)));
  const refChroma = median(Array.from(chroma.subarray(up0, up1)).filter((x) => x >= 0));
  const win = Math.max(2, Math.round(0.03 * nBins));
  const smooth = (a: Float64Array, r: number) => {
    let s = 0;
    let n = 0;
    for (let q = Math.max(0, r - win); q <= Math.min(nBins - 1, r + win); q++) {
      if (a[q] < 0) continue;
      s += a[q];
      n++;
    }
    return n ? s / n : -1;
  };
  let g = minBins;
  let clean = 0;
  for (let r = minBins; r <= maxBins; r++) {
    const c = smooth(cov, r);
    const ch = smooth(chroma, r);
    const bad = c > refCov * 1.35 + 0.02 || (refChroma > 12 && ch >= 0 && ch < 0.6 * refChroma);
    if (bad) {
      g = r + 1;
      clean = 0;
    } else if (++clean >= 2 * win) {
      break;
    }
  }
  return Math.min(maxBins, Math.max(minBins, g));
}

export function median(a: number[]): number {
  const s = a.filter((x) => x === x).sort((x, y) => x - y);
  if (!s.length) return NaN;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function quantile(a: number[], q: number): number {
  const s = a.filter((x) => x === x).sort((x, y) => x - y);
  if (!s.length) return NaN;
  return s[Math.min(s.length - 1, Math.max(0, Math.round(q * (s.length - 1))))];
}

export class SpillStats {
  readonly nKeys: number;
  private readonly hl: Float64Array;
  private readonly hr: Float64Array;

  constructor(nKeys: number) {
    this.nKeys = nKeys;
    this.hl = new Float64Array(12 * 21);
    this.hr = new Float64Array(12 * 21);
  }

  add(cov: Float32Array, plan: LanePlan, r0: number, r1: number): void {
    const { nKeys, nBins, black, left, right, midi } = plan;
    for (let k = 0; k < nKeys; k++) {
      if (!black[k] || left[k] < 0 || right[k] < 0) continue;
      const pc = midi[k] % 12;
      const ob = k * nBins;
      const ol = left[k] * nBins;
      const or = right[k] * nBins;
      for (let r = r0; r < r1; r++) {
        const l = cov[ol + r];
        const rr = cov[or + r];
        const b = cov[ob + r];
        if (b !== b) continue;
        const bin = pc * 21 + Math.round(b * 20);
        if (l >= 0.9 && rr <= 0.1) this.hl[bin]++;
        else if (rr >= 0.9 && l <= 0.1) this.hr[bin]++;
      }
    }
  }

  flags(plan: LanePlan, spillL: Uint8Array, spillR: Uint8Array): void {
    const share = (h: Float64Array, pc: number): [number, number] => {
      let tot = 0;
      let hi = 0;
      for (let i = 0; i < 21; i++) {
        tot += h[pc * 21 + i];
        if (i >= 10) hi += h[pc * 21 + i];
      }
      return [tot ? hi / tot : 0, tot];
    };
    for (let k = 0; k < plan.nKeys; k++) {
      if (!plan.black[k]) continue;
      const pc = plan.midi[k] % 12;
      const [pl, nl] = share(this.hl, pc);
      const [pr, nr] = share(this.hr, pc);
      spillL[k] = plan.spillGeoL[k] > 0.35 || (nl >= MIN_SPILL_CELLS && pl >= SPILL_SHARE) ? 1 : 0;
      spillR[k] = plan.spillGeoR[k] > 0.35 || (nr >= MIN_SPILL_CELLS && pr >= SPILL_SHARE) ? 1 : 0;
    }
  }
}

const MIN_SPILL_CELLS = 200;
const SPILL_SHARE = 0.1;
