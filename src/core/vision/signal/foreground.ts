import type { LanePlan } from './plan.ts';
import type { LaneFrame } from './sampler.ts';

// blue bars over a pink background differ mostly in chroma
export const CHROMA_WEIGHT = 1.5;

export interface Rows {
  nKeys: number;
  nBins: number;
  r0: number;
  r1: number;
}

export class Background {
  readonly Y: Float32Array;
  readonly U: Float32Array;
  readonly V: Float32Array;

  constructor(n: number) {
    this.Y = new Float32Array(n);
    this.U = new Float32Array(n).fill(128);
    this.V = new Float32Array(n).fill(128);
  }

  init(f: LaneFrame): void {
    this.Y.set(f.Y);
    this.U.set(f.U);
    this.V.set(f.V);
  }

  updateMedian(f: LaneFrame, eta: number): void {
    const { Y, U, V } = this;
    for (let i = 0; i < Y.length; i++) {
      Y[i] += clampStep(f.Y[i] - Y[i], eta);
      U[i] += clampStep(f.U[i] - U[i], eta);
      V[i] += clampStep(f.V[i] - V[i], eta);
    }
  }
}

function clampStep(d: number, eta: number): number {
  return d > eta ? eta : d < -eta ? -eta : d;
}

function dist(y1: number, u1: number, v1: number, y2: number, u2: number, v2: number): number {
  const dy = y1 - y2;
  const du = u1 - u2;
  const dv = v1 - v2;
  return (dy < 0 ? -dy : dy) + CHROMA_WEIGHT * ((du < 0 ? -du : du) + (dv < 0 ? -dv : dv));
}

export function medianBackground(frames: LaneFrame[], bg: Background, use?: (q: number, i: number) => boolean, cells?: Int32Array): void {
  const m = frames.length;
  if (!m) return;
  const h = new Uint16Array(64);
  const list = cells ?? Int32Array.from({ length: bg.Y.length }, (_, i) => i);
  const chan = (pick: (f: LaneFrame) => Uint8Array, out: Float32Array) => {
    const planes = frames.map(pick);
    for (const i of list) {
      h.fill(0);
      let cnt = 0;
      for (let q = 0; q < m; q++) {
        if (use && !use(q, i)) continue;
        h[planes[q][i] >> 2]++;
        cnt++;
      }
      if (!cnt) continue;
      let acc = 0;
      let b = 0;
      while (b < 63 && acc + h[b] < cnt / 2) acc += h[b++];
      out[i] = b * 4 + 1.5;
    }
  };
  chan((f) => f.Y, bg.Y);
  chan((f) => f.U, bg.U);
  chan((f) => f.V, bg.V);
}

// A white neighbour held most of the time becomes this lane's median
export function fixSpillBackground(frames: LaneFrame[], bg: Background, plan: LanePlan, t: number, w: number): void {
  const { nKeys, nBins, black, left, right } = plan;
  const n = nKeys * nBins;
  const all: Rows = { nKeys, nBins, r0: 0, r1: nBins };
  const D = new Float32Array(n);
  const cov = new Float32Array(n);
  const masks = frames.map(() => new Uint8Array(n));
  frames.forEach((f, q) => {
    foreground(f, bg, t, w, D, cov, all);
    const m = masks[q];
    for (let k = 0; k < nKeys; k++) {
      if (!black[k]) continue;
      const l = left[k] >= 0 ? left[k] * nBins : -1;
      const r = right[k] >= 0 ? right[k] * nBins : -1;
      for (let b = 0; b < nBins; b++) m[k * nBins + b] = (l < 0 || cov[l + b] < 0.3) && (r < 0 || cov[r + b] < 0.3) ? 1 : 0;
    }
  });
  const minClean = Math.max(3, Math.ceil(0.1 * frames.length));
  const cells: number[] = [];
  for (let k = 0; k < nKeys; k++) {
    if (!black[k]) continue;
    for (let i = k * nBins; i < (k + 1) * nBins; i++) {
      let c = 0;
      for (let q = 0; q < frames.length; q++) c += masks[q][i];
      if (c >= minClean && c < frames.length) cells.push(i);
    }
  }
  medianBackground(frames, bg, (q, i) => masks[q][i] === 1, Int32Array.from(cells));
}

// A key held most of the time gets its bar as background and the lane inverts
export function fixHeldLanes(frames: LaneFrame[], times: number[], lit: Uint8Array[], bg: Background, plan: LanePlan, distOf: (r: number) => number, v: number, dir: 1 | -1): number[] {
  const { nKeys, nBins } = plan;
  const m = frames.length;
  if (m < 8 || !(v > 0)) return [];
  const dt = (times[m - 1] - times[0]) / (m - 1);
  const frameAt = (t: number) => {
    let lo = 0;
    let hi = m - 1;
    if (t < times[0] - dt || t > times[m - 1] + dt) return -1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (times[mid] <= t) lo = mid;
      else hi = mid;
    }
    return t - times[lo] < times[hi] - t ? lo : hi;
  };
  const held = new Uint8Array(nKeys);
  for (let k = 0; k < nKeys; k++) {
    let on = 0;
    for (let q = 0; q < m; q++) on += lit[q][k];
    if (on >= 0.4 * m) held[k] = 1;
  }
  const fixed: number[] = [];
  const cand: number[] = [];
  for (let k = 0; k < nKeys; k++) {
    if (!held[k]) continue;
    const dark = (q: number) => q >= 0 && !lit[q][k] && (q === 0 || !lit[q - 1][k]) && (q === m - 1 || !lit[q + 1][k]);
    const use = (q: number, i: number) => dark(frameAt(times[q] + (dir * distOf(i - k * nBins)) / v));
    const cells: number[] = [];
    for (let r = 0; r < nBins; r++) {
      const i = k * nBins + r;
      let c = 0;
      for (let q = 0; q < m && c < 3; q++) if (use(q, i)) c++;
      if (c >= 3) {
        cells.push(i);
        continue;
      }
      cand.length = 0;
      for (let d = 1; d <= 4; d++) {
        for (const q of [k - d, k + d]) if (q >= 0 && q < nKeys && !held[q]) cand.push(q * nBins + r);
      }
      if (!cand.length) continue;
      cand.sort((a, b) => bg.Y[a] - bg.Y[b]);
      const j = cand[cand.length >> 1];
      bg.Y[i] = bg.Y[j];
      bg.U[i] = bg.U[j];
      bg.V[i] = bg.V[j];
    }
    medianBackground(frames, bg, use, Int32Array.from(cells));
    fixed.push(k);
  }
  return fixed;
}

