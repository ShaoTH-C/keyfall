import { TPQ } from '../../contracts.ts';
import type { Arpeggio, ArticulationMark, QNote, Slur } from '../../contracts.ts';
import { median, upperBound } from './timing.ts';
import type { Clock, Event } from './timing.ts';

export interface StaccatoParams {
  minWritten: number;
  ratio: number;
}

export interface AccentParams {
  around: number;
  above: number;
}

export interface ArpeggioParams {
  minNotes: number;
  minSpread: number;
  maxSpread: number;
  slack: number;
}

export const STACCATO_DEFAULTS: StaccatoParams = { minWritten: TPQ / 2, ratio: 0.5 };
export const ACCENT_DEFAULTS: AccentParams = { around: 4, above: 18 };
export const ARPEGGIO_DEFAULTS: ArpeggioParams = { minNotes: 3, minSpread: 0.05, maxSpread: 0.15, slack: 0.005 };

export function staccatos(ev: Event[], clock: Clock, slurs: Slur[], byId: Map<number, QNote>, p: StaccatoParams): ArticulationMark[] {
  const starts: Record<1 | 2, number[]> = { 1: [], 2: [] };
  for (const e of ev) starts[e.staff].push(e.start);
  const spans = slurs.flatMap((s) => {
    const a = byId.get(s.from);
    const b = byId.get(s.to);
    return a && b ? [{ staff: a.staff, from: a.start, to: b.start }] : [];
  });
  const short = (e: Event): boolean => {
    const written = e.end - e.start;
    if (written < p.minWritten) return false;
    const ss = starts[e.staff];
    const k = upperBound(ss, e.start);
    if (k < ss.length && ss[k] < e.end) return false;
    if (spans.some((s) => s.staff === e.staff && s.from <= e.start && e.start <= s.to)) return false;
    const spt = clock.secondsPerTick(e.start);
    if (!spt) return false;
    let n = 0;
    for (const q of e.notes) {
      const pl = clock.of(q.id);
      if (pl && pl.offset - pl.onset <= p.ratio * written * spt) n++;
    }
    return n > 0 && 2 * n >= e.notes.length;
  };
  const out: ArticulationMark[] = [];
  for (const staff of [1, 2] as const) {
    for (const voice of [1, 2] as const) {
      const seq = ev.filter((e) => e.staff === staff && e.voice === voice);
      const q = seq.map(short);
      seq.forEach((e, i) => {
        if (!q[i]) return;
        if (![i - 2, i - 1, i + 1, i + 2].some((j) => j >= 0 && j < seq.length && q[j])) return;
        for (const n of e.notes) out.push({ id: n.id, kind: 'staccato' });
      });
    }
  }
  return out;
}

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
          const around = list.slice(Math.max(0, i - p.around), i).concat(list.slice(i + 1, i + 1 + p.around));
          if (around.length < p.around) return;
          if (n.velocity >= median(around.map((x) => x.velocity)) + p.above) loud.add(n.id);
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
    let rolled = true;
    for (let k = 1; k < ts.length && rolled; k++) if (ts[k] < ts[k - 1] - p.slack) rolled = false;
    const spread = ts[ts.length - 1] - ts[0];
    if (rolled && spread >= p.minSpread && spread <= p.maxSpread) out.push({ ids: chord.map((n) => n.id) });
  }
  return out;
}
