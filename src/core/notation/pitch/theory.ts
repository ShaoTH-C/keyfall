import type { Spelling } from '../../contracts.ts';

export type Step = Spelling['step'];
export type Mode = 'major' | 'minor';

export const STEPS: readonly Step[] = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
export const STEP_PC = [0, 2, 4, 5, 7, 9, 11];
// on the line of fifths, C = 0
const STEP_LOF = [0, 2, 4, -1, 1, 3, 5];
const SHARP_ORDER = [3, 0, 4, 1, 5, 2, 6]; // F C G D A E B
// b2, 2, b3, 3, 4, #4, 5, b6, 6, b7, 7
export const MORPH_INT = [0, 1, 1, 2, 2, 3, 3, 4, 5, 5, 6, 6];

export const mod = (a: number, m: number): number => ((a % m) + m) % m;

export interface Pc {
  step: number;
  alter: number;
}

export function keyAlter(fifths: number, step: number): number {
  const pos = SHARP_ORDER.indexOf(step);
  if (fifths > 0) return pos < fifths ? 1 : 0;
  if (fifths < 0) return 6 - pos < -fifths ? -1 : 0;
  return 0;
}

export const pcOf = (s: Pc): number => mod(STEP_PC[s.step] + s.alter, 12);
export const lof = (s: Pc): number => STEP_LOF[s.step] + 7 * s.alter;

export function fromLof(pos: number): Pc {
  return { step: SHARP_ORDER[mod(pos + 1, 7)], alter: Math.floor((pos + 1) / 7) };
}

export const alterFor = (step: number, pc: number): number => mod(pc - STEP_PC[step] + 6, 12) - 6;

export function spellingsOf(pc: number): Pc[] {
  const out: Pc[] = [];
  for (let step = 0; step < 7; step++) {
    const alter = alterFor(step, pc);
    if (Math.abs(alter) <= 2) out.push({ step, alter });
  }
  return out;
}

export function toSpelling(pitch: number, s: Pc): Spelling {
  return {
    step: STEPS[s.step],
    alter: s.alter as Spelling['alter'],
    octave: Math.floor((pitch - STEP_PC[s.step] - s.alter) / 12) - 1,
  };
}

export const diatonic = (s: Spelling): number => s.octave * 7 + STEPS.indexOf(s.step);

export function tonicOf(fifths: number, mode: Mode): Pc {
  return fromLof(mode === 'major' ? fifths : fifths + 3);
}

export function diatonicSpelling(pc: number, fifths: number): Pc | null {
  for (let step = 0; step < 7; step++) {
    const alter = keyAlter(fifths, step);
    if (mod(STEP_PC[step] + alter, 12) === pc) return { step, alter };
  }
  return null;
}

export function spellFromTonic(pc: number, tonic: Pc): Pc {
  const step = mod(tonic.step + MORPH_INT[mod(pc - pcOf(tonic), 12)], 7);
  return { step, alter: alterFor(step, pc) };
}

export function spellAbove(root: Pc, steps: number, pc: number): Pc {
  const step = mod(root.step + steps, 7);
  return { step, alter: alterFor(step, pc) };
}

export const samePc = (a: Pc, b: Pc): boolean => a.step === b.step && a.alter === b.alter;

export function accidentalCost(s: Pc, fifths: number): number {
  if (s.alter === keyAlter(fifths, s.step)) return 0;
  return Math.abs(s.alter) === 2 ? 3 : 1;
}
