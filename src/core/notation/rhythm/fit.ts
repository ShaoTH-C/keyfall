import { lowerBound } from './stats.ts';

export interface Segment {
  from: number;
  to: number;
  // t = a + p * q
  a: number;
  p: number;
}

// BIC-penalised change-point DP, q must be ascending
export function segmentFit(
  q: ArrayLike<number>,
  t: ArrayLike<number>,
  w: ArrayLike<number>,
  nPulses: number,
  sigma: number,
  minLen: number,
  penaltyScale = 1.5,
): Segment[] {
  const n = q.length;
  const P = new Float64Array((n + 1) * 6);
  for (let i = 0; i < n; i++) {
    const o = i * 6;
    const wi = w[i];
    P[o + 6] = P[o] + wi;
    P[o + 7] = P[o + 1] + wi * q[i];
    P[o + 8] = P[o + 2] + wi * q[i] * q[i];
    P[o + 9] = P[o + 3] + wi * t[i];
    P[o + 10] = P[o + 4] + wi * q[i] * t[i];
    P[o + 11] = P[o + 5] + wi * t[i] * t[i];
  }
  const idx = new Int32Array(nPulses + 1);
  for (let k = 0; k <= nPulses; k++) idx[k] = k === nPulses ? n : lowerBound(q, k - 1e-9);
  const stats = (s: number, e: number) => {
    const a = idx[s] * 6;
    const b = idx[e] * 6;
    return [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2], P[b + 3] - P[a + 3], P[b + 4] - P[a + 4], P[b + 5] - P[a + 5]];
  };
  const sse = (s: number, e: number): number => {
    const a = idx[s] * 6;
    const c = idx[e] * 6;
    const m = P[c] - P[a];
    if (m <= 0) return 0;
    const sx = P[c + 1] - P[a + 1];
    const sxx = P[c + 2] - P[a + 2];
    const sy = P[c + 3] - P[a + 3];
    const sxy = P[c + 4] - P[a + 4];
    const syy = P[c + 5] - P[a + 5];
    const vx = sxx - (sx * sx) / m;
    const cxy = sxy - (sx * sy) / m;
    const vy = syy - (sy * sy) / m;
    return Math.max(0, vx > 1e-9 ? vy - (cxy * cxy) / vx : vy);
  };
  const s2 = sigma * sigma;
  const pen = penaltyScale * 2 * Math.log(Math.max(n, 2));
  const len = Math.min(minLen, nPulses);
  const cost = new Float64Array(nPulses + 1).fill(Infinity);
  const from = new Int32Array(nPulses + 1).fill(-1);
  cost[0] = 0;
  // PELT (Killick et al. 2012)
  let cands: number[] = [0];
  const tried = new Float64Array(nPulses + 1);
  for (let e = 1; e <= nPulses; e++) {
    for (const s of cands) {
      tried[s] = NaN;
      if (e - s < len || (s > 0 && e < nPulses && idx[e] - idx[s] < 3)) continue;
      const c = cost[s] + sse(s, e) / s2;
      tried[s] = c;
      if (c + pen < cost[e]) {
        cost[e] = c + pen;
        from[e] = s;
      }
    }
    cands = cands.filter((s) => !(tried[s] > cost[e]));
    if (Number.isFinite(cost[e])) cands.push(e);
  }
  const bounds: [number, number][] = [];
  for (let e = nPulses; e > 0; e = from[e]) {
    if (from[e] < 0) {
      bounds.unshift([0, e]);
      break;
    }
    bounds.unshift([from[e], e]);
  }
  const globalP = lineOf(stats(0, nPulses)).p;
  return bounds.map(([s, e]) => {
    const st = stats(s, e);
    const line = lineOf(st, globalP);
    return { from: s, to: e, a: line.a, p: line.p };
  });
}

function lineOf(st: number[], fallbackP = NaN): { a: number; p: number } {
  const [m, sx, sxx, sy, sxy] = st;
  if (m <= 0) return { a: 0, p: fallbackP };
  const vx = sxx - (sx * sx) / m;
  const p = vx > 1e-9 ? (sxy - (sx * sy) / m) / vx : fallbackP;
  return { a: (sy - p * sx) / m, p };
}

