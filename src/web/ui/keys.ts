import type { Calibration } from '../../core/contracts.ts';
import { layoutKeys, midiName } from '../../core/vision/keyboard.ts';
import { tr } from '../../core/lang.ts';

export interface KeyboardPreset {
  keys: number;
  lowest: number;
  highest: number;
}

export const PRESETS: KeyboardPreset[] = [
  { keys: 88, lowest: 21, highest: 108 },
  { keys: 76, lowest: 28, highest: 103 },
  { keys: 61, lowest: 36, highest: 96 },
  { keys: 49, lowest: 36, highest: 84 },
  { keys: 37, lowest: 48, highest: 84 },
  { keys: 25, lowest: 48, highest: 72 },
];

const WHITE_PC = new Set([0, 2, 4, 5, 7, 9, 11]);
const BLACK_LENGTH = 0.62;

export function isWhite(midi: number): boolean {
  return WHITE_PC.has(((midi % 12) + 12) % 12);
}

export function rangeText(lowest: number, highest: number, keys = highest - lowest + 1): string {
  return `${tr(`${keys} 键`, `${keys} keys`)} ${midiName(lowest)}–${midiName(highest)}`;
}

export function calibrationRange(cal: Calibration): string {
  return rangeText(cal.lowest, cal.highest, cal.keys.length);
}

export function canShift(cal: Calibration, semitones: number): boolean {
  return cal.lowest + semitones >= 0 && cal.highest + semitones <= 127;
}

export function shiftCalibration(cal: Calibration, semitones: number): Calibration {
  return {
    ...cal,
    lowest: cal.lowest + semitones,
    highest: cal.highest + semitones,
    keys: cal.keys.map((k) => ({ ...k, midi: k.midi + semitones })),
    rangeConfidence: 1,
    notes: [...cal.notes, `octave set by the user (${semitones > 0 ? '+' : ''}${semitones})`],
  };
}

export function shownCalibration(cal: Calibration, octave: { lowest: number; keys: number } | null): Calibration {
  return octave && octave.keys === cal.keys.length ? shiftCalibration(cal, octave.lowest - cal.lowest) : cal;
}

export interface ManualKeyboard {
  frameWidth: number;
  frameHeight: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
  lowest: number;
  highest: number;
  waterfallTop?: number;
}

export function manualCalibration(m: ManualKeyboard): Calibration {
  const left = Math.min(m.left, m.right);
  const right = Math.max(m.left, m.right);
  const hitY = Math.min(m.top, m.bottom);
  const kbBottom = Math.max(m.top, m.bottom);
  let whiteCount = 0;
  for (let k = m.lowest; k <= m.highest; k++) if (isWhite(k)) whiteCount++;
  const ww = (right - left) / whiteCount;
  const blackBottomY = hitY + BLACK_LENGTH * (kbBottom - hitY);
  const keys = layoutKeys({ lowest: m.lowest, highest: m.highest, x0: left, whiteWidth: ww, hitY, blackBottomY, kbBottom });
  const top = Math.max(0, Math.min(m.waterfallTop ?? 0, hitY - 1));
  return {
    frameWidth: m.frameWidth,
    frameHeight: m.frameHeight,
    keyboard: { x: left, y: hitY, w: right - left, h: kbBottom - hitY },
    hitY,
    blackBottomY,
    waterfall: { x: left, y: top, w: right - left, h: hitY - top },
    lowest: m.lowest,
    highest: m.highest,
    whiteWidth: ww,
    keys,
    confidence: 1,
    rangeConfidence: 1,
    source: 'manual',
    notes: [`manual: ${whiteCount} white keys, width ${ww.toFixed(2)}px`],
  };
}
