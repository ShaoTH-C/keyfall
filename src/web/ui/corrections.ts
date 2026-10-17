import type { ScoreOptions } from '../../core/contracts.ts';
import type { Mode, TempoScale } from './music.ts';

export interface Corrections {
  tempoScale: TempoScale;
  timeSignature?: [number, number];
  downbeatShift: number;
  key?: { fifths: number; mode: Mode };
  grid?: 8 | 16 | 32;
  triplets: 'auto' | 'on' | 'off';
  swapHands: boolean;
  pitchShift: number;
}

export const NO_CORRECTIONS: Corrections = { tempoScale: 1, downbeatShift: 0, triplets: 'auto', swapHands: false, pitchShift: 0 };

export function isUncorrected(c: Corrections): boolean {
  return (
    c.tempoScale === 1 &&
    !c.timeSignature &&
    c.downbeatShift === 0 &&
    !c.key &&
    !c.grid &&
    c.triplets === 'auto' &&
    !c.swapHands &&
    c.pitchShift === 0
  );
}

export function toScoreOptions(title: string, c: Corrections): ScoreOptions {
  const o: ScoreOptions = { title };
  if (c.tempoScale !== 1) o.tempoScale = c.tempoScale;
  if (c.timeSignature) o.timeSignature = c.timeSignature;
  if (c.downbeatShift) o.downbeatShift = c.downbeatShift;
  if (c.key) {
    o.keyFifths = c.key.fifths;
    o.mode = c.key.mode;
  }
  if (c.grid) o.grid = c.grid;
  if (c.triplets !== 'auto') o.triplets = c.triplets;
  if (c.swapHands) o.swapHands = true;
  return o;
}

export function scaleTempo(current: TempoScale, dir: 'double' | 'halve'): TempoScale | null {
  if (dir === 'double') return current === 0.5 ? 1 : current === 1 ? 2 : null;
  return current === 2 ? 1 : current === 1 ? 0.5 : null;
}

export function sameTime(a: [number, number] | undefined, b: [number, number] | undefined): boolean {
  return !!a && !!b && a[0] === b[0] && a[1] === b[1];
}
