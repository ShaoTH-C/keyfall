import type { PhrasingResult, QNote } from '../../../../src/core/contracts.ts';

export interface Counts {
  notes: number;
  melody: number;
  covered: number;
  slurs: number;
  lh: number;
  staccato: number;
  accents: number;
  arpeggios: number;
}

export function count(notes: QNote[], r: PhrasingResult): Counts {
  const byId = new Map(notes.map((n) => [n.id, n]));
  const spans = r.slurs.map((s) => ({ staff: byId.get(s.from)!.staff, from: byId.get(s.from)!.start, to: byId.get(s.to)!.start }));
  const onsets = new Set(notes.filter((n) => n.staff === 1 && n.voice === 1).map((n) => n.start));
  let covered = 0;
  for (const t of onsets) if (spans.some((s) => s.staff === 1 && s.from <= t && t <= s.to)) covered++;
  return {
    notes: notes.length,
    melody: onsets.size,
    covered,
    slurs: r.slurs.length,
    lh: spans.filter((s) => s.staff === 2).length,
    staccato: r.articulations.filter((a) => a.kind === 'staccato').length,
    accents: r.articulations.filter((a) => a.kind === 'accent').length,
    arpeggios: r.arpeggios.length,
  };
}

export const row = (name: string, c: Counts): string =>
  `${name.padEnd(10)} notes ${String(c.notes).padStart(4)}  melody ${String(c.melody).padStart(4)} covered ${((100 * c.covered) / Math.max(1, c.melody)).toFixed(0).padStart(3)}%  slurs ${String(c.slurs).padStart(3)} (lh ${String(c.lh).padStart(3)})  staccato ${String(c.staccato).padStart(3)}  accents ${String(c.accents).padStart(3)}  arpeggios ${String(c.arpeggios).padStart(2)}`;
