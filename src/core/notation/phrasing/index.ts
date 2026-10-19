import { TPQ } from '../../contracts.ts';
import type { AnalyzePhrasing, ArticulationMark, PhrasingResult, QNote, TimedNote } from '../../contracts.ts';
import { ACCENT_DEFAULTS, accents, ARPEGGIO_DEFAULTS, arpeggios, STACCATO_DEFAULTS, staccatos } from './marks.ts';
import type { AccentParams, ArpeggioParams, StaccatoParams } from './marks.ts';
import { disjointSlurs, FIGURE_DEFAULTS, figureSlurs, MELODY_DEFAULTS, melodySlurs } from './slurs.ts';
import type { FigureParams, MelodyParams } from './slurs.ts';
import { Clock, events } from './timing.ts';
import type { Grid } from './timing.ts';

export { barPieces, disjointSlurs, FIGURE_DEFAULTS, figureSlurs, MELODY_DEFAULTS, melodySlurs } from './slurs.ts';
export type { FigureParams, MelodyParams } from './slurs.ts';
export { ACCENT_DEFAULTS, accents, ARPEGGIO_DEFAULTS, arpeggios, STACCATO_DEFAULTS, staccatos } from './marks.ts';
export type { AccentParams, ArpeggioParams, StaccatoParams } from './marks.ts';
export { Clock, barIndex, events } from './timing.ts';
export type { Event, Grid } from './timing.ts';

export interface PhrasingParams {
  melody: MelodyParams;
  figure: FigureParams;
  staccato: StaccatoParams;
  accent: AccentParams;
  arpeggio: ArpeggioParams;
}

export const DEFAULT_PHRASING_PARAMS: PhrasingParams = {
  melody: MELODY_DEFAULTS,
  figure: FIGURE_DEFAULTS,
  staccato: STACCATO_DEFAULTS,
  accent: ACCENT_DEFAULTS,
  arpeggio: ARPEGGIO_DEFAULTS,
};

export function analyzePhrasingWith(notes: QNote[], timed: TimedNote[], grid: Grid, p: PhrasingParams = DEFAULT_PHRASING_PARAMS): PhrasingResult {
  const warnings: string[] = [];
  const barTicks = grid.barTicks > 0 ? grid.barTicks : 4 * TPQ;
  if (barTicks !== grid.barTicks) warnings.push(`bar length ${grid.barTicks} replaced by a 4/4 bar`);
  const beatTicks = grid.beatTicks > 0 ? grid.beatTicks : TPQ;
  const clean = notes.filter((n) => Number.isFinite(n.start) && Number.isFinite(n.end) && n.end > n.start);
  const clock = new Clock(clean, timed, beatTicks);
  const untimed = clean.filter((n) => !clock.of(n.id)).length;
  if (untimed) warnings.push(`${untimed} notes have no played timing: slurs there go by the written gaps, no staccato or arpeggio signs`);
  const ev = events(clean);
  const byId = new Map(clean.map((n) => [n.id, n]));

  const found = [...melodySlurs(ev, clock, barTicks, p.melody), ...figureSlurs(clean, barTicks, p.figure)];
  const { slurs, dropped } = disjointSlurs(found, byId);
  if (dropped) warnings.push(`${dropped} overlapping slurs dropped`);

  const articulations: ArticulationMark[] = [...staccatos(ev, clock, slurs, byId, p.staccato), ...accents(ev, p.accent)];
  if (clean.length && new Set(clean.map((n) => n.velocity)).size < 2) warnings.push('velocities all equal: no accents');
  const order = (m: ArticulationMark) => byId.get(m.id)!;
  articulations.sort((a, b) => {
    const x = order(a);
    const y = order(b);
    return x.start - y.start || x.staff - y.staff || x.voice - y.voice || x.pitch - y.pitch || x.id - y.id || a.kind.localeCompare(b.kind);
  });

  return { slurs, articulations, arpeggios: arpeggios(clean, clock, p.arpeggio), warnings };
}

export const analyzePhrasing: AnalyzePhrasing = (notes, timed, grid) => analyzePhrasingWith(notes, timed, grid);
