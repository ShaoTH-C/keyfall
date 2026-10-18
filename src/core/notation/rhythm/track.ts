import type { Regime } from '../../contracts.ts';
import { blockResiduals, continuousGrid, repairGrid, segmentFit, tvFit } from './fit.ts';
import type { Segment } from './fit.ts';
import { cover, posAt, timeAt, uniformGrid } from './grid.ts';
import type { OnsetEvent } from './prep.ts';
import { primePrior, quantize } from './quantize.ts';
import type { QuantSpec } from './quantize.ts';
import { gcd, quantile, robustSd } from './stats.ts';
import { ellisBeats, inducePulse, localPeriod, onsetAutocorrelation, refineLag } from './tempo.ts';

const mod = (a: number, m: number): number => ((a % m) + m) % m;

// positions are integers in 1/PU of a pulse
export const PU = 48;
const REFINE_ITERS = 12;
// lag-1 correlation, humanised playback stays below 0.24
const STEADY_RHO = 0.3;

const PULSE_SPEC: QuantSpec = {
  subdivs: [1, 2, 3, 4, 6, 8],
  beatPrior: primePrior(1.5),
  depthWeight: 2,
  switchCost: 1,
};

export interface Track {
  grid: Float64Array;
  u: Int32Array;
  res: Float64Array;
  sigma: number;
  regime: Regime;
  noisy: boolean;
  segments: Segment[];
  smooth: boolean;
  period: number;
}

function beatDurOf(g: Float64Array): (k: number) => number {
  return (k) => timeAt(g, k + 1) - timeAt(g, k);
}

export function trackPulses(events: OnsetEvent[], sigmaIn: number): Track {
  const t = events.map((e) => e.t);
  const n = events.length;
  if (n < 3) {
    const grid = uniformGrid(t[0] ?? 0, 0.5, Math.max(2, Math.ceil(((t[n - 1] ?? 0) - (t[0] ?? 0)) / 0.5) + 2));
    const u = Int32Array.from(t, (x) => Math.round(posAt(grid, x) * PU));
    return { grid, u, res: new Float64Array(n), sigma: sigmaIn, regime: 'quantised', noisy: false, segments: [], smooth: false, period: 0.5 };
  }
  const ac = onsetAutocorrelation(events, Math.max(0.008, 1.5 * sigmaIn));
  const cands = inducePulse(ac);
  const period = cands.length ? refineLag(ac, cands[0].period) : 0.5;
  const kernel = Math.max(0.008, 1.5 * sigmaIn);
  // tightness 100 is loose, refine does the precise fit
  let beats = ellisBeats(events, localPeriod(events, period, kernel), 100, Math.max(0.01, sigmaIn));
  if (beats.length < 2) beats = [t[0], t[0] + period];
  const grid = cover(Float64Array.from(beats), t[0] - period, t[n - 1] + period).grid;
  return refine(t, grid, sigmaIn, period);
}