export function foreground(f: LaneFrame, bg: Background, t: number, w: number, D: Float32Array, cov: Float32Array, rows: Rows): void {
  const { Y, U, V } = bg;
  const lo = t - w;
  const k2 = 1 / (2 * w);
  for (let k = 0; k < rows.nKeys; k++) {
    for (let i = k * rows.nBins + rows.r0, e = k * rows.nBins + rows.r1; i < e; i++) {
      const d = dist(f.Y[i], f.U[i], f.V[i], Y[i], U[i], V[i]);
      D[i] = d;
      const c = (d - lo) * k2;
      cov[i] = c < 0 ? 0 : c > 1 ? 1 : c;
    }
  }
}

export const LONG_FOREGROUND = 6;

export interface UpdateState {
  plan: LanePlan;
  spillL: Uint8Array;
  spillR: Uint8Array;
  since: Float32Array;
  tau: number;
  etaBg: number;
  etaFg: number;
}

// Samples just under the ramp are glow and would drag the background up
export function foregroundUpdate(f: LaneFrame, bg: Background, t: number, w: number, D: Float32Array, cov: Float32Array, rows: Rows, u: UpdateState): void {
  const { Y, U, V } = bg;
  const fy = f.Y;
  const fu = f.U;
  const fv = f.V;
  const { nKeys, nBins } = rows;
  const { black, left, right } = u.plan;
  const { spillL, spillR, since, tau, etaBg, etaFg } = u;
  const lo = t - w;
  const k2 = 1 / (2 * w);
  const near = 0.4 * lo;
  // White keys first, the black ones read their coverage
  for (let pass = 0; pass < 2; pass++) {
    for (let k = 0; k < nKeys; k++) {
      if (black[k] !== pass) continue;
      const cl = pass && spillL[k] && left[k] >= 0 ? left[k] * nBins : -1;
      const cr = pass && spillR[k] && right[k] >= 0 ? right[k] * nBins : -1;
      for (let r = rows.r0; r < rows.r1; r++) {
        const i = k * nBins + r;
        const dy = fy[i] - Y[i];
        const du = fu[i] - U[i];
        const dv = fv[i] - V[i];
        const d = (dy < 0 ? -dy : dy) + CHROMA_WEIGHT * ((du < 0 ? -du : du) + (dv < 0 ? -dv : dv));
        D[i] = d;
        let c = (d - lo) * k2;
        c = c < 0 ? 0 : c > 1 ? 1 : c;
        cov[i] = c;
        if ((cl >= 0 && cov[cl + r] >= 0.25) || (cr >= 0 && cov[cr + r] >= 0.25)) {
          since[i] = NaN;
          continue;
        }
        if (c >= 0.5) {
          const s = since[i];
          if (s !== s) since[i] = tau;
          else if (tau - s > LONG_FOREGROUND) {
            Y[i] = fy[i];
            U[i] = fu[i];
            V[i] = fv[i];
            since[i] = NaN;
            continue;
          }
        } else {
          since[i] = NaN;
        }
        const eta = d < near ? etaBg : etaFg;
        Y[i] += dy > eta ? eta : dy < -eta ? -eta : dy;
        U[i] += du > eta ? eta : du < -eta ? -eta : du;
        V[i] += dv > eta ? eta : dv < -eta ? -eta : dv;
      }
    }
  }
}

export function maskSpill(cov: Float32Array, plan: LanePlan, spillL: Uint8Array, spillR: Uint8Array, r0: number, r1: number): void {
  const { nKeys, nBins, black, left, right } = plan;
  const reach = 2;
  for (let k = 0; k < nKeys; k++) {
    if (!black[k] || !(spillL[k] || spillR[k])) continue;
    const cb = k * nBins;
    const cl = spillL[k] && left[k] >= 0 ? left[k] * nBins : -1;
    const cr = spillR[k] && right[k] >= 0 ? right[k] * nBins : -1;
    let until = -1;
    for (let r = r0; r < r1 + reach; r++) {
      if (r < r1 && ((cl >= 0 && cov[cl + r] >= 0.25) || (cr >= 0 && cov[cr + r] >= 0.25))) {
        for (let q = Math.max(r0, r - reach); q <= r && q < r1; q++) cov[cb + q] = NaN;
        until = r + reach;
      } else if (r <= until && r < r1) {
        cov[cb + r] = NaN;
      }
    }
  }
}
