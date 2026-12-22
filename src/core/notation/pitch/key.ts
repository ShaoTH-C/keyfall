import { mod } from './theory.ts';
import type { Mode } from './theory.ts';

// Temperley 2007 (Kostka-Payne), but minor b7 and raised 7th at 0.35 and 0.25, pop minor is mostly Aeolian
const KP = {
  major: [0.748, 0.06, 0.488, 0.082, 0.67, 0.46, 0.096, 0.715, 0.104, 0.366, 0.057, 0.4],
  minor: [0.712, 0.084, 0.474, 0.618, 0.049, 0.46, 0.105, 0.747, 0.404, 0.067, 0.35, 0.25],
};
const LOG = {
  major: { on: KP.major.map(Math.log), off: KP.major.map((v) => Math.log(1 - v)) },
  minor: { on: KP.minor.map(Math.log), off: KP.minor.map((v) => Math.log(1 - v)) },
};

export interface KeyParams {
  presenceUnit: number;
  onsetWeight: number;
  change: number;
  perFifth: number;
  relative: number;
  minSegmentBars: number;
  firstBass: number;
  lastBass: number;
  simplicity: number;
}

// tuned on 137 generated pieces, 160 Bach chorales and 12 piano scores
export const DEFAULT_KEY_PARAMS: KeyParams = {
  presenceUnit: 0.5,
  onsetWeight: 0.25,
  change: 16,
  perFifth: 1,
  relative: 3,
  minSegmentBars: 4,
  firstBass: 1,
  lastBass: 4,
  simplicity: 0.1,
};

// 0..11 major tonics, 12..23 minor
export const keyMode = (k: number): Mode => (k < 12 ? 'major' : 'minor');
export const collectionOf = (k: number): number => (k < 12 ? k : mod(k - 12 + 3, 12));
export const majorKey = (coll: number): number => coll;
export const minorKey = (coll: number): number => 12 + mod(coll - 3, 12);

export function collFifths(coll: number): number {
  const f = mod(coll * 7, 12);
  return f > 6 ? f - 12 : f;
}

function collDistance(a: number, b: number): number {
  const d = mod(collFifths(a) - collFifths(b), 12);
  return Math.min(d, 12 - d);
}

export interface KeyNote {
  pitch: number;
  start: number;
  end: number;
}

export interface BarGrid {
  starts: number[];
}

export const barCount = (g: BarGrid): number => g.starts.length - 1;

export function barOf(g: BarGrid, tick: number): number {
  const s = g.starts;
  if (tick < s[0]) return 0;
  let lo = 0;
  let hi = s.length - 2;
  while (lo < hi) {
    const m = (lo + hi + 1) >> 1;
    if (s[m] <= tick) lo = m;
    else hi = m - 1;
  }
  return lo;
}

export function barMass(notes: KeyNote[], grid: BarGrid, tpq: number, onsetWeight: number): number[][] {
  const bars = barCount(grid);
  const h = Array.from({ length: bars }, () => new Array<number>(12).fill(0));
  for (const n of notes) {
    const pc = mod(n.pitch, 12);
    const b0 = barOf(grid, n.start);
    h[b0][pc] += onsetWeight;
    for (let b = b0; b < bars && grid.starts[b] < n.end; b++) {
      const ov = Math.min(n.end, grid.starts[b + 1]) - Math.max(n.start, grid.starts[b]);
      if (ov > 0) h[b][pc] += ov / tpq;
    }
  }
  return h;
}

export function emissions(mass: number[][], unit: number): number[][] {
  return mass.map((h) => {
    const e = new Array<number>(24).fill(0);
    if (!h.some((v) => v > 0)) return e;
    for (let k = 0; k < 24; k++) {
      const lp = k < 12 ? LOG.major : LOG.minor;
      const t = k % 12;
      let s = 0;
      for (let pc = 0; pc < 12; pc++) {
        const x = Math.min(1, h[pc] / unit);
        const i = mod(pc - t, 12);
        s += x * lp.on[i] + (1 - x) * lp.off[i];
      }
      e[k] = s;
    }
    const mx = Math.max(...e);
    return e.map((v) => v - mx);
  });
}

function transition(a: number, b: number, p: KeyParams): number {
  if (a === b) return 0;
  const ca = collectionOf(a);
  const cb = collectionOf(b);
  if (ca === cb) return p.relative;
  return p.change + p.perFifth * collDistance(ca, cb);
}

