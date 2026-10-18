import type { ArrangeNote } from '../contracts.ts';

export interface Event {
  staff: 1 | 2;
  start: number;
  notes: ArrangeNote[];
}

export const byTime = (a: ArrangeNote, b: ArrangeNote): number => a.start - b.start || a.staff - b.staff || a.pitch - b.pitch || a.id - b.id;

export function eventsOf(notes: ArrangeNote[], staff: 1 | 2): Event[] {
  const out: Event[] = [];
  for (const n of notes.filter((x) => x.staff === staff).sort(byTime)) {
    const e = out[out.length - 1];
    if (e && e.start === n.start) e.notes.push(n);
    else out.push({ staff, start: n.start, notes: [n] });
  }
  return out;
}

export const top = (e: Event): ArrangeNote => e.notes[e.notes.length - 1];
export const bottom = (e: Event): ArrangeNote => e.notes[0];
export const spanOf = (e: Event): number => top(e).pitch - bottom(e).pitch;
export const anchorOf = (e: Event): ArrangeNote => (e.staff === 1 ? top(e) : bottom(e));
