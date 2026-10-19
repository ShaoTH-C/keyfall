import { gcd } from './stats.ts';

export interface NoteView {
  start: ArrayLike<number>;
  end: ArrayLike<number>;
  pitch: ArrayLike<number>;
  upper: ArrayLike<boolean>;
  value: ArrayLike<number>;
  trusted?: ArrayLike<boolean>;
}

export interface OnsetView {
  u: ArrayLike<number>;
  acc: ArrayLike<number>;
  size: ArrayLike<number>;
  dur: ArrayLike<number>;
}

export interface Grouping {
  quarter: number;
  beat: number;
  phase: number;
  compound: boolean;
  score: number;
}

export interface Bar {
  beatsPerBar: number;
  downbeat: number;
  score: number;
  evidence: number;
  prior: number;
  parts: { fit: number; bass: number; change: number; ends: number };
}

export const LEVELS = [16, 24, 32, 48, 64, 72, 96, 144, 192];

const TEMPO_MU = 100;
const TEMPO_OCT = 0.55;
const W_VALUE = 2;
const W_TERNARY = 4;

const VALUE_LOGP: [number, number][] = [
  [1 / 8, -4.5],
  [1 / 6, -5],
  [1 / 4, -1.8],
  [1 / 3, -3.5],
  [3 / 8, -5],
  [1 / 2, -1],
  [2 / 3, -4.2],
  [3 / 4, -3],
  [1, -1.5],
  [5 / 4, -5],
  [3 / 2, -2.6],
  [2, -2.6],
  [5 / 2, -5],
  [3, -3.6],
  [4, -3.8],
  [6, -4.5],
  [8, -5.5],
];

function tempoLogPrior(bpm: number): number {
  return -0.5 * (Math.log2(bpm / TEMPO_MU) / TEMPO_OCT) ** 2;
}

function valueLogP(v: number): number {
  for (const [x, lp] of VALUE_LOGP) if (Math.abs(v - x) < 1e-6) return lp;
  return v < 1 / 8 ? -7 : -6;
}

const den = (r: number, b: number): number => b / gcd(r, b);
const mod = (a: number, m: number): number => ((a % m) + m) % m;

export function latticeBase(u: ArrayLike<number>, unit: number): number {
  const counts = new Map<number, number>();
  for (let i = 0; i < u.length; i++) {
    const r = mod(u[i], unit);
    counts.set(r, (counts.get(r) ?? 0) + 1);
  }
  let best = 0;
  let bc = -1;
  for (const [r, c] of counts) {
    if (c > bc || (c === bc && r < best)) {
      best = r;
      bc = c;
    }
  }
  return best;
}

export function levelScore(q: number, bpm: number, notes: NoteView, events: OnsetView): number {
  let lv = 0;
  for (let i = 0; i < notes.value.length; i++) lv += valueLogP(notes.value[i] / q);
  lv /= Math.max(1, notes.value.length);
  const base = latticeBase(events.u, q / 2);
  let tern = 0;
  for (let i = 0; i < events.u.length; i++) {
    const d = den(mod(events.u[i] - base, q), q);
    if (d % 3 === 0) tern++;
  }
  tern /= Math.max(1, events.u.length);
  return tempoLogPrior(bpm) + W_VALUE * lv - W_TERNARY * tern;
}

export function onsetView(notes: NoteView): OnsetView {
  const order = Array.from({ length: notes.start.length }, (_, i) => i).sort((a, b) => notes.start[a] - notes.start[b]);
  const u: number[] = [];
  const dur: number[] = [];
  const low: number[] = [];
  const size: number[] = [];
  for (const i of order) {
    const s = notes.start[i];
    const k = u.length - 1;
    if (k < 0 || u[k] !== s) {
      u.push(s);
      dur.push(notes.end[i] - s);
      low.push(notes.pitch[i]);
      size.push(1);
    } else {
      dur[k] = Math.max(dur[k], notes.end[i] - s);
      low[k] = Math.min(low[k], notes.pitch[i]);
      size[k]++;
    }
  }
  const n = u.length;
  const bass = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    let nb = Infinity;
    for (let j = k - 1; j >= 0 && u[k] - u[j] <= 48; j--) nb = Math.min(nb, low[j]);
    for (let j = k + 1; j < n && u[j] - u[k] <= 48; j++) nb = Math.min(nb, low[j]);
    bass[k] = low[k] <= nb ? 1 : 0;
  }
  const zd = standardise(Float64Array.from(dur, (d) => Math.log2(1 + d / 48)));
  const zb = standardise(bass);
  const acc = new Float64Array(n);
  for (let k = 0; k < n; k++) acc[k] = zd[k] + 0.7 * zb[k];
  return { u, acc, size, dur };
}

const W_ACC = 3;
const W_SYNC = 2;
const COMPOUND_PRIOR = -0.5;
const MISSING_BEAT = -3;
const LONE_BEAT = 0.5;

