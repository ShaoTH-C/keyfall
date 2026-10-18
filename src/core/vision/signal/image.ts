import type { KeySeries, RollImage } from '../types.ts';
import { yccToOklab, type Matrix } from './ycc.ts';

export const ROLL_IMAGE_DT = 1 / 60;
// as MIN_OBS in roll.ts
const MIN_OBS = 1.5;

export type RollBinSink = (k: number, t0: number, binSec: number, n: number, sy: number, su: number, sv: number) => void;

export class RollImageBuilder {
  readonly dt: number;
  private nKeys: number;
  private cap = 0;
  private hi = 0;
  private SY = new Float32Array(0);
  private SU = new Float32Array(0);
  private SV = new Float32Array(0);
  private W = new Float32Array(0);
  private OBS = new Float32Array(0);
  matrix: Matrix = 'bt709';

  constructor(nKeys: number, dt = ROLL_IMAGE_DT) {
    this.nKeys = nKeys;
    this.dt = dt;
  }

  get bins(): number {
    return this.hi;
  }

  memoryBytes(): number {
    return this.SY.byteLength * 5;
  }

  sink(map: Int32Array, matrix: Matrix): RollBinSink {
    this.matrix = matrix;
    return (k, t0, binSec, n, sy, su, sv) => {
      const rk = map[k];
      if (rk >= 0 && n > 0) this.add(rk, t0, binSec, n, sy, su, sv);
    };
  }

  add(k: number, t0: number, binSec: number, n: number, sy: number, su: number, sv: number): void {
    const t1 = t0 + binSec;
    if (!(t1 > 0) || !(binSec > 0)) return;
    const dt = this.dt;
    const u0 = Math.max(0, Math.floor(t0 / dt));
    const u1 = Math.floor((t1 - 1e-9) / dt);
    this.ensure(u1 + 1);
    const obs = n >= MIN_OBS;
    for (let u = u0; u <= u1; u++) {
      const a = Math.max(t0, u * dt);
      const b = Math.min(t1, (u + 1) * dt);
      if (b <= a) continue;
      const w = (b - a) / binSec;
      const i = u * this.nKeys + k;
      this.SY[i] += w * sy;
      this.SU[i] += w * su;
      this.SV[i] += w * sv;
      this.W[i] += w * n;
      if (obs) this.OBS[i] += b - a;
    }
    if (u1 + 1 > this.hi) this.hi = u1 + 1;
  }

  private ensure(bins: number): void {
    if (bins <= this.cap) return;
    const cap = Math.max(bins, Math.ceil(this.cap * 1.5), 1024);
    const n = cap * this.nKeys;
    const grow = (a: Float32Array) => {
      const b = new Float32Array(n);
      b.set(a);
      return b;
    };
    this.SY = grow(this.SY);
    this.SU = grow(this.SU);
    this.SV = grow(this.SV);
    this.W = grow(this.W);
    this.OBS = grow(this.OBS);
    this.cap = cap;
  }

  remap(map: Int32Array): void {
    const nOld = this.nKeys;
    const nNew = map.length;
    const move = (a: Float32Array) => {
      const b = new Float32Array(this.cap * nNew);
      for (let u = 0; u < this.hi; u++) {
        for (let k = 0; k < nNew; k++) if (map[k] >= 0) b[u * nNew + k] = a[u * nOld + map[k]];
      }
      return b;
    };
    this.SY = move(this.SY);
    this.SU = move(this.SU);
    this.SV = move(this.SV);
    this.W = move(this.W);
    this.OBS = move(this.OBS);
    this.nKeys = nNew;
  }

  build(keys: KeySeries | null, laneOccluded: Uint8Array): RollImage | null {
    const { nKeys, hi: bins, dt } = this;
    if (!bins) return null;
    const lab = new Float32Array(bins * nKeys * 3).fill(NaN);
    const observed = new Float32Array(bins * nKeys);
    for (let i = 0; i < bins * nKeys; i++) {
      const w = this.W[i];
      observed[i] = Math.min(1, this.OBS[i] / dt);
      if (w > 0) yccToOklab(this.SY[i] / w, this.SU[i] / w - 128, this.SV[i] / w - 128, this.matrix, lab, i * 3);
    }
    return { nKeys, bins, t0: 0, dt, lab, observed, keyLab: resampleKeys(keys, nKeys, bins, dt), laneOccluded: Uint8Array.from(laneOccluded) };
  }
}

export function resampleKeys(keys: KeySeries | null, nKeys: number, bins: number, dt: number): Float32Array {
  const out = new Float32Array(bins * nKeys * 3).fill(NaN);
  if (!keys || !keys.n || keys.nKeys !== nKeys) return out;
  const { times, lab, invalid, n } = keys;
  const gaps: number[] = [];
  for (let i = 1; i < n; i++) gaps.push(times[i] - times[i - 1]);
  gaps.sort((a, b) => a - b);
  const reach = Math.max(dt, 1.5 * (gaps.length ? gaps[gaps.length >> 1] : dt));
  const sum = new Float64Array(nKeys * 3);
  const cnt = new Float64Array(nKeys);
  let f = 0;
  for (let u = 0; u < bins; u++) {
    const a = u * dt;
    const b = a + dt;
    while (f < n && times[f] < a) f++;
    sum.fill(0);
    cnt.fill(0);
    let any = false;
    for (let q = f; q < n && times[q] < b; q++) {
      if (invalid[q]) continue;
      any = true;
      for (let k = 0; k < nKeys; k++) {
        const o = (q * nKeys + k) * 3;
        if (lab[o] !== lab[o]) continue;
        sum[k * 3] += lab[o];
        sum[k * 3 + 1] += lab[o + 1];
        sum[k * 3 + 2] += lab[o + 2];
        cnt[k]++;
      }
    }
    const ob = u * nKeys * 3;
    if (any) {
      for (let k = 0; k < nKeys; k++) {
        if (!cnt[k]) continue;
        for (let c = 0; c < 3; c++) out[ob + k * 3 + c] = sum[k * 3 + c] / cnt[k];
      }
      continue;
    }
    const mid = a + dt / 2;
    let best = -1;
    let bestD = reach;
    for (const q of [f - 1, f]) {
      if (q < 0 || q >= n) continue;
      let p = q;
      while (p >= 0 && p < n && invalid[p]) p += q < f ? -1 : 1;
      if (p < 0 || p >= n) continue;
      const d = Math.abs(times[p] - mid);
      if (d <= bestD) {
        bestD = d;
        best = p;
      }
    }
    if (best >= 0) out.set(lab.subarray(best * nKeys * 3, (best + 1) * nKeys * 3), ob);
  }
  return out;
}
