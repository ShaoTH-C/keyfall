import { chroma, hueDeg } from '../../color.ts';
import type { Calibration } from '../keyboard.ts';
import type { KeySeries } from '../types.ts';
import { hueDist, median, otsu, quantileSorted } from './stats.ts';

export type EdgeKind = 'rise' | 'fall' | 'colour' | 'gap' | 'clip';

export interface KeySegment {
  key: number;
  // frames, inclusive
  i0: number;
  i1: number;
  on: number;
  off: number;
  onSigma: number;
  offSigma: number;
  onKind: EdgeKind;
  offKind: EdgeKind;
  frames: number;
  strength: number;
  dims: { on: number; off: number }[];
}

export interface KeyLight {
  idle: Float32Array;
  deviation: Float32Array;
  tOn: Float32Array;
  dt: number;
  usable: Uint8Array;
  segments: KeySegment[][];
  dims: number[][];
  eventFrames: number;
}

export const KEY_LIGHT = {
  floorMax: 0.08,
  floorMin: 0.05,
  noiseFactor: 15,
  offRatio: 0.6,
  eventKeys: 12,
  eventFraction: 0.3,
  maxIdleSamples: 4096,
  priorDist: 0.05,
  priorNear: 0.04,
  priorShare: 0.08,
  colourBreakDeg: 40,
  colourMinChroma: 0.03,
  clipSigma: 1,
  // the other hand's glow pulls the mean of a long note
  medianColourSeconds: 1,
  dimRatio: 0.5,
  dimFrames: 2,
};

function dist(lab: Float32Array, o: number, idle: Float32Array, q: number): number {
  const dl = lab[o] - idle[q];
  const da = lab[o + 1] - idle[q + 1];
  const db = lab[o + 2] - idle[q + 2];
  return Math.sqrt(dl * dl + da * da + db * db);
}

export function okAt(ks: KeySeries, kl: KeyLight, i: number, k: number): boolean {
  if (!kl.usable[i]) return false;
  const o = (i * ks.nKeys + k) * 3;
  return Number.isFinite(ks.lab[o] + ks.lab[o + 1] + ks.lab[o + 2]);
}

export function strengthIn(ks: KeySeries, kl: KeyLight, k: number, ia: number, ib: number): number {
  const d: number[] = [];
  for (let i = Math.max(0, ia); i <= ib && i < ks.n; i++) if (okAt(ks, kl, i, k)) d.push(dist(ks.lab, (i * ks.nKeys + k) * 3, kl.idle, k * 3));
  return median(d);
}

function frameInterval(ks: KeySeries): number {
  const diffs: number[] = [];
  for (let i = 1; i < ks.n; i++) if (!ks.invalid[i] && !ks.invalid[i - 1]) diffs.push(ks.times[i] - ks.times[i - 1]);
  const dt = median(diffs);
  return Number.isFinite(dt) && dt > 0 ? dt : 1 / 30;
}

function refineIdle(L: Float64Array, A: Float64Array, B: Float64Array, m: number, start: number[]): number[] {
  let c = start;
  const d = new Float64Array(m);
  const sel = [new Float64Array(m), new Float64Array(m), new Float64Array(m)];
  for (let it = 0; it < 4; it++) {
    for (let j = 0; j < m; j++) d[j] = Math.hypot(L[j] - c[0], A[j] - c[1], B[j] - c[2]);
    const sorted = Float64Array.from(d).sort();
    let tau = Math.min(0.05, Math.max(0.012, 2.5 * quantileSorted(sorted, 0.5)));
    let count = 0;
    for (let j = 0; j < m; j++) if (d[j] < tau) count++;
    if (count < Math.max(8, 0.1 * m)) tau = quantileSorted(sorted, 0.25) + 1e-9;
    count = 0;
    for (let j = 0; j < m; j++) {
      if (d[j] > tau) continue;
      sel[0][count] = L[j];
      sel[1][count] = A[j];
      sel[2][count] = B[j];
      count++;
    }
    if (!count) break;
    c = [median(sel[0].subarray(0, count)), median(sel[1].subarray(0, count)), median(sel[2].subarray(0, count))];
  }
  return c;
}

function typeIdle(idle: Float32Array, black: boolean[], type: boolean): number[] {
  const ofType = black.map((b, k) => (b === type && Number.isFinite(idle[k * 3]) ? k : -1)).filter((k) => k >= 0);
  return ofType.length < 3 ? [NaN, NaN, NaN] : [0, 1, 2].map((c) => median(ofType.map((k) => idle[k * 3 + c])));
}

