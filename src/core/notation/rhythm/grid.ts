import { lowerBound } from './stats.ts';

// g[i] is the time of pulse i, n >= 2

export function timeAt(g: Float64Array, q: number): number {
  const n = g.length;
  if (q <= 0) return g[0] + q * (g[1] - g[0]);
  if (q >= n - 1) return g[n - 1] + (q - (n - 1)) * (g[n - 1] - g[n - 2]);
  const k = Math.floor(q);
  return g[k] + (q - k) * (g[k + 1] - g[k]);
}

export function posAt(g: Float64Array, t: number): number {
  const n = g.length;
  if (t <= g[0]) return (t - g[0]) / (g[1] - g[0]);
  if (t >= g[n - 1]) return n - 1 + (t - g[n - 1]) / (g[n - 1] - g[n - 2]);
  const k = lowerBound(g, t) - 1;
  return k + (t - g[k]) / (g[k + 1] - g[k]);
}

export function cover(g: Float64Array, t0: number, t1: number): { grid: Float64Array; shift: number } {
  const n = g.length;
  const p0 = g[1] - g[0];
  const p1 = g[n - 1] - g[n - 2];
  const pre = t0 < g[0] ? Math.ceil((g[0] - t0) / p0 - 1e-9) : 0;
  const post = t1 > g[n - 1] ? Math.ceil((t1 - g[n - 1]) / p1 - 1e-9) : 0;
  if (!pre && !post) return { grid: g, shift: 0 };
  const out = new Float64Array(pre + n + post);
  for (let i = 0; i < pre; i++) out[i] = g[0] - (pre - i) * p0;
  out.set(g, pre);
  for (let i = 1; i <= post; i++) out[pre + n - 1 + i] = g[n - 1] + i * p1;
  return { grid: out, shift: pre };
}

export function uniformGrid(t0: number, period: number, n: number): Float64Array {
  const g = new Float64Array(Math.max(2, n));
  for (let i = 0; i < g.length; i++) g[i] = t0 + i * period;
  return g;
}
