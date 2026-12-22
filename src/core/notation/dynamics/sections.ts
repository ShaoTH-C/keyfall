import type { DynamicMark, Loudness, TimedNote } from '../../contracts.ts';
import { LEVELS } from './levels.ts';

export interface SectionParams {
  minBars: number;
  minSec: number;
  penalty: number;
  minStep: number;
  touchStep: number;
  // upper edges of pp, p, mp, mf, f in dB from the median bar
  edges: [number, number, number, number, number];
  fullBar: number;
}

// 1.4 dB apart: bars under a written p and f differ by 4.2 dB in the ASAP performances
export const DEFAULT_SECTION_PARAMS: SectionParams = { minBars: 4, minSec: 6, penalty: 6, minStep: 1.2, touchStep: 0.5, edges: [-3.5, -2.1, -0.7, 0.7, 2.1], fullBar: 8 };

function median(v: number[]): number {
  if (!v.length) return NaN;
  const s = [...v].sort((a, b) => a - b);
  const h = s.length >> 1;
  return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
}

export function barLevels(
  notes: TimedNote[],
  loudness: Loudness,
  bar: (tick: number) => number,
  count: number,
  window: { before: number; after: number; chordSec: number },
  fullBar: number,
): { x: number[]; w: number[] } {
  const onsets: number[][] = Array.from({ length: count }, () => []);
  const struck = new Array<number>(count).fill(0);
  for (const n of notes) {
    const b = bar(n.start);
    if (b < 0 || b >= count) continue;
    struck[b]++;
    onsets[b].push(n.srcOnset);
  }
  const x: number[] = [];
  const w: number[] = [];
  for (let b = 0; b < count; b++) {
    const ts = onsets[b].sort((p, q) => p - q).filter((t, i, a) => !i || t - a[i - 1] > window.chordSec);
    let sum = 0;
    let k = 0;
    for (const t of ts) {
      const j0 = Math.max(0, Math.floor((t - window.before - loudness.t0) / loudness.dt));
      const j1 = Math.min(loudness.db.length, Math.ceil((t + window.after - loudness.t0) / loudness.dt));
      let peak = -Infinity;
      for (let j = j0; j < j1; j++) if (loudness.db[j] > peak) peak = loudness.db[j];
      if (Number.isFinite(peak)) {
        sum += Math.pow(10, peak / 10);
        k++;
      }
    }
    x.push(k ? 10 * Math.log10(sum / k) : NaN);
    w.push(k ? Math.min(1, struck[b] / fullBar) : 0);
  }
  return { x, w };
}

export function touchLevels(notes: TimedNote[], touch: number[], bar: (tick: number) => number, count: number): number[] {
  const sum = new Array<number>(count).fill(0);
  const k = new Array<number>(count).fill(0);
  notes.forEach((n, i) => {
    const b = bar(n.start);
    if (b < 0 || b >= count || !Number.isFinite(touch[i])) return;
    sum[b] += Math.pow(10, touch[i] / 10);
    k[b]++;
  });
  return sum.map((s, b) => (k[b] ? 10 * Math.log10(s / k[b]) : NaN));
}

export function cut(x: number[], w: number[], minBars: number, penalty: number): number[] {
  const n = x.length;
  const W = [0];
  const S = [0];
  const Q = [0];
  for (let i = 0; i < n; i++) {
    const wi = Number.isFinite(x[i]) ? w[i] : 0;
    const xi = wi ? x[i] : 0;
    W.push(W[i] + wi);
    S.push(S[i] + wi * xi);
    Q.push(Q[i] + wi * xi * xi);
  }
  const cost = (i: number, j: number) => {
    const ww = W[j] - W[i];
    return ww > 0 ? Q[j] - Q[i] - ((S[j] - S[i]) * (S[j] - S[i])) / ww : 0;
  };
  const best = new Array<number>(n + 1).fill(Infinity);
  const from = new Array<number>(n + 1).fill(0);
  best[0] = 0;
  for (let j = 1; j <= n; j++) {
    for (let i = 0; i < j; i++) {
      if (j - i < minBars && !(i === 0 && j === n)) continue;
      const c = best[i] + cost(i, j) + penalty;
      if (c < best[j]) {
        best[j] = c;
        from[j] = i;
      }
    }
  }
  const starts: number[] = [];
  for (let j = n; j > 0; j = from[j]) starts.push(from[j]);
  return starts.reverse();
}

function classOf(rel: number, edges: readonly number[]): number {
  for (let k = 0; k < edges.length; k++) if (rel <= edges[k]) return k;
  return edges.length;
}

export function sectionMarks(
  notes: TimedNote[],
  loudness: Loudness,
  bars: { of: (tick: number) => number; start: (bar: number) => number },
  window: { before: number; after: number; chordSec: number },
  secPerBar: number,
  p: SectionParams,
  touch: number[],
): DynamicMark[] {
  const starts = [...new Set(notes.map((n) => n.start))].sort((a, b) => a - b);
  if (!starts.length) return [];
  const first = bars.of(starts[0]);
  const count = bars.of(starts[starts.length - 1]) - first + 1;
  const { x, w } = barLevels(notes, loudness, (tick) => bars.of(tick) - first, count, window, p.fullBar);
  const t = touchLevels(notes, touch, (tick) => bars.of(tick) - first, count);
  const reference = median(x.filter((v, i) => Number.isFinite(v) && w[i] > 0));
  if (!Number.isFinite(reference)) return [];
  const minBars = Math.max(p.minBars, secPerBar > 0 ? Math.ceil(p.minSec / secPerBar) : 0);
  const cuts = cut(x, w, minBars, p.penalty * median(w.filter((v) => v > 0)));
  const sections = cuts.map((s, k) => ({ s, e: k + 1 < cuts.length ? cuts[k + 1] : count }));
  const meanOf = (v: number[], s: number, e: number) => {
    let sum = 0;
    let ww = 0;
    for (let b = s; b < e; b++) {
      if (!Number.isFinite(v[b]) || !w[b]) continue;
      sum += w[b] * v[b];
      ww += w[b];
    }
    return sum / ww;
  };
  let means = sections.map((sec) => meanOf(x, sec.s, sec.e));
  let touches = sections.map((sec) => meanOf(t, sec.s, sec.e));
  const strength = (i: number) => {
    const d = means[i + 1] - means[i];
    const moved = p.touchStep > 0 ? (Math.sign(d) * (touches[i + 1] - touches[i])) / p.touchStep : Infinity;
    return Math.min(Math.abs(d) / p.minStep, Number.isFinite(moved) ? moved : Infinity);
  };
  for (;;) {
    let k = -1;
    for (let i = 0; i + 1 < sections.length; i++) if (strength(i) < 1 && (k < 0 || strength(i) < strength(k))) k = i;
    if (k < 0) break;
    sections.splice(k, 2, { s: sections[k].s, e: sections[k + 1].e });
    means = sections.map((sec) => meanOf(x, sec.s, sec.e));
    touches = sections.map((sec) => meanOf(t, sec.s, sec.e));
  }
  const middle = sections.length === 1 ? means[0] : reference;
  const marks: DynamicMark[] = [];
  let current = -1;
  sections.forEach((sec, k) => {
    const level = classOf(means[k] - middle, p.edges);
    if (level === current) return;
    const bar = bars.start(first + sec.s);
    marks.push({ tick: k === 0 ? starts[0] : (starts.find((tick) => tick >= bar) ?? bar), level: LEVELS[level] });
    current = level;
  });
  return marks;
}
