import { TPQ } from '../contracts.ts';
import { mod } from './grid.ts';
import { tr } from '../lang.ts';

// Krumhansl & Kessler 1982 probe-tone profiles
const KK_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KK_MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
const MAJOR_SCALE = [0, 2, 4, 5, 7, 9, 11];
const MAJOR_NAMES = ['G♭', 'D♭', 'A♭', 'E♭', 'B♭', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F♯'];
const MINOR_NAMES = ['E♭', 'B♭', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F♯', 'C♯', 'G♯', 'D♯'];

export interface KeyGuess {
  tonic: number;
  mode: 'major' | 'minor';
  fifths: number;
  scale: Set<number>;
}

export function signatureFifths(tonic: number, mode: 'major' | 'minor'): number {
  const f = mod((mode === 'major' ? tonic : tonic + 3) * 7, 12);
  return f > 6 ? f - 12 : f;
}

export function keyOf(tonic: number, mode: 'major' | 'minor'): KeyGuess {
  const fifths = signatureFifths(tonic, mode);
  const major = mod(fifths * 7, 12);
  return { tonic: mod(tonic, 12), mode, fifths, scale: new Set(MAJOR_SCALE.map((i) => (major + i) % 12)) };
}

export const keyName = (k: KeyGuess): string => `${(k.mode === 'major' ? MAJOR_NAMES : MINOR_NAMES)[k.fifths + 6]} ${k.mode === 'major' ? tr('大调', 'major') : tr('小调', 'minor')}`;

function corr(x: number[], y: number[]): number {
  const mx = x.reduce((a, b) => a + b, 0) / 12;
  const my = y.reduce((a, b) => a + b, 0) / 12;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < 12; i++) {
    sxy += (x[i] - mx) * (y[i] - my);
    sxx += (x[i] - mx) ** 2;
    syy += (y[i] - my) ** 2;
  }
  return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : 0;
}

export function estimateKey(notes: { pitch: number; start: number; end: number }[]): KeyGuess {
  const h = new Array<number>(12).fill(0);
  for (const n of notes) h[mod(n.pitch, 12)] += Math.min(n.end - n.start, 2 * TPQ) / TPQ + 0.25;
  if (!h.some((v) => v > 0)) return keyOf(0, 'major');
  let best = { r: -Infinity, tonic: 0, mode: 'major' as 'major' | 'minor' };
  for (const mode of ['major', 'minor'] as const) {
    const prof = mode === 'major' ? KK_MAJOR : KK_MINOR;
    for (let t = 0; t < 12; t++) {
      const r = corr(h, prof.map((_, i) => prof[mod(i - t, 12)]));
      if (r > best.r + 1e-9 || (Math.abs(r - best.r) <= 1e-9 && Math.abs(signatureFifths(t, mode)) < Math.abs(signatureFifths(best.tonic, best.mode)))) {
        best = { r, tonic: t, mode };
      }
    }
  }
  return keyOf(best.tonic, best.mode);
}
