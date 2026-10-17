export function quantile(xs: ArrayLike<number>, q: number): number {
  const n = xs.length;
  if (!n) return NaN;
  const s = Float64Array.from(xs).sort();
  const pos = q * (n - 1);
  const i = Math.floor(pos);
  const f = pos - i;
  return i + 1 < n ? s[i] * (1 - f) + s[i + 1] * f : s[i];
}

export const median = (xs: ArrayLike<number>): number => quantile(xs, 0.5);

export function robustSd(res: ArrayLike<number>): number {
  const a = new Float64Array(res.length);
  for (let i = 0; i < res.length; i++) a[i] = Math.abs(res[i]);
  return 1.4826 * median(a);
}

export function gcd(a: number, b: number): number {
  a = Math.abs(a);
  b = Math.abs(b);
  while (b) [a, b] = [b, a % b];
  return a;
}

export function lowerBound(xs: ArrayLike<number>, v: number): number {
  let lo = 0;
  let hi = xs.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (xs[m] < v) lo = m + 1;
    else hi = m;
  }
  return lo;
}
