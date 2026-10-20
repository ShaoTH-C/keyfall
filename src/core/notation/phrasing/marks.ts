import { TPQ } from '../../contracts.ts';
import type { Arpeggio, ArticulationMark, QNote } from '../../contracts.ts';
import { median, upperBound } from './timing.ts';
import type { Clock, Event } from './timing.ts';

export interface StaccatoParams {
  minWritten: number;
  minSeconds: number;
  ratio: number;
}

export interface AccentParams {
  around: number;
  above: number;
  deviations: number;
}

export interface ArpeggioParams {
  minNotes: number;
  minSpread: number;
  maxSpread: number;
  slack: number;
  maxShare: number;
}

// below 0.12 s only 8 % of early releases fall on written dots, above it 30 %
export const STACCATO_DEFAULTS: StaccatoParams = { minWritten: TPQ / 4, minSeconds: 0.12, ratio: 0.5 };
export const ACCENT_DEFAULTS: AccentParams = { around: 4, above: 12, deviations: 6 };
// real rolls spread 76-184 ms, humanised MIDI 20-30 ms
export const ARPEGGIO_DEFAULTS: ArpeggioParams = { minNotes: 3, minSpread: 0.05, maxSpread: 0.3, slack: 0.015, maxShare: 0.8 };

export function staccatos(ev: Event[], clock: Clock, p: StaccatoParams): ArticulationMark[] {
  const starts: Record<1 | 2, number[]> = { 1: [], 2: [] };
  for (const e of ev) starts[e.staff].push(e.start);
  const short = (e: Event): boolean => {
    const ss = starts[e.staff];
    const k = upperBound(ss, e.start);
    if (k < ss.length && ss[k] < e.end) return false;
    let n = 0;
    for (const q of e.notes) {
      const pl = clock.of(q.id);
      if (!pl) continue;
      const ticks = Math.min(pl.end - pl.start, q.end - q.start);
      if (ticks < p.minWritten) continue;
      const sec = clock.seconds(pl.start, pl.start + ticks);
      if (sec >= p.minSeconds && pl.offset - pl.onset <= p.ratio * sec) n++;
    }
    return n > 0 && 2 * n >= e.notes.length;
  };
  const out: ArticulationMark[] = [];
  for (const staff of [1, 2] as const) {
    for (const voice of [1, 2] as const) {
      const seq = ev.filter((e) => e.staff === staff && e.voice === voice);
      const q = seq.map(short);
      seq.forEach((e, i) => {
        if (q[i] && (q[i - 1] || q[i + 1])) for (const n of e.notes) out.push({ id: n.id, kind: 'staccato' });
      });
    }
  }
  return out;
}

const deviation = (xs: number[]): number => {
  const m = median(xs);
  return median(xs.map((x) => Math.abs(x - m)));
};

// Tops against tops, or a melody over a soft accompaniment is one row of accents
export function accents(ev: Event[], p: AccentParams): ArticulationMark[] {
  const vels = new Set<number>();
  for (const e of ev) for (const n of e.notes) vels.add(n.velocity);
  if (vels.size < 2) return [];
  const out: ArticulationMark[] = [];
  for (const staff of [1, 2] as const) {
    for (const voice of [1, 2] as const) {
      const seq = ev.filter((e) => e.staff === staff && e.voice === voice);
      const loud = new Set<number>();
      const tops = seq.map((e) => e.notes[e.notes.length - 1]);
      const inner = seq.flatMap((e) => e.notes.slice(0, -1));
      for (const list of [tops, inner]) {
        list.forEach((n, i) => {
          const before = list.slice(Math.max(0, i - p.around), i).map((x) => x.velocity);
          const after = list.slice(i + 1, i + 1 + p.around).map((x) => x.velocity);
          if (before.length + after.length < p.around) return;
          const sides = [before, after].filter((s) => s.length);
          const over = n.velocity - Math.max(...sides.map(median));
          if (over >= p.above && over >= p.deviations * Math.max(...sides.map(deviation))) loud.add(n.id);
        });
      }
      for (const e of seq) {
        const cands = e.notes.filter((n) => loud.has(n.id));
        if (!cands.length) continue;
        const best = cands.reduce((a, b) => (b.velocity >= a.velocity ? b : a));
        out.push({ id: best.id, kind: 'accent' });
      }
    }
  }
  return out;
}

export function arpeggios(notes: QNote[], clock: Clock, p: ArpeggioParams): Arpeggio[] {
  const sorted = [...notes].sort((a, b) => a.start - b.start || a.staff - b.staff || a.pitch - b.pitch || a.id - b.id);
  const out: Arpeggio[] = [];
  for (let i = 0; i < sorted.length; ) {
    let j = i + 1;
    while (j < sorted.length && sorted[j].start === sorted[i].start && sorted[j].staff === sorted[i].staff) j++;
    const chord = sorted.slice(i, j);
    i = j;
    if (chord.length < p.minNotes) continue;
    const ts: number[] = [];
    for (const n of chord) {
      const pl = clock.of(n.id);
      if (!pl) break;
      ts.push(pl.onset);
    }
    if (ts.length < chord.length) continue;
    let top = -Infinity;
    let rolled = true;
    for (const t of ts) {
      if (t < top - p.slack) rolled = false;
      top = Math.max(top, t);
    }
    if (!rolled) continue;
    const by = [...ts].sort((a, b) => a - b);
    const spread = by[by.length - 1] - by[0];
    let gap = 0;
    for (let k = 1; k < by.length; k++) gap = Math.max(gap, by[k] - by[k - 1]);
    if (spread >= p.minSpread && spread <= p.maxSpread && (by.length < 3 || gap <= p.maxShare * spread)) out.push({ ids: chord.map((n) => n.id) });
  }
  return out;
}