export function idleColours(ks: KeySeries, usable: Uint8Array, black: boolean[]): Float32Array {
  const { nKeys, n, lab } = ks;
  const frames: number[] = [];
  let total = 0;
  for (let i = 0; i < n; i++) if (usable[i]) total++;
  const stride = Math.max(1, Math.ceil(total / KEY_LIGHT.maxIdleSamples));
  for (let i = 0, j = 0; i < n; i++) if (usable[i] && j++ % stride === 0) frames.push(i);
  const idle = new Float32Array(nKeys * 3).fill(NaN);
  if (!frames.length) return idle;
  const L = new Float64Array(frames.length);
  const A = new Float64Array(frames.length);
  const B = new Float64Array(frames.length);
  let m = 0;
  const gather = (k: number) => {
    m = 0;
    for (const i of frames) {
      const o = (i * nKeys + k) * 3;
      if (!Number.isFinite(lab[o] + lab[o + 1] + lab[o + 2])) continue;
      L[m] = lab[o];
      A[m] = lab[o + 1];
      B[m] = lab[o + 2];
      m++;
    }
    return m > 0;
  };
  const refine = (start: number[]) => refineIdle(L.subarray(0, m), A.subarray(0, m), B.subarray(0, m), m, start);
  for (let k = 0; k < nKeys; k++) {
    if (gather(k)) idle.set(refine([median(L.subarray(0, m)), median(A.subarray(0, m)), median(B.subarray(0, m))]), k * 3);
  }
  // a key held most of the time converges on its lit colour
  for (const type of [false, true]) {
    const prior = typeIdle(idle, black, type);
    if (!Number.isFinite(prior[0])) continue;
    for (let k = 0; k < nKeys; k++) {
      if (black[k] !== type || !Number.isFinite(idle[k * 3])) continue;
      if (Math.hypot(idle[k * 3] - prior[0], idle[k * 3 + 1] - prior[1], idle[k * 3 + 2] - prior[2]) <= KEY_LIGHT.priorDist) continue;
      gather(k);
      let near = 0;
      for (let j = 0; j < m; j++) if (Math.hypot(L[j] - prior[0], A[j] - prior[1], B[j] - prior[2]) < KEY_LIGHT.priorNear) near++;
      if (near >= KEY_LIGHT.priorShare * m) idle.set(refine(prior), k * 3);
    }
  }
  return idle;
}

function idleDeviation(idle: Float32Array, black: boolean[]): Float32Array {
  const priors = [typeIdle(idle, black, false), typeIdle(idle, black, true)];
  return Float32Array.from(black, (b, k) => {
    const p = priors[b ? 1 : 0];
    return Math.hypot(idle[k * 3] - p[0], idle[k * 3 + 1] - p[1], idle[k * 3 + 2] - p[2]);
  });
}

const LOG_BINS = 160;
const LOG_MIN = -4;
const LOG_STEP = 0.025;

function thresholds(ks: KeySeries, usable: Uint8Array, idle: Float32Array, black: boolean[]): number[] {
  const { nKeys, n, lab } = ks;
  const hist = [new Float64Array(LOG_BINS), new Float64Array(LOG_BINS)];
  for (let i = 0; i < n; i++) {
    if (!usable[i]) continue;
    for (let k = 0; k < nKeys; k++) {
      const q = k * 3;
      const d = dist(lab, (i * nKeys + k) * 3, idle, q);
      if (!Number.isFinite(d)) continue;
      const b = Math.floor((Math.log10(Math.max(d, 1e-6)) - LOG_MIN) / LOG_STEP);
      hist[black[k] ? 1 : 0][Math.max(0, Math.min(LOG_BINS - 1, b))]++;
    }
  }
  return hist.map((h) => {
    let total = 0;
    for (const v of h) total += v;
    if (!total) return KEY_LIGHT.floorMax;
    let acc = 0;
    let medBin = 0;
    while (medBin < LOG_BINS - 1 && (acc += h[medBin]) < total / 2) medBin++;
    const med = 10 ** (LOG_MIN + (medBin + 0.5) * LOG_STEP);
    const floor = Math.min(KEY_LIGHT.floorMax, Math.max(KEY_LIGHT.floorMin, KEY_LIGHT.noiseFactor * med));
    return Math.max(floor, 10 ** (LOG_MIN + otsu(h) * LOG_STEP));
  });
}

