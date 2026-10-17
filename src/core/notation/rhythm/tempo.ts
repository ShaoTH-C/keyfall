import type { OnsetEvent } from './prep.ts';

const BIN = 0.001;
const MIN_LAG = 0.1;
const MAX_LAG = 4.0;

export function onsetAutocorrelation(events: OnsetEvent[], kernelSd: number): Float64Array {
  const nb = Math.round((MAX_LAG - MIN_LAG) / BIN) + 1;
  const a = new Float64Array(nb);
  const reach = 3 * kernelSd;
  const kb = Math.ceil(reach / BIN);
  const kern = new Float64Array(2 * kb + 1);
  for (let i = -kb; i <= kb; i++) kern[i + kb] = Math.exp(-0.5 * ((i * BIN) / kernelSd) ** 2);
  for (let i = 0; i < events.length; i++) {
    const ei = events[i];
    for (let j = i + 1; j < events.length; j++) {
      const d = events[j].t - ei.t;
      if (d > MAX_LAG + reach) break;
      if (d < MIN_LAG - reach) continue;
      const w = ei.sal * events[j].sal;
      const c = Math.round((d - MIN_LAG) / BIN);
      for (let k = Math.max(-kb, -c); k <= kb && c + k < nb; k++) a[c + k] += w * kern[k + kb];
    }
  }
  return a;
}

function lagValue(a: Float64Array, lag: number): number {
  const x = (lag - MIN_LAG) / BIN;
  const i = Math.floor(x);
  if (i < 0 || i + 1 >= a.length) return 0;
  const f = x - i;
  return a[i] * (1 - f) + a[i + 1] * f;
}

// Ellis's TPS2 and TPS3 with a log-Gaussian period prior
export function inducePulse(a: Float64Array, minP = 0.2, maxP = 1.3, tau0 = 0.5, octaves = 0.9): { period: number; score: number }[] {
  const tps = (lag: number) => lagValue(a, lag) * Math.exp(-0.5 * (Math.log2(lag / tau0) / octaves) ** 2);
  const d = 0.004;
  const cand: { period: number; score: number }[] = [];
  let prev2 = -1;
  let prev1 = -1;
  for (let lag = minP; lag <= maxP + 1e-9; lag += BIN) {
    const t2 = tps(lag) + 0.5 * tps(2 * lag) + 0.25 * (tps(2 * lag - d) + tps(2 * lag + d));
    const t3 = tps(lag) + 0.33 * (tps(3 * lag) + tps(3 * lag - d) + tps(3 * lag + d));
    const s = Math.max(t2, t3);
    if (prev1 > prev2 && prev1 >= s) cand.push({ period: lag - BIN, score: prev1 });
    prev2 = prev1;
    prev1 = s;
  }
  cand.sort((x, y) => y.score - x.score);
  return cand;
}

export function refineLag(a: Float64Array, lag: number, halfWidth = 0.02): number {
  let best = lag;
  let bv = -Infinity;
  for (let l = lag - halfWidth; l <= lag + halfWidth; l += BIN) {
    const v = lagValue(a, l);
    if (v > bv) {
      bv = v;
      best = l;
    }
  }
  const y0 = lagValue(a, best - BIN);
  const y1 = bv;
  const y2 = lagValue(a, best + BIN);
  const den = y0 - 2 * y1 + y2;
  return den < 0 ? best + (0.5 * (y0 - y2) / den) * BIN : best;
}

const LOCAL_STEP = Math.log(1.0025);