export function groupScore(q: number, beat: number, phase: number, compound: boolean, notes: NoteView, events: OnsetView): Grouping {
  let acc = 0;
  let nAcc = 0;
  let k = -Infinity;
  let beatAcc = NaN;
  let inner = -Infinity;
  const close = () => {
    if (inner > -Infinity) {
      acc += (Number.isNaN(beatAcc) ? MISSING_BEAT : beatAcc) - inner;
      nAcc++;
    } else if (!Number.isNaN(beatAcc)) {
      acc += LONE_BEAT;
      nAcc++;
    }
  };
  for (let i = 0; i < events.u.length; i++) {
    const rel = events.u[i] - phase;
    const b = Math.floor(rel / beat);
    if (b !== k) {
      close();
      k = b;
      beatAcc = NaN;
      inner = -Infinity;
    }
    if (mod(rel, beat) === 0) beatAcc = events.acc[i];
    else inner = Math.max(inner, events.acc[i]);
  }
  close();
  let sync = 0;
  for (let i = 0; i < notes.start.length; i++) {
    const s = notes.start[i] - phase;
    const e = notes.end[i] - phase;
    if (mod(s, beat) !== 0 && Math.floor(s / beat) < Math.floor((e - 1) / beat)) sync++;
  }
  sync /= Math.max(1, notes.start.length);
  const contrast = nAcc ? acc / nAcc : 0;
  return { quarter: q, beat, phase, compound, score: W_ACC * contrast - W_SYNC * sync + (compound ? COMPOUND_PRIOR : 0) };
}

export function groupings(q: number, notes: NoteView, events: OnsetView): Grouping[] {
  const b = latticeBase(events.u, q / 2);
  const cands: [number, number, boolean][] = [
    [q, b, false],
    [q, b + q / 2, false],
    [1.5 * q, b, true],
    [1.5 * q, b + q / 2, true],
    [1.5 * q, b + q, true],
  ];
  return cands.map(([beat, phase, compound]) => groupScore(q, beat, phase, compound, notes, events)).sort((a, b) => b.score - a.score);
}

const METER_PRIOR: Record<string, number> = { 's2': -1, 's3': -1, 's4': 0, 'c2': 0, 'c3': -2, 'c4': -0.5 };
const W_FIT = 3;
const W_CHANGE = 3;
const W_BASS = 3;
const W_ENDS = 2;
// a capture stopped mid-piece ends on short notes that say little about bar lines
const FLEETING_END = 0.25;

export interface BeatFeatures {
  origin: number;
  count: number;
  pcs: Float64Array[];
  low: Float64Array;
  lowIn: Float64Array;
  finalBeat: number;
}

const FINAL_HELD = 2;
const FINAL_WINDOW = 4;

function finalChordBeat(beat: number, origin: number, notes: NoteView): number {
  const trusted = (i: number) => notes.trusted?.[i] ?? true;
  let lastEnd = -Infinity;
  for (let i = 0; i < notes.start.length; i++) if (trusted(i)) lastEnd = Math.max(lastEnd, notes.end[i]);
  const votes = new Map<number, number>();
  const beatOf = (i: number) => Math.round((notes.start[i] - origin) / beat);
  const long = (i: number) => trusted(i) && notes.end[i] - notes.start[i] >= FINAL_HELD * beat && notes.end[i] >= lastEnd - FINAL_WINDOW * beat;
  for (let i = 0; i < notes.start.length; i++) if (long(i)) votes.set(beatOf(i), (votes.get(beatOf(i)) ?? 0) + 1);
  let best = NaN;
  let most = 0;
  for (const [b, c] of votes) {
    if (c > most || (c === most && b > best)) {
      best = b;
      most = c;
    }
  }
  if (!most) return NaN;
  const pitches = new Set<number>();
  for (let i = 0; i < notes.start.length; i++) if (long(i) && beatOf(i) === best) pitches.add(notes.pitch[i]);
  for (let i = 0; i < notes.start.length; i++) if (trusted(i) && beatOf(i) > best && !pitches.has(notes.pitch[i])) return NaN;
  return best;
}

export function beatFeatures(beat: number, phase: number, notes: NoteView): BeatFeatures {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < notes.start.length; i++) {
    lo = Math.min(lo, notes.start[i]);
    hi = Math.max(hi, notes.end[i]);
  }
  const origin = phase + Math.floor((lo - phase) / beat) * beat;
  const count = Math.max(1, Math.ceil((hi - origin) / beat));
  const low = new Float64Array(count).fill(Infinity);
  const lowIn = new Float64Array(count).fill(Infinity);
  const pcs = Array.from({ length: count }, () => new Float64Array(12));
  for (let i = 0; i < notes.start.length; i++) {
    const s = notes.start[i] - origin;
    const e = notes.end[i] - origin;
    const k = Math.floor(s / beat);
    if (k >= count) continue;
    lowIn[k] = Math.min(lowIn[k], notes.pitch[i]);
    if (mod(s, beat) === 0) low[k] = Math.min(low[k], notes.pitch[i]);
    const pc = mod(notes.pitch[i], 12);
    const wgt = notes.upper[i] ? 1 : 1.5;
    for (let j = k; j < count && j * beat < e; j++) {
      const ov = Math.min(e, (j + 1) * beat) - Math.max(s, j * beat);
      if (ov > 0) pcs[j][pc] += (wgt * ov) / beat;
    }
  }
  return { origin, count, pcs, low, lowIn, finalBeat: finalChordBeat(beat, origin, notes) };
}