export function refine(t: number[], start: Float64Array, sigmaIn: number, period: number): Track {
  const n = t.length;
  let grid = start;
  let sigma = Math.max(sigmaIn, 0.01);
  let w: Float64Array = new Float64Array(n).fill(1);
  let u: Int32Array = new Int32Array(n);
  let q = new Float64Array(n);
  const sig = new Float64Array(n);
  for (let it = 0; it < REFINE_ITERS; it++) {
    grid = cover(grid, t[0] - 0.5 * (grid[1] - grid[0]), t[n - 1] + 0.5 * (grid[grid.length - 1] - grid[grid.length - 2])).grid;
    const x = t.map((ti) => posAt(grid, ti));
    sig.fill(Math.max(sigma, sigmaIn, 0.002));
    const qr = quantize(x, sig, beatDurOf(grid), PULSE_SPEC, PU);
    q = Float64Array.from(qr.u, (v) => v / PU);
    if (q[n - 1] > grid.length - 1) {
      grid = cover(grid, t[0], timeAt(grid, q[n - 1] + 1)).grid;
      u = qr.u;
      continue;
    }
    const noise = Math.max(0.001, robustSd(blockResiduals(q, t, 8)));
    const per = medianInterval(grid);
    const fw = Float64Array.from(qr.u, (v, i) => w[i] / (1 + Math.log2(PU / gcd(mod(v, PU), PU))));
    const next = tvFit(q, t, fw, grid, Math.max(noise, sigmaIn, 0.002) ** 2 / (0.03 * per), 0.002 * per);
    const r = residuals(next, q, t);
    const prevU = u;
    u = qr.u;
    sigma = noise;
    const huber = 2.5 * Math.max(robustSd(r), 0.001);
    w = Float64Array.from(r, (ri) => Math.min(1, huber / Math.max(1e-9, Math.abs(ri))));
    // a repair in the last pass would leave u quantised on the old grid
    const repaired = it < REFINE_ITERS - 1 && monotone(next) ? repairGrid(next) : null;
    if (repaired) {
      grid = repaired;
      continue;
    }
    const stable = it > 0 && sameArray(prevU, u) && maxShift(grid, next) < 0.0005;
    if (monotone(next)) grid = next;
    if (stable) break;
  }
  const nP = grid.length;
  const smoothGrid = grid;
  const rsm = residuals(smoothGrid, q, t);
  const ssm = robustSd(rsm);
  let segments = segmentFit(q, t, w, nP, sigma, 4);
  let gpw = continuousGrid(segments, q, t, w, nP);
  let rpw = residuals(gpw, q, t);
  const quantisedTest = (r: Float64Array) => {
    const a = r.map(Math.abs);
    return quantile(a, 0.5) <= Math.max(0.003, 1.2 * sigmaIn) && quantile(a, 0.9) <= 3 * Math.max(sigmaIn, 0.002);
  };
  let quantised = quantisedTest(rpw);
  const usePw = quantised || robustSd(rpw) <= 1.1 * ssm + 0.001;
  if (usePw) {
    for (let it = 0; it < 3; it++) {
      const x = t.map((ti) => posAt(gpw, ti));
      const qr = quantize(x, sig, beatDurOf(gpw), PULSE_SPEC, PU);
      if (sameArray(qr.u, u)) break;
      u = qr.u;
      q = Float64Array.from(u, (v) => v / PU);
      segments = segmentFit(q, t, w, nP, sigma, 4);
      gpw = continuousGrid(segments, q, t, w, nP);
      rpw = residuals(gpw, q, t);
    }
    quantised = quantisedTest(rpw);
  }
  const steady = quantised || (serialCorrelation(rpw) < STEADY_RHO && nearlyConstant(segments, q));
  return {
    grid: usePw ? gpw : smoothGrid,
    u,
    res: usePw ? rpw : rsm,
    sigma: Math.max(0.001, usePw ? robustSd(rpw) : sigma),
    regime: steady ? 'quantised' : 'performance',
    noisy: !quantised,
    segments,
    smooth: !usePw,
    period: medianInterval(usePw ? gpw : smoothGrid) || period,
  };
}

function nearlyConstant(segs: Segment[], q: Float64Array): boolean {
  const share = segs.map((s) => {
    let k = 0;
    for (let i = 0; i < q.length; i++) if (q[i] >= s.from && q[i] < s.to) k++;
    return k;
  });
  const total = share.reduce((a, b) => a + b, 0);
  if (!total) return true;
  const order = segs.map((_, i) => i).sort((a, b) => segs[a].p - segs[b].p);
  let acc = 0;
  let med = segs[order[0]].p;
  for (const i of order) {
    acc += share[i];
    if (acc >= total / 2) {
      med = segs[i].p;
      break;
    }
  }
  let near = 0;
  segs.forEach((s, i) => {
    if (Math.abs(s.p / med - 1) <= 0.02) near += share[i];
  });
  return near >= 0.95 * total;
}

function serialCorrelation(r: Float64Array): number {
  const c = 2.5 * Math.max(robustSd(r), 1e-6);
  let num = 0;
  let den = 0;
  let prev = 0;
  for (let i = 0; i < r.length; i++) {
    const x = Math.max(-c, Math.min(c, r[i]));
    den += x * x;
    if (i) num += x * prev;
    prev = x;
  }
  return den > 0 ? num / den : 0;
}

function residuals(g: Float64Array, q: Float64Array, t: number[]): Float64Array {
  const r = new Float64Array(q.length);
  for (let i = 0; i < q.length; i++) r[i] = timeAt(g, q[i]) - t[i];
  return r;
}

function medianInterval(g: Float64Array): number {
  const iv = new Float64Array(g.length - 1);
  for (let k = 0; k < iv.length; k++) iv[k] = g[k + 1] - g[k];
  return quantile(iv, 0.5);
}

function monotone(g: Float64Array): boolean {
  for (let k = 1; k < g.length; k++) if (!(g[k] > g[k - 1])) return false;
  return true;
}

function sameArray(a: Int32Array, b: Int32Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function maxShift(a: Float64Array, b: Float64Array): number {
  if (a.length !== b.length) return Infinity;
  let m = 0;
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i]));
  return m;
}
