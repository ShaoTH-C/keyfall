// t_ref = a * t_est + b
import type { EvalNote } from './metrics.ts';
import { quantile } from './metrics.ts';

export interface Alignment {
  a: number;
  b: number;
  pairs: number;
  residualMs: { median: number; p95: number };
  support: number;
}

export interface AlignOptions {
  maxLag?: number; // s
  bin?: number; // s
  rates?: number[];
  tol?: number; // s
}

function byPitch(notes: EvalNote[]): Map<number, number[]> {
  const m = new Map<number, number[]>();
  for (const n of notes) {
    const a = m.get(n.pitch);
    if (a) a.push(n.onset);
    else m.set(n.pitch, [n.onset]);
  }
  for (const a of m.values()) a.sort((x, y) => x - y);
  return m;
}

function nearest(sorted: number[], x: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (sorted[m] < x) lo = m + 1;
    else hi = m;
  }
  if (lo === 0) return sorted[0];
  if (lo === sorted.length) return sorted[lo - 1];
  return x - sorted[lo - 1] < sorted[lo] - x ? sorted[lo - 1] : sorted[lo];
}

function lsq(pts: [number, number][]): { a: number; b: number } | null {
  const n = pts.length;
  if (n < 2) return null;
  let mx = 0;
  let my = 0;
  for (const [x, y] of pts) {
    mx += x;
    my += y;
  }
  mx /= n;
  my /= n;
  let sxy = 0;
  let sxx = 0;
  for (const [x, y] of pts) {
    sxy += (x - mx) * (y - my);
    sxx += (x - mx) ** 2;
  }
  if (!(sxx > 0)) return null;
  const a = sxy / sxx;
  return { a, b: my - a * mx };
}

const DEFAULT_RATES = Array.from({ length: 41 }, (_, i) => 0.99 + i * 0.0005);

export function alignNotes(ref: EvalNote[], est: EvalNote[], opts: AlignOptions = {}): Alignment {
  const maxLag = opts.maxLag ?? 30;
  const bin = opts.bin ?? 0.01;
  const tol = opts.tol ?? 0.05;
  const R = byPitch(ref);
  const E = byPitch(est);
  const nb = Math.ceil((2 * maxLag) / bin) + 1;
  const hist = new Float64Array(nb);
  let best = { a: 1, b: 0, votes: 0 };
  for (const a of opts.rates ?? DEFAULT_RATES) {
    hist.fill(0);
    for (const [p, es] of E) {
      const rs = R.get(p);
      if (!rs) continue;
      for (const te of es) {
        for (const tr of rs) {
          const d = tr - a * te;
          if (d < -maxLag) continue;
          if (d > maxLag) break;
          hist[Math.round((d + maxLag) / bin)]++;
        }
      }
    }
    for (let k = 1; k + 1 < nb; k++) {
      const v = hist[k - 1] + hist[k] + hist[k + 1];
      if (v > best.votes) best = { a, b: k * bin - maxLag, votes: v };
    }
  }
  let { a, b } = best;
  let used = 0;
  let res: number[] = [];
  for (let iter = 0; iter < 4; iter++) {
    const win = iter === 0 ? Math.max(tol, 3 * bin) : tol;
    const pts: [number, number][] = [];
    for (const n of est) {
      const rs = R.get(n.pitch);
      if (!rs) continue;
      const pred = a * n.onset + b;
      const tr = nearest(rs, pred);
      if (Math.abs(tr - pred) <= win) pts.push([n.onset, tr]);
    }
    if (pts.length < 2) break;
    const resid = pts.map(([x, y]) => y - (a * x + b));
    const med = quantile(resid, 0.5);
    const mad = Math.max(0.002, quantile(resid.map((r) => Math.abs(r - med)), 0.5));
    const kept = pts.filter((_, i) => Math.abs(resid[i] - med) <= 4 * mad);
    const fit = kept.length >= 10 ? lsq(kept) : null;
    if (fit) ({ a, b } = fit);
    else b += med;
    used = kept.length;
    res = kept.map(([x, y]) => Math.abs(y - (a * x + b)) * 1000);
  }
  return {
    a,
    b,
    pairs: used,
    residualMs: { median: quantile(res, 0.5), p95: quantile(res, 0.95) },
    support: best.votes / Math.max(1, Math.min(ref.length, est.length)),
  };
}

export function applyAlignment<T extends EvalNote>(notes: T[], al: Pick<Alignment, 'a' | 'b'>): T[] {
  return notes.map((n) => ({ ...n, onset: al.a * n.onset + al.b, offset: al.a * n.offset + al.b }));
}
