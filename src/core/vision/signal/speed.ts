import type { LanePlan } from './plan.ts';

export interface Edge {
  key: number;
  dist: number;
  rise: boolean;
}

export function findEdges(cov: Float32Array, plan: LanePlan, r0: number, r1: number, off: number, out: Edge[]): number {
  const { nKeys, nBins, hb } = plan;
  let n = 0;
  const lo = Math.max(r0, 2);
  const hi = Math.min(r1, nBins) - 4;
  for (let k = 0; k < nKeys; k++) {
    const o = k * nBins;
    for (let r = lo; r < hi; r++) {
      const a = cov[o + r];
      const b = cov[o + r + 1];
      if (a !== a || b !== b) continue;
      const rise = a < 0.5 && b >= 0.5;
      const fall = a >= 0.5 && b < 0.5;
      if (!rise && !fall) continue;
      let far = rise ? 0 : 1;
      let near = rise ? 1 : 0;
      for (let q = 1; q <= 3; q++) {
        const v = cov[o + r + q];
        if (v === v) far = rise ? Math.max(far, v) : Math.min(far, v);
      }
      for (let q = 0; q <= 2; q++) {
        const v = cov[o + r - q];
        if (v === v) near = rise ? Math.min(near, v) : Math.max(near, v);
      }
      if (rise ? far < 0.8 || near > 0.2 : far > 0.2 || near < 0.8) continue;
      const x = r + (0.5 - a) / (b - a);
      const e = out[n] ?? (out[n] = { key: 0, dist: 0, rise: false });
      e.key = k;
      e.dist = (x + 0.5) * hb - off;
      e.rise = rise;
      n++;
    }
  }
  return n;
}

interface Track {
  key: number;
  rise: boolean;
  t: number[];
  d: number[];
  miss: number;
  last: number;
}

export interface SpeedSample {
  t: number;
  v: number;
  // +1 = toward the hit line
  sign: number;
  w: number;
}

const MIN_POINTS = 10;
const MIN_SPAN = 0.25;
const LOW_FPS_POINTS = 5;
const LOW_FPS_SPAN = 0.6;
// seconds, a slow capture is up to half a source frame off
const TIME_JITTER = 0.012;
const LOW_FPS_DT = 1 / 28;

export class SpeedTracker {
  private tracks: Track[] = [];
  readonly samples: SpeedSample[] = [];
  private readonly hb: number;

  constructor(hb: number) {
    this.hb = hb;
  }

  update(tau: number, edges: Edge[], n: number, motion: number): void {
    const used = new Uint8Array(n);
    const tol = Math.max(1.5, 2 * this.hb, 0.3 * Math.abs(motion));
    for (const tr of this.tracks) {
      const pred = tr.last - motion;
      let best = -1;
      let bestD = tol;
      for (let i = 0; i < n; i++) {
        if (used[i]) continue;
        const e = edges[i];
        if (e.key !== tr.key || e.rise !== tr.rise) continue;
        const d = Math.abs(e.dist - pred);
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
      if (best >= 0) {
        used[best] = 1;
        tr.t.push(tau);
        tr.d.push(edges[best].dist);
        tr.last = edges[best].dist;
        tr.miss = 0;
      } else {
        tr.miss++;
        tr.last = pred;
      }
    }
    const keep: Track[] = [];
    for (const tr of this.tracks) {
      if (tr.miss > 1) this.close(tr);
      else keep.push(tr);
    }
    this.tracks = keep;
    for (let i = 0; i < n; i++) {
      if (used[i]) continue;
      const e = edges[i];
      this.tracks.push({ key: e.key, rise: e.rise, t: [tau], d: [e.dist], miss: 0, last: e.dist });
    }
  }

  moving(v: number, n = 3): number {
    let c = 0;
    for (const tr of this.tracks) {
      const k = tr.t.length;
      if (tr.miss !== 0 || k < n) continue;
      const dt = tr.t[k - 1] - tr.t[0];
      if (dt > 0 && Math.abs(tr.d[k - 1] - tr.d[0]) >= Math.max(1, 0.5 * v * dt)) c++;
    }
    return c;
  }

  reset(): void {
    this.tracks = [];
  }

  closeAll(): void {
    for (const tr of this.tracks) this.close(tr);
    this.tracks = [];
  }

  private close(tr: Track): void {
    const n = tr.t.length;
    const span = n ? tr.t[n - 1] - tr.t[0] : 0;
    if (span < MIN_SPAN || (n < MIN_POINTS && !(n >= LOW_FPS_POINTS && span >= LOW_FPS_SPAN))) return;
    let mt = 0;
    let md = 0;
    for (let i = 0; i < n; i++) {
      mt += tr.t[i];
      md += tr.d[i];
    }
    mt /= n;
    md /= n;
    let stt = 0;
    let std = 0;
    for (let i = 0; i < n; i++) {
      stt += (tr.t[i] - mt) ** 2;
      std += (tr.t[i] - mt) * (tr.d[i] - md);
    }
    if (stt <= 0) return;
    const b = std / stt;
    let rss = 0;
    for (let i = 0; i < n; i++) rss += (tr.d[i] - md - b * (tr.t[i] - mt)) ** 2;
    const rms = Math.sqrt(rss / Math.max(1, n - 2));
    const jitter = span / (n - 1) > LOW_FPS_DT ? TIME_JITTER * Math.abs(b) : 0;
    if (rms > Math.max(0.8, 0.6 * this.hb, jitter) || Math.abs(b) < 20) return;
    this.samples.push({ t: mt, v: Math.abs(b), sign: b < 0 ? 1 : -1, w: n * (tr.t[n - 1] - tr.t[0]) });
  }

  speed(t0 = -Infinity, t1 = Infinity): { v: number; n: number; sign: number } {
    const s = this.samples.filter((x) => x.t >= t0 && x.t <= t1);
    if (!s.length) return { v: 0, n: 0, sign: 0 };
    let pos = 0;
    let neg = 0;
    for (const x of s) {
      if (x.sign > 0) pos += x.w;
      else neg += x.w;
    }
    const sign = pos >= neg ? 1 : -1;
    const same = s.filter((x) => x.sign === sign).sort((a, b) => a.v - b.v);
    const total = same.reduce((a, x) => a + x.w, 0);
    let acc = 0;
    for (const x of same) {
      acc += x.w;
      if (acc >= total / 2) return { v: x.v, n: same.length, sign };
    }
    return { v: same[same.length - 1].v, n: same.length, sign };
  }
}