export function blockResiduals(q: ArrayLike<number>, t: ArrayLike<number>, block: number): Float64Array {
  const r = new Float64Array(q.length);
  for (let a = 0; a < q.length; ) {
    const end = (Math.floor(q[a] / block) + 1) * block;
    let b = a;
    let sx = 0;
    let sy = 0;
    let sxx = 0;
    let sxy = 0;
    while (b < q.length && q[b] < end) {
      sx += q[b];
      sy += t[b];
      sxx += q[b] * q[b];
      sxy += q[b] * t[b];
      b++;
    }
    const m = b - a;
    const vx = sxx - (sx * sx) / m;
    const p = m > 2 && vx > 1e-9 ? (sxy - (sx * sy) / m) / vx : NaN;
    for (let i = a; i < b; i++) r[i] = Number.isNaN(p) ? 0 : sy / m + p * (q[i] - sx / m) - t[i];
    a = b;
  }
  return r;
}

export function continuousGrid(segs: Segment[], q: ArrayLike<number>, t: ArrayLike<number>, w: ArrayLike<number>, nPulses: number): Float64Array {
  const knots = [...segs.map((s) => s.from), nPulses - 1];
  const m = knots.length;
  const g = new Float64Array(nPulses);
  if (m < 2 || nPulses < 2) {
    for (const s of segs) for (let k = s.from; k < s.to && k < nPulses; k++) g[k] = s.a + s.p * k;
    return g;
  }
  const lineAt = (k: number) => {
    const s = segs.find((x) => k >= x.from && k < x.to) ?? segs[segs.length - 1];
    return s.a + s.p * k;
  };
  const diag = new Float64Array(m);
  const off = new Float64Array(m);
  const rhs = new Float64Array(m);
  let j = 0;
  for (let i = 0; i < q.length; i++) {
    while (j + 2 < m && q[i] >= knots[j + 1]) j++;
    const f = Math.min(1, Math.max(0, (q[i] - knots[j]) / (knots[j + 1] - knots[j])));
    diag[j] += w[i] * (1 - f) * (1 - f);
    diag[j + 1] += w[i] * f * f;
    off[j] += w[i] * f * (1 - f);
    rhs[j] += w[i] * (1 - f) * t[i];
    rhs[j + 1] += w[i] * f * t[i];
  }
  const ridge = 1e-6;
  for (let k = 0; k < m; k++) {
    diag[k] += ridge;
    rhs[k] += ridge * lineAt(knots[k]);
  }
  const c = new Float64Array(m);
  const d = new Float64Array(m);
  c[0] = off[0] / diag[0];
  d[0] = rhs[0] / diag[0];
  for (let k = 1; k < m; k++) {
    const den = diag[k] - off[k - 1] * c[k - 1];
    c[k] = off[k] / den;
    d[k] = (rhs[k] - off[k - 1] * d[k - 1]) / den;
  }
  const tau = new Float64Array(m);
  tau[m - 1] = d[m - 1];
  for (let k = m - 2; k >= 0; k--) tau[k] = d[k] - c[k] * tau[k + 1];
  for (let k = 0; k + 1 < m; k++) {
    const p = (tau[k + 1] - tau[k]) / (knots[k + 1] - knots[k]);
    segs[k].p = p;
    segs[k].a = tau[k] - p * knots[k];
    for (let x = knots[k]; x <= knots[k + 1]; x++) g[x] = tau[k] + (x - knots[k]) * p;
  }
  return g;
}

