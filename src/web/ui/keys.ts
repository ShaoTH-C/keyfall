import type { Calibration, KeyGeom } from '../../core/contracts.ts';
import { midiName } from '../../core/vision/keyboard.ts';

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
const BLACK_OFFSET: Record<number, number> = { 1: -0.12, 3: 0.12, 6: -0.15, 8: 0, 10: 0.15 };
const BLACK_WIDTH = 0.58;
const BLACK_LENGTH = 0.62;

export function isWhite(midi: number): boolean {
  return WHITE_PC.has(((midi % 12) + 12) % 12);
}

export function rangeText(lowest: number, highest: number, keys = highest - lowest + 1): string {
  return `${keys} 键 ${midiName(lowest)}–${midiName(highest)}`;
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
  const whites: number[] = [];
  for (let k = m.lowest; k <= m.highest; k++) if (isWhite(k)) whites.push(k);
  const ww = (right - left) / whites.length;
  const blackBottomY = hitY + BLACK_LENGTH * (kbBottom - hitY);
  const whiteX = new Map(whites.map((k, i) => [k, left + i * ww]));
  const black = new Map<number, { x0: number; x1: number }>();
  for (let k = m.lowest + 1; k < m.highest; k++) {
    if (isWhite(k)) continue;
    const c = (whiteX.get(k - 1) as number) + ww + BLACK_OFFSET[k % 12] * ww;
    black.set(k, { x0: c - (BLACK_WIDTH * ww) / 2, x1: c + (BLACK_WIDTH * ww) / 2 });
  }
  const whiteRoiY0 = blackBottomY + 0.2 * (kbBottom - blackBottomY);
  const whiteRoiH = Math.max(1, 0.6 * (kbBottom - blackBottomY));
  const blackRoiY0 = hitY + 0.25 * (blackBottomY - hitY);
  const blackRoiH = Math.max(1, 0.55 * (blackBottomY - hitY));
  const keys: KeyGeom[] = [];
  for (const k of whites) {
    const x0 = whiteX.get(k) as number;
    const x1 = x0 + ww;
    const lane0 = Math.max(x0, black.get(k - 1)?.x1 ?? x0) + 0.08 * ww;
    const lane1 = Math.min(x1, black.get(k + 1)?.x0 ?? x1) - 0.08 * ww;
    keys.push({
      midi: k,
      black: false,
      x0,
      x1,
      roi: { x: x0 + 0.25 * ww, y: whiteRoiY0, w: 0.5 * ww, h: whiteRoiH },
      lane: lane1 - lane0 >= 1 ? { x0: lane0, x1: lane1 } : { x0: x0 + 0.4 * ww, x1: x1 - 0.4 * ww },
    });
  }
  for (const [k, g] of black) {
    const w = g.x1 - g.x0;
    keys.push({
      midi: k,
      black: true,
      x0: g.x0,
      x1: g.x1,
      roi: { x: g.x0 + 0.25 * w, y: blackRoiY0, w: 0.5 * w, h: blackRoiH },
      lane: { x0: g.x0 + 0.2 * w, x1: g.x1 - 0.2 * w },
    });
  }
  keys.sort((a, b) => a.midi - b.midi);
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
    notes: [`manual: ${whites.length} white keys, width ${ww.toFixed(2)}px`],
  };
}