const TRIADS: Float64Array[] = [];
for (let r = 0; r < 12; r++) {
  for (const third of [4, 3]) {
    const t = new Float64Array(12);
    t[r] = 1;
    t[(r + third) % 12] = 1;
    t[(r + 7) % 12] = 1;
    TRIADS.push(t);
  }
}

function chordFit(h: Float64Array): number {
  let best = 0;
  for (const t of TRIADS) best = Math.max(best, cosine(h, t));
  return best;
}

function cosine(a: Float64Array, b: Float64Array): number {
  let ab = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < a.length; i++) {
    ab += a[i] * b[i];
    aa += a[i] * a[i];
    bb += b[i] * b[i];
  }
  return aa > 0 && bb > 0 ? ab / Math.sqrt(aa * bb) : 1;
}

function standardise(f: Float64Array): Float64Array {
  let m = 0;
  for (const v of f) m += v;
  m /= f.length;
  let v2 = 0;
  for (const v of f) v2 += (v - m) ** 2;
  const sd = Math.sqrt(v2 / f.length);
  return sd > 1e-9 ? f.map((v) => (v - m) / sd) : new Float64Array(f.length);
}

export function bars(g: Grouping, f: BeatFeatures, ev: OnsetView, lengths: number[]): Bar[] {
  const { count, origin, pcs, low, lowIn, finalBeat } = f;
  const out: Bar[] = [];
  const n = ev.u.length;
  const firstBeat = Math.ceil((ev.u[0] - origin) / g.beat - 1e-9);
  const lastBeat = Math.floor((ev.u[n - 1] - origin) / g.beat + 1e-9);
  const hasFinal = Number.isFinite(finalBeat);
  let chord = n - 1;
  while (chord >= 0 && ev.size[chord] < 2 && ev.u[n - 1] - ev.u[chord] <= 8 * g.beat) chord--;
  const tail = hasFinal ? [] : chord < 0 || chord === n - 1 || ev.size[chord] < 2 ? [n - 1] : [n - 1, chord];
  const ending = (k: number, M: number, c: number) => {
    const pos = ev.u[k] - origin;
    if (mod(pos, g.beat) !== 0) return 0;
    const fin = ev.dur[k] >= g.beat ? 1 : FLEETING_END;
    return (fin * (mod(Math.round(pos / g.beat) - c, M) === 0 ? 1.5 : -1)) / tail.length;
  };
  const scale = Math.sqrt(Math.max(1, (count * g.beat) / (4 * g.quarter)));
  for (const M of lengths) {
    const prior = METER_PRIOR[(g.compound ? 'c' : 's') + M] ?? -3;
    for (let c = 0; c < M; c++) {
      let fit = 0;
      let change = 0;
      let bass = 0;
      let nBars = 0;
      let nChanges = 0;
      let prev: Float64Array | null = null;
      for (let b = c + Math.ceil((firstBeat - c) / M) * M; b + M <= count && b <= lastBeat; b += M) {
        const h = new Float64Array(12);
        let barLow = Infinity;
        for (let k = b; k < b + M; k++) {
          for (let p = 0; p < 12; p++) h[p] += pcs[k][p];
          barLow = Math.min(barLow, lowIn[k]);
        }
        if (!h.some((v) => v > 0)) {
          prev = null;
          continue;
        }
        fit += chordFit(h);
        if (Number.isFinite(barLow) && low[b] <= barLow) bass++;
        if (prev) {
          change += 1 - cosine(prev, h);
          nChanges++;
        }
        prev = h;
        nBars++;
      }
      let ev = 0;
      if (nBars) ev += W_FIT * (fit / nBars) + W_BASS * (bass / nBars);
      if (nChanges) ev += W_CHANGE * (change / nChanges);
      let ends = hasFinal ? (mod(finalBeat - c, M) === 0 ? 1.5 : -1) : 0;
      for (const k of tail) ends += ending(k, M, c);
      if (mod(c - firstBeat, M) === 0) ends += 0.5;
      out.push({
        beatsPerBar: M,
        downbeat: origin + c * g.beat,
        score: scale * ev + prior + W_ENDS * ends,
        evidence: ev,
        prior,
        parts: { fit: nBars ? fit / nBars : 0, bass: nBars ? bass / nBars : 0, change: nChanges ? change / nChanges : 0, ends },
      });
    }
  }
  return out.sort((a, b) => b.score - a.score);
}