function smoothFit(
  q: ArrayLike<number>,
  t: ArrayLike<number>,
  w: ArrayLike<number>,
  prior: Float64Array,
  lambda: number | Float64Array,
): Float64Array {
  const n = prior.length;
  const d0 = new Float64Array(n);
  const d1 = new Float64Array(n);
  const d2 = new Float64Array(n);
  const b = new Float64Array(n);
  for (let i = 0; i < q.length; i++) {
    let k = Math.floor(q[i]);
    let f = q[i] - k;
    if (k < 0) {
      k = 0;
      f = 0;
    } else if (k >= n - 1) {
      k = n - 2;
      f = 1;
    }
    const a0 = 1 - f;
    const a1 = f;
    const wi = w[i];
    d0[k] += wi * a0 * a0;
    d0[k + 1] += wi * a1 * a1;
    d1[k] += wi * a0 * a1;
    b[k] += wi * a0 * t[i];
    b[k + 1] += wi * a1 * t[i];
  }
  let lmax = 0;
  for (let k = 1; k < n - 1; k++) {
    const l = typeof lambda === 'number' ? lambda : lambda[k];
    lmax = Math.max(lmax, l);
    d0[k - 1] += l;
    d0[k] += 4 * l;
    d0[k + 1] += l;
    d1[k - 1] -= 2 * l;
    d1[k] -= 2 * l;
    d2[k - 1] += l;
  }
  const eps = 1e-6 * (lmax + 1);
  for (let k = 0; k < n; k++) {
    d0[k] += eps;
    b[k] += eps * prior[k];
  }
  return solvePenta(d0, d1, d2, b);
}

// total variation by iteratively reweighted least squares
export function tvFit(
  q: ArrayLike<number>,
  t: ArrayLike<number>,
  w: ArrayLike<number>,
  init: Float64Array,
  lambda: number,
  eps: number,
  iters = 6,
): Float64Array {
  const n = init.length;
  let tau = init;
  const lam = new Float64Array(n);
  for (let it = 0; it < iters; it++) {
    for (let k = 1; k < n - 1; k++) lam[k] = lambda / Math.hypot(tau[k + 1] - 2 * tau[k] + tau[k - 1], eps);
    tau = smoothFit(q, t, w, init, lam);
  }
  return tau;
}

// LDL^T, needs SPD
function solvePenta(d0: Float64Array, d1: Float64Array, d2: Float64Array, b: Float64Array): Float64Array {
  const n = d0.length;
  const D = new Float64Array(n);
  const l1 = new Float64Array(n);
  const l2 = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    let dk = d0[k];
    if (k >= 1) dk -= l1[k - 1] * l1[k - 1] * D[k - 1];
    if (k >= 2) dk -= l2[k - 2] * l2[k - 2] * D[k - 2];
    D[k] = dk;
    let o1 = d1[k];
    if (k >= 1) o1 -= l2[k - 1] * l1[k - 1] * D[k - 1];
    l1[k] = k + 1 < n ? o1 / dk : 0;
    l2[k] = k + 2 < n ? d2[k] / dk : 0;
  }
  const y = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    let v = b[k];
    if (k >= 1) v -= l1[k - 1] * y[k - 1];
    if (k >= 2) v -= l2[k - 2] * y[k - 2];
    y[k] = v;
  }
  const x = new Float64Array(n);
  for (let k = n - 1; k >= 0; k--) {
    let v = y[k] / D[k];
    if (k + 1 < n) v -= l1[k] * x[k + 1];
    if (k + 2 < n) v -= l2[k] * x[k + 2];
    x[k] = v;
  }
  return x;
}

export function repairGrid(g: Float64Array): Float64Array | null {
  const n = g.length;
  if (n < 4) return null;
  const iv = new Float64Array(n - 1);
  for (let k = 0; k < n - 1; k++) iv[k] = g[k + 1] - g[k];
  const out: number[] = [g[0]];
  let changed = false;
  for (let k = 0; k < n - 1; k++) {
    const lo = Math.max(0, k - 6);
    const hi = Math.min(n - 1, k + 7);
    const win: number[] = [];
    for (let j = lo; j < hi; j++) if (j !== k) win.push(iv[j]);
    win.sort((a, b) => a - b);
    const m = win[win.length >> 1];
    const r = iv[k] / m;
    if (r > 1.6) {
      const parts = Math.round(r);
      for (let j = 1; j < parts; j++) out.push(g[k] + (iv[k] * j) / parts);
      out.push(g[k + 1]);
      changed = true;
      continue;
    }
    const merged = k + 2 < n ? (iv[k] + iv[k + 1]) / m : 0;
    if (r < 0.55 && merged > 0.75 && merged < 1.35) {
      out.push(g[k + 2]);
      k++;
      changed = true;
    } else out.push(g[k + 1]);
  }
  return changed && out.length >= 2 ? Float64Array.from(out) : null;
}