export function localPeriod(events: OnsetEvent[], p0: number, kernelSd: number, win = 8, hop = 1): (t: number) => number {
  const lo = 0.75 * p0;
  const nb = Math.ceil(Math.log(1.333 / 0.75) / LOCAL_STEP) + 1;
  const first = events[0].t;
  const last = events[events.length - 1].t;
  const centres: number[] = [];
  for (let c = first + win / 2; c < last - win / 2 + hop; c += hop) centres.push(c);
  if (!centres.length) centres.push((first + last) / 2);
  const raw = new Float64Array(centres.length);
  const h = new Float64Array(nb);
  let a = 0;
  for (let w = 0; w < centres.length; w++) {
    const c0 = centres[w] - win / 2;
    const c1 = centres[w] + win / 2;
    while (a < events.length && events[a].t < c0) a++;
    h.fill(0);
    let any = false;
    for (let i = a; i < events.length && events[i].t < c1; i++) {
      for (let j = i + 1; j < events.length && events[j].t < c1; j++) {
        const d = events[j].t - events[i].t;
        if (d > 4.5 * p0) break;
        for (let k = 1; k <= 4; k++) {
          const x = d / k;
          if (x < lo || x > 1.333 * p0) continue;
          const b = Math.log(x / lo) / LOCAL_STEP;
          const sd = (Math.SQRT2 * kernelSd) / k / x / LOCAL_STEP;
          const hw = Math.ceil(3 * sd);
          const wgt = events[i].sal * events[j].sal;
          for (let m = Math.max(0, Math.floor(b) - hw); m <= Math.min(nb - 1, Math.ceil(b) + hw); m++) h[m] += wgt * Math.exp(-0.5 * ((m - b) / sd) ** 2);
          any = true;
        }
      }
    }
    let best = -1;
    let arg = -1;
    for (let m = 0; m < nb; m++) {
      if (h[m] > best) {
        best = h[m];
        arg = m;
      }
    }
    raw[w] = any ? lo * Math.exp(arg * LOCAL_STEP) : w ? raw[w - 1] : p0;
  }
  const per = raw.map((_, w) => {
    const near = Array.from(raw.slice(Math.max(0, w - 2), w + 3)).sort((x, y) => x - y);
    return near[near.length >> 1];
  });
  return (t) => {
    if (per.length === 1 || t <= centres[0]) return per[0];
    if (t >= centres[centres.length - 1]) return per[per.length - 1];
    const x = (t - centres[0]) / hop;
    const i = Math.floor(x);
    return per[i] + (x - i) * (per[i + 1] - per[i]);
  };
}

// beat tracker of Ellis 2007 with a local period
export function ellisBeats(events: OnsetEvent[], periodAt: (t: number) => number, alpha: number, envSd: number): number[] {
  if (!events.length) return [];
  const fs = 200;
  const pFirst = periodAt(events[0].t);
  const pLast = periodAt(events[events.length - 1].t);
  const t0 = events[0].t - 2 * pFirst;
  const t1 = events[events.length - 1].t + 2 * pLast;
  const n = Math.ceil((t1 - t0) * fs) + 1;
  const env = new Float64Array(n);
  let meanSal = 0;
  for (const e of events) meanSal += e.sal;
  meanSal /= events.length;
  const r = Math.ceil(3 * envSd * fs);
  for (const e of events) {
    const c = (e.t - t0) * fs;
    const ci = Math.round(c);
    for (let k = ci - r; k <= ci + r; k++) {
      if (k < 0 || k >= n) continue;
      const z = (k - c) / (envSd * fs);
      env[k] += (e.sal / meanSal) * Math.exp(-0.5 * z * z);
    }
  }
  let maxHi = 1;
  const pS = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    pS[i] = periodAt(t0 + i / fs) * fs;
    maxHi = Math.max(maxHi, Math.round(2 * pS[i]));
  }
  const logd = new Float64Array(maxHi + 1);
  for (let d = 1; d <= maxHi; d++) logd[d] = Math.log(d);
  const cum = Float64Array.from(env);
  const back = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    const lp = Math.log(pS[i]);
    const lo = Math.max(1, Math.round(pS[i] / 2));
    const top = Math.min(Math.round(2 * pS[i]), i);
    let best = -Infinity;
    let arg = -1;
    for (let d = lo; d <= top; d++) {
      const x = logd[d] - lp;
      const s = cum[i - d] - alpha * x * x;
      if (s > best) {
        best = s;
        arg = i - d;
      }
    }
    if (arg >= 0) {
      cum[i] = env[i] + best;
      back[i] = arg;
    }
  }
  let end = n - 1;
  for (let k = Math.max(0, n - 1 - Math.round(2 * pS[n - 1])); k < n; k++) if (cum[k] > cum[end]) end = k;
  const beats: number[] = [];
  for (let i = end; i >= 0; i = back[i]) beats.push(t0 + i / fs);
  beats.reverse();
  return beats;
}