function markEvents(ks: KeySeries, usable: Uint8Array, idle: Float32Array, tOn: Float32Array): number {
  const { nKeys, n, lab } = ks;
  const limit = Math.max(KEY_LIGHT.eventKeys, Math.ceil(KEY_LIGHT.eventFraction * nKeys));
  let events = 0;
  for (let i = 0; i < n; i++) {
    if (!usable[i]) continue;
    let lit = 0;
    for (let k = 0; k < nKeys; k++) if (dist(lab, (i * nKeys + k) * 3, idle, k * 3) > tOn[k]) lit++;
    if (lit >= limit) {
      usable[i] = 0;
      events++;
    }
  }
  return events;
}

function colourBreaks(ks: KeySeries, idle: Float32Array, k: number, frames: number[], w: number): number[] {
  const m = frames.length;
  if (m < 2) return [];
  const a = new Float64Array(m);
  const b = new Float64Array(m);
  for (let j = 0; j < m; j++) {
    const o = (frames[j] * ks.nKeys + k) * 3;
    a[j] = ks.lab[o + 1] - idle[k * 3 + 1];
    b[j] = ks.lab[o + 2] - idle[k * 3 + 2];
  }
  const score = new Float64Array(m);
  for (let j = 1; j < m; j++) {
    let la = 0;
    let lb = 0;
    let ra = 0;
    let rb = 0;
    const j0 = Math.max(0, j - w);
    const j1 = Math.min(m, j + w);
    for (let x = j0; x < j; x++) {
      la += a[x];
      lb += b[x];
    }
    for (let x = j; x < j1; x++) {
      ra += a[x];
      rb += b[x];
    }
    la /= j - j0;
    lb /= j - j0;
    ra /= j1 - j;
    rb /= j1 - j;
    if (chroma(la, lb) < KEY_LIGHT.colourMinChroma || chroma(ra, rb) < KEY_LIGHT.colourMinChroma) continue;
    const dh = hueDist(hueDeg(la, lb), hueDeg(ra, rb));
    if (dh >= KEY_LIGHT.colourBreakDeg) score[j] = dh;
  }
  const out: number[] = [];
  for (let j = 1; j < m; j++) {
    if (!score[j]) continue;
    if (score[j - 1] >= score[j] || (j + 1 < m && score[j + 1] > score[j])) continue;
    out.push(j);
  }
  return out;
}

