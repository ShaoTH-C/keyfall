import type { Regime, ScoreOptions, Spelling } from '../../core/contracts.ts';

const MAJOR = ['C♭', 'G♭', 'D♭', 'A♭', 'E♭', 'B♭', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F♯', 'C♯'];
const MINOR = ['a♭', 'e♭', 'b♭', 'f', 'c', 'g', 'd', 'a', 'e', 'b', 'f♯', 'c♯', 'g♯', 'd♯', 'a♯'];

export type Mode = 'major' | 'minor';

export function keyName(fifths: number, mode: Mode): string {
  const i = Math.max(-7, Math.min(7, Math.round(fifths))) + 7;
  return mode === 'minor' ? `${MINOR[i]} 小调` : `${MAJOR[i]} 大调`;
}

export function signatureText(fifths: number): string {
  if (fifths === 0) return '无升降号';
  return fifths > 0 ? `${fifths} 个升号` : `${-fifths} 个降号`;
}

export const KEY_CHOICES: { fifths: number; mode: Mode }[] = [];
for (const mode of ['major', 'minor'] as const) for (let f = -7; f <= 7; f++) KEY_CHOICES.push({ fifths: f, mode });

export const TIME_SIGNATURES: [number, number][] = [
  [2, 4],
  [3, 4],
  [4, 4],
  [5, 4],
  [6, 4],
  [2, 2],
  [3, 8],
  [6, 8],
  [9, 8],
  [12, 8],
];

export function timeText(ts: [number, number]): string {
  return `${ts[0]}/${ts[1]}`;
}

export const GRID_LABEL: Record<8 | 16 | 32, string> = { 8: '八分', 16: '十六分', 32: '三十二分' };

export const REGIME_LABEL: Record<Regime, string> = {
  quantised: '对齐网格（软件生成的视频）',
  performance: '真人演奏（速度有起伏）',
};

export function bpmText(bpm: number): string {
  return bpm >= 100 ? String(Math.round(bpm)) : String(Math.round(bpm * 10) / 10);
}

// a beat is a dotted quarter in 6/8, 9/8 and 12/8
export function pickupBeats(quarters: number, ts: [number, number]): number {
  const compound = ts[1] === 8 && ts[0] % 3 === 0 && ts[0] > 3;
  const beat = compound ? 1.5 : 4 / ts[1];
  return Math.round((quarters / beat) * 100) / 100;
}

export type TempoScale = NonNullable<ScoreOptions['tempoScale']>;

const ACCIDENTAL: Record<Spelling['alter'], string> = { [-2]: '𝄫', [-1]: '♭', 0: '', 1: '♯', 2: '𝄪' };

// C♯4
export function spellingText(s: Spelling): string {
  return `${s.step}${ACCIDENTAL[s.alter]}${s.octave}`;
}