export function viterbi(em: number[][], p: KeyParams, allowed: (k: number) => boolean = () => true): number[] {
  const T = em.length;
  if (!T) return [];
  const S = 24;
  let delta = em[0].map((v, k) => (allowed(k) ? v - p.simplicity * Math.abs(collFifths(collectionOf(k))) : -Infinity));
  const back: Int8Array[] = [];
  for (let t = 1; t < T; t++) {
    const nd = new Array<number>(S).fill(-Infinity);
    const bp = new Int8Array(S);
    for (let k = 0; k < S; k++) {
      if (!allowed(k)) continue;
      let best = -Infinity;
      let arg = 0;
      for (let j = 0; j < S; j++) {
        const v = delta[j] - transition(j, k, p);
        if (v > best) {
          best = v;
          arg = j;
        }
      }
      nd[k] = best + em[t][k];
      bp[k] = arg;
    }
    delta = nd;
    back.push(bp);
  }
  const path = new Array<number>(T);
  path[T - 1] = delta.indexOf(Math.max(...delta));
  for (let t = T - 2; t >= 0; t--) path[t] = back[t][path[t + 1]];
  return path;
}

export interface CollSegment {
  startBar: number;
  endBar: number; // exclusive
  coll: number;
}

function runs(colls: number[]): CollSegment[] {
  const out: CollSegment[] = [];
  colls.forEach((c, t) => {
    const last = out[out.length - 1];
    if (last && last.coll === c) last.endBar = t + 1;
    else out.push({ startBar: t, endBar: t + 1, coll: c });
  });
  return out;
}

const collScore = (em: number[][], seg: CollSegment, coll: number): number => {
  let s = 0;
  for (let t = seg.startBar; t < seg.endBar; t++) s += Math.max(em[t][majorKey(coll)], em[t][minorKey(coll)]);
  return s;
};

export function mergeShort(segs: CollSegment[], em: number[][], minBars: number): CollSegment[] {
  const s = segs.map((x) => ({ ...x }));
  for (;;) {
    if (s.length <= 1) return s;
    let worst = -1;
    for (let i = 0; i < s.length; i++) {
      const len = s[i].endBar - s[i].startBar;
      if (len < minBars && (worst < 0 || len < s[worst].endBar - s[worst].startBar)) worst = i;
    }
    if (worst < 0) return s;
    const seg = s[worst];
    const left = worst > 0 ? s[worst - 1] : null;
    const right = worst + 1 < s.length ? s[worst + 1] : null;
    if (left && (!right || collScore(em, seg, left.coll) >= collScore(em, seg, right.coll))) left.endBar = seg.endBar;
    else if (right) right.startBar = seg.startBar;
    s.splice(worst, 1);
    for (let i = 1; i < s.length; i++) {
      if (s[i].coll === s[i - 1].coll) {
        s[i - 1].endBar = s[i].endBar;
        s.splice(i--, 1);
      }
    }
  }
}

function bassAt(notes: KeyNote[], t: number): number {
  let lo = Infinity;
  for (const n of notes) if (n.start <= t && n.end > t && n.pitch < lo) lo = n.pitch;
  return mod(lo, 12);
}

function cadenceBass(notes: KeyNote[]): { first: number; last: number } | null {
  if (!notes.length) return null;
  let first = Infinity;
  let firstAny = Infinity;
  let last = -Infinity;
  for (const n of notes) {
    if (n.start >= 0 && n.start < first) first = n.start;
    if (n.start < firstAny) firstAny = n.start;
    if (n.start > last) last = n.start;
  }
  return { first: bassAt(notes, first === Infinity ? firstAny : first), last: bassAt(notes, last) };
}

export interface KeySegment {
  startBar: number;
  endBar: number;
  coll: number;
  mode: Mode;
}

export function estimateKeys(
  notes: KeyNote[],
  grid: BarGrid,
  tpq: number,
  p: KeyParams = DEFAULT_KEY_PARAMS,
  force: { coll?: number; mode?: Mode } = {},
): KeySegment[] {
  const em = emissions(barMass(notes, grid, tpq, p.onsetWeight), p.presenceUnit);
  const path =
    force.coll !== undefined
      ? new Array<number>(barCount(grid)).fill(majorKey(force.coll))
      : viterbi(em, p, (k) => !force.mode || keyMode(k) === force.mode);
  const segs = mergeShort(runs(path.map(collectionOf)), em, p.minSegmentBars);
  const bass = cadenceBass(notes);
  return segs.map((seg, i) => {
    let maj = 0;
    let min = 0;
    for (let t = seg.startBar; t < seg.endBar; t++) {
      maj += em[t][majorKey(seg.coll)];
      min += em[t][minorKey(seg.coll)];
    }
    if (bass) {
      const tMin = mod(seg.coll - 3, 12);
      if (i === 0) {
        if (bass.first === seg.coll) maj += p.firstBass;
        if (bass.first === tMin) min += p.firstBass;
      }
      if (i === segs.length - 1) {
        if (bass.last === seg.coll) maj += p.lastBass;
        if (bass.last === tMin) min += p.lastBass;
      }
    }
    return { ...seg, mode: force.mode ?? (min > maj ? 'minor' : 'major') };
  });
}

export function signaturesOf(coll: number, mode: Mode = 'major'): number[] {
  const f = collFifths(coll);
  const tie = mode === 'major' ? 1 : -1;
  return [f - 12, f, f + 12].filter((x) => x >= -7 && x <= 7).sort((a, b) => Math.abs(a) - Math.abs(b) || tie * (b - a));
}