export function analyzeKeyLight(cal: Calibration, ks: KeySeries): KeyLight {
  const { nKeys, n, lab, times } = ks;
  const black = cal.keys.map((g) => g.black);
  const usable = new Uint8Array(n);
  for (let i = 0; i < n; i++) usable[i] = ks.invalid[i] ? 0 : 1;
  const dt = frameInterval(ks);
  const minOnFrames = dt < 1 / 45 ? 2 : 1;
  const idle = idleColours(ks, usable, black);
  const th = thresholds(ks, usable, idle, black);
  const tOn = Float32Array.from(black, (b) => th[b ? 1 : 0]);
  const tOff = tOn.map((t) => KEY_LIGHT.offRatio * t);
  const eventFrames = markEvents(ks, usable, idle, tOn);
  const gapMax = Math.max(0.3, 6 * dt);
  const segments: KeySegment[][] = [];
  const dims: number[][] = [];
  const dbuf: number[] = [];
  const breakWindow = Math.max(1, Math.round(0.05 / dt));
  for (let k = 0; k < nKeys; k++) {
    const segs: KeySegment[] = [];
    segments.push(segs);
    const dim: number[] = [];
    dims.push(dim);
    const q = k * 3;
    if (!Number.isFinite(idle[q])) continue;
    let start = -1;
    let onKind: EdgeKind = 'rise';
    let before = -1;
    let prev = -1;
    const close = (end: number, next: number, offKind: EdgeKind) => {
      const frames: number[] = [];
      for (let i = start; i <= end; i++) if (usable[i] && Number.isFinite(dist(lab, (i * nKeys + k) * 3, idle, q))) frames.push(i);
      start = -1;
      if (frames.length < minOnFrames) return;
      const cuts = colourBreaks(ks, idle, k, frames, breakWindow).filter((j) => j >= minOnFrames && frames.length - j >= minOnFrames);
      let a = 0;
      for (let c = 0; c <= cuts.length; c++) {
        const b = c < cuts.length ? cuts[c] : frames.length;
        const i0 = frames[a];
        const i1 = frames[b - 1];
        const pBefore = a === 0 ? before : frames[a - 1];
        const pNext = b === frames.length ? next : frames[b];
        const pOnKind: EdgeKind = pBefore < 0 ? 'clip' : a === 0 ? onKind : 'colour';
        const pOffKind: EdgeKind = pNext < 0 ? 'clip' : b === frames.length ? offKind : 'colour';
        dbuf.length = 0;
        for (let x = a; x < b; x++) dbuf.push(dist(lab, (frames[x] * nKeys + k) * 3, idle, q));
        const clipOn = pOnKind === 'clip';
        const clipOff = pOffKind === 'clip';
        const strength = median(dbuf);
        const dimsIn: { on: number; off: number }[] = [];
        if (KEY_LIGHT.dimRatio > 0) {
          const low = KEY_LIGHT.dimRatio * strength;
          for (let x = 1; x < b - a; x++) {
            if (!(dbuf[x] < low) || dbuf[x - 1] < low) continue;
            let y = x;
            while (y < b - a && dbuf[y] < low) y++;
            if (y < b - a && y - x >= KEY_LIGHT.dimFrames) dimsIn.push({ on: (times[frames[a + x - 1]] + times[frames[a + x]]) / 2, off: (times[frames[a + y - 1]] + times[frames[a + y]]) / 2 });
            x = y;
          }
        }
        segs.push({
          key: k,
          i0,
          i1,
          on: clipOn ? times[i0] : (times[pBefore] + times[i0]) / 2,
          off: clipOff ? times[i1] + 0.5 * dt : (times[i1] + times[pNext]) / 2,
          onSigma: clipOn ? KEY_LIGHT.clipSigma : Math.max(0.5 * dt, (times[i0] - times[pBefore]) / 2),
          offSigma: clipOff ? KEY_LIGHT.clipSigma : Math.max(0.5 * dt, (times[pNext] - times[i1]) / 2),
          onKind: pOnKind,
          offKind: pOffKind,
          frames: b - a,
          strength,
          dims: dimsIn,
        });
        a = b;
      }
    };
    for (let i = 0; i < n; i++) {
      if (!usable[i]) continue;
      const d = dist(lab, (i * nKeys + k) * 3, idle, q);
      if (!Number.isFinite(d)) continue;
      const gap = prev >= 0 && times[i] - times[prev] > gapMax;
      if (start >= 0) {
        if (gap) {
          close(prev, i, 'gap');
          if (d > tOff[k]) {
            start = i;
            onKind = 'gap';
            before = prev;
          }
        } else if (d < tOff[k]) {
          close(prev, i, 'fall');
        } else if (d < tOn[k]) {
          dim.push(times[i]);
        }
      } else if (d > tOn[k]) {
        start = i;
        onKind = prev < 0 ? 'clip' : gap ? 'gap' : 'rise';
        before = prev;
      }
      prev = i;
    }
    if (start >= 0) close(prev, -1, 'clip');
  }
  return { idle, deviation: idleDeviation(idle, black), tOn, dt, usable, segments, dims, eventFrames };
}

export function litColour(ks: KeySeries, kl: KeyLight, k: number, i0: number, i1: number): [number, number, number] | null {
  const L: number[] = [];
  const A: number[] = [];
  const B: number[] = [];
  for (const s of kl.segments[k]) {
    if (s.i0 > i1) break;
    if (s.i1 < i0) continue;
    let a = Math.max(i0, s.i0);
    let b = Math.min(i1, s.i1);
    if (s.frames >= 4) {
      if (a === s.i0) a++;
      if (b === s.i1) b--;
    }
    for (let i = a; i <= b; i++) {
      if (!okAt(ks, kl, i, k)) continue;
      const o = (i * ks.nKeys + k) * 3;
      L.push(ks.lab[o]);
      A.push(ks.lab[o + 1]);
      B.push(ks.lab[o + 2]);
    }
  }
  const cnt = L.length;
  if (!cnt) return null;
  const mean = (v: number[]) => v.reduce((s, x) => s + x, 0) / cnt;
  const pick = cnt * kl.dt >= KEY_LIGHT.medianColourSeconds ? median : mean;
  return [pick(L), pick(A) - kl.idle[k * 3 + 1], pick(B) - kl.idle[k * 3 + 2]];
}
