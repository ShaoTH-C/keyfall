import type { ImportHints, ScoreOptions } from '../../core/contracts.ts';
import type { Mode, TempoScale } from './music.ts';

export interface Corrections {
  tempoScale: TempoScale;
  tempoBpm?: number;
  timeSignature?: [number, number];
  downbeatShift: number;
  key?: { fifths: number; mode: Mode };
  grid?: 8 | 16 | 32;
  triplets: 'auto' | 'on' | 'off';
  swapHands: boolean;
  pitchShift: number;
}

export const NO_CORRECTIONS: Corrections = { tempoScale: 1, downbeatShift: 0, triplets: 'auto', swapHands: false, pitchShift: 0 };

export const BPM_RANGE = { min: 40, max: 240 } as const;

export function parseBpm(text: string): number | null {
  const n = Number(text.trim());
  if (!text.trim() || !Number.isFinite(n)) return null;
  return Math.min(BPM_RANGE.max, Math.max(BPM_RANGE.min, Math.round(n)));
}

export function sameCorrections(a: Corrections, b: Corrections): boolean {
  return (
    a.tempoScale === b.tempoScale &&
    a.tempoBpm === b.tempoBpm &&
    (a.timeSignature ? sameTime(a.timeSignature, b.timeSignature) : !b.timeSignature) &&
    a.downbeatShift === b.downbeatShift &&
    (a.key ? !!b.key && a.key.fifths === b.key.fifths && a.key.mode === b.key.mode : !b.key) &&
    a.grid === b.grid &&
    a.triplets === b.triplets &&
    a.swapHands === b.swapHands &&
    a.pitchShift === b.pitchShift
  );
}

export function isUncorrected(c: Corrections, base: Corrections = NO_CORRECTIONS): boolean {
  return sameCorrections(c, base);
}

export function toScoreOptions(title: string, c: Corrections, extra: { chords?: 'auto' | 'off' } = {}): ScoreOptions {
  const o: ScoreOptions = { title };
  if (c.tempoScale !== 1) o.tempoScale = c.tempoScale;
  if (c.tempoBpm) o.tempoBpm = c.tempoBpm;
  if (c.timeSignature) o.timeSignature = c.timeSignature;
  if (c.downbeatShift) o.downbeatShift = c.downbeatShift;
  if (c.key) {
    o.keyFifths = c.key.fifths;
    o.mode = c.key.mode;
  }
  if (c.grid) o.grid = c.grid;
  if (c.triplets !== 'auto') o.triplets = c.triplets;
  if (c.swapHands) o.swapHands = true;
  if (extra.chords === 'off') o.chordSymbols = 'off';
  return o;
}

export function fromHints(h: ImportHints, trusted: boolean): Corrections {
  const c: Corrections = { ...NO_CORRECTIONS };
  if (h.keyFifths !== undefined) c.key = { fifths: h.keyFifths, mode: h.mode ?? 'major' };
  if (!trusted && h.timeSignature) c.timeSignature = h.timeSignature;
  return c;
}

export function scaleTempo(current: TempoScale, dir: 'double' | 'halve'): TempoScale | null {
  if (dir === 'double') return current === 0.5 ? 1 : current === 1 ? 2 : null;
  return current === 2 ? 1 : current === 1 ? 0.5 : null;
}

export function sameTime(a: [number, number] | undefined, b: [number, number] | undefined): boolean {
  return !!a && !!b && a[0] === b[0] && a[1] === b[1];
}
