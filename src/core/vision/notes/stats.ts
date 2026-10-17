export function median(xs: ArrayLike<number>): number {
  const n = xs.length;
  if (!n) return NaN;
  const s = Float64Array.from(xs).sort();
  return n % 2 ? s[n >> 1] : (s[(n >> 1) - 1] + s[n >> 1]) / 2;
}

export function quantileSorted(s: ArrayLike<number>, q: number): number {
  const n = s.length;
  if (!n) return NaN;
  const p = Math.min(n - 1, Math.max(0, q * (n - 1)));
  const i = Math.floor(p);
  const f = p - i;
  return i + 1 < n ? s[i] * (1 - f) + s[i + 1] * f : s[i];
}

export function otsu(hist: ArrayLike<number>): number {
  const n = hist.length;
  let total = 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    total += hist[i];
    sum += i * hist[i];
  }
  if (total <= 0) return n >> 1;
  let w0 = 0;
  let s0 = 0;
  let best = -1;
  let runA = 1;
  let runB = 1;
  for (let t = 1; t < n; t++) {
    w0 += hist[t - 1];
    s0 += (t - 1) * hist[t - 1];
    const w1 = total - w0;
    if (w0 <= 0 || w1 <= 0) continue;
    const m0 = s0 / w0;
    const m1 = (sum - s0) / w1;
    const v = w0 * w1 * (m1 - m0) * (m1 - m0);
    if (v > best * (1 + 1e-9)) {
      best = v;
      runA = runB = t;
    } else if (v >= best * (1 - 1e-9)) {
      runB = t;
    }
  }
  return Math.round((runA + runB) / 2);
}

export function hueDist(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

export function circularMean(deg: ArrayLike<number>, w?: ArrayLike<number>): number {
  let x = 0;
  let y = 0;
  for (let i = 0; i < deg.length; i++) {
    const r = (deg[i] * Math.PI) / 180;
    const wi = w ? w[i] : 1;
    x += wi * Math.cos(r);
    y += wi * Math.sin(r);
  }
  if (Math.hypot(x, y) < 1e-12) return NaN;
  const h = (Math.atan2(y, x) * 180) / Math.PI;
  return h < 0 ? h + 360 : h;
}

export function pearson(x: ArrayLike<number>, y: ArrayLike<number>): number {
  const n = x.length;
  if (n < 3) return 0;
  let mx = 0;
  let my = 0;
  for (let i = 0; i < n; i++) {
    mx += x[i];
    my += y[i];
  }
  mx /= n;
  my /= n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    const a = x[i] - mx;
    const b = y[i] - my;
    sxy += a * b;
    sxx += a * a;
    syy += b * b;
  }
  return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : 0;
}

export function lowerBound(xs: ArrayLike<number>, n: number, v: number): number {
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] < v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function nmi(a: ArrayLike<number>, b: ArrayLike<number>): number {
  const n = a.length;
  if (!n) return 0;
  const joint = new Map<number, number>();
  const pa = new Map<number, number>();
  const pb = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    const key = a[i] * 4096 + b[i];
    joint.set(key, (joint.get(key) ?? 0) + 1);
    pa.set(a[i], (pa.get(a[i]) ?? 0) + 1);
    pb.set(b[i], (pb.get(b[i]) ?? 0) + 1);
  }
  const ent = (m: Map<number, number>) => {
    let h = 0;
    for (const c of m.values()) h -= (c / n) * Math.log(c / n);
    return h;
  };
  const ha = ent(pa);
  const hb = ent(pb);
  let mi = 0;
  for (const [key, c] of joint) {
    const x = Math.floor(key / 4096);
    const y = key - x * 4096;
    mi += (c / n) * Math.log((c * n) / ((pa.get(x) as number) * (pb.get(y) as number)));
  }
  return ha + hb > 0 ? (2 * mi) / (ha + hb) : 0;
}
