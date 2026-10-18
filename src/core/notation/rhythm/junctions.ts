import { posAt, timeAt } from './grid.ts';
import { clusterOnsets } from './prep.ts';
import type { RNote } from './prep.ts';
import { gcd, median, quantile, robustSd } from './stats.ts';
import { PU, refine } from './track.ts';
import type { Track } from './track.ts';

const JUNCTION_GAP = 0.002;
// jitter sds per slot, below this a split and a re-strike look alike
const SEPARATION = 4;
const MIN_JUNCTIONS = 12;
const USED = 0.05;
const MIN_STREAM = 30;
const OUTLIERS = 0.02;
const TAIL = 2.5;

// a real re-strike lands on the grid, a false split anywhere
export function findFalseJunctions(notes: RNote[], track: Track, sigmaIn: number): Set<number> {
  const lastByPitch = new Map<number, RNote>();
  const cand: number[] = [];
  notes.forEach((n, i) => {
    const prev = lastByPitch.get(n.pitch);
    if (prev && Math.abs(n.on - prev.off) <= JUNCTION_GAP) cand.push(i);
    if (!prev || n.off > prev.off) lastByPitch.set(n.pitch, n);
  });
  const merge = new Set<number>();
  if (cand.length < MIN_JUNCTIONS) return merge;
  const isCand = new Set(cand);
  // copies, clustering rewrites each note's event index
  const rest = notes.filter((_, i) => !isCand.has(i)).map((n) => ({ ...n }));
  const events = clusterOnsets(rest, 0, 0.05);
  if (events.length < 8) return merge;
  const ref = refine(events.map((e) => e.t), track.grid, sigmaIn, track.period);
  const den = Array.from(ref.u, (v) => PU / gcdPU(v));
  const binary = [1, ...[2, 4, 8].filter((d) => den.filter((x) => x === d).length >= USED * den.length)];
  const fine = Math.max(...binary);
  const ternary = new Map<number, number>();
  ref.u.forEach((v, e) => {
    if (den[e] % 3) return;
    const k = Math.floor(v / PU);
    ternary.set(k, Math.max(ternary.get(k) ?? 0, den[e]));
  });
  const common = [3, 6].filter((d) => den.filter((x) => x === d).length >= USED * den.length);
  const tupletAt = (k: number) => Math.max(ternary.get(k) ?? 0, ...common);
  const residual = (t: number) => {
    const x = posAt(ref.grid, t);
    const k = Math.floor(x);
    const tk = tupletAt(k);
    const subs = tk ? [fine, tk] : [fine];
    let best = Infinity;
    for (const s of subs) {
      const r = x - Math.round(x * s) / s;
      if (Math.abs(r) < Math.abs(best)) best = r;
    }
    const slots = subs.length > 1 ? subs[0] + subs[1] - gcd(subs[0], subs[1]) : subs[0];
    const dur = timeAt(ref.grid, k + 1) - timeAt(ref.grid, k);
    return { r: best * dur, width: dur / slots };
  };
  const byStream: [number[], number[]] = [[], []];
  const sig: [number[], number[]] = [[], []];
  for (const n of rest) {
    byStream[n.upper ? 1 : 0].push(residual(n.on).r);
    sig[n.upper ? 1 : 0].push(n.sigma);
  }
  const pooled = [...byStream[0], ...byStream[1]];
  const centre = median(pooled);
  const spread = robustSd(pooled.map((x) => x - centre));
  const density = byStream.map((own, s) => {
    const xs = Float64Array.from(own.length >= MIN_STREAM ? own : pooled).sort();
    const iqr = quantile(xs, 0.75) - quantile(xs, 0.25);
    const mid = median(xs);
    const sd = robustSd(xs.map((x) => x - mid));
    const h = Math.max(0.002, 0.5 * spread, 0.9 * Math.min(sd, iqr / 1.34) * xs.length ** -0.2);
    const typical = median(sig[s].length ? sig[s] : [sigmaIn]);
    return (x: number, sigma: number, width: number) => {
      const w = Math.sqrt(h * h + Math.max(0, sigma * sigma - typical * typical));
      let sum = 0;
      for (let i = 0; i < xs.length; i++) {
        const z = (x - xs[i]) / w;
        if (z < 6 && z > -6) sum += Math.exp(-0.5 * z * z);
      }
      return (1 - OUTLIERS) * (sum / (xs.length * w * Math.sqrt(2 * Math.PI))) + OUTLIERS / width;
    };
  });
  const located = cand.map((i) => ({ i, ...residual(notes[i].on) }));
  const width = median(located.map((c) => c.width));
  if (width < SEPARATION * spread) return merge;
  const mids = byStream.map((own) => median(own.length >= MIN_STREAM ? own : pooled));
  const cut = TAIL * spread;
  const far = (r: number, upper: boolean) => Math.abs(r - mids[upper ? 1 : 0]) > cut;
  let tail = 0;
  for (const n of rest) if (far(residual(n.on).r, n.upper)) tail++;
  const k = located.filter((c) => far(c.r, notes[c.i].upper)).length;
  if (binomialTail(k, located.length, Math.max(1, tail) / rest.length) > 0.01) return merge;
  const cs = located.map((c) => {
    const n = notes[c.i];
    return { i: c.i, flat: 1 / c.width, real: density[n.upper ? 1 : 0](c.r, n.sigma, c.width) };
  });
  let rate = 0.5;
  for (let it = 0; it < 100; it++) {
    let sum = 0;
    for (const c of cs) sum += (rate * c.flat) / (rate * c.flat + (1 - rate) * c.real);
    const next = Math.min(0.999, Math.max(0.001, sum / cs.length));
    const done = Math.abs(next - rate) < 1e-5;
    rate = next;
    if (done) break;
  }
  for (const c of cs) if (rate * c.flat > (1 - rate) * c.real) merge.add(c.i);
  return merge;
}

const gcdPU = (v: number): number => gcd(((v % PU) + PU) % PU, PU);

function binomialTail(k: number, n: number, p: number): number {
  if (k <= 0) return 1;
  let logC = 0;
  let sum = 0;
  for (let j = 0; j <= n; j++) {
    if (j > 0) logC += Math.log((n - j + 1) / j);
    if (j >= k) sum += Math.exp(logC + j * Math.log(p) + (n - j) * Math.log1p(-p));
  }
  return Math.min(1, sum);
}

export function applyJunctions(notes: RNote[], merge: Set<number>): RNote[] {
  const open = new Map<number, RNote>();
  const out: RNote[] = [];
  notes.forEach((n, i) => {
    const prev = open.get(n.pitch);
    if (merge.has(i) && prev) {
      prev.off = Math.max(prev.off, n.off);
      return;
    }
    out.push(n);
    open.set(n.pitch, n);
  });
  return out;
}
