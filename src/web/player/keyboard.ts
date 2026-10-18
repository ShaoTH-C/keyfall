export const PIANO_LOW = 21;
export const PIANO_HIGH = 108;
const MIN_SPAN = 48;

const BLACK_PCS = new Set([1, 3, 6, 8, 10]);
// centre offset in white-key widths, same numbers as vision/keyboard.ts
const BLACK_OFFSET: Record<number, number> = { 1: -0.071, 3: 0.105, 6: -0.133, 8: 0.016, 10: 0.145 };
export const BLACK_WIDTH = 0.6;
export const BLACK_LENGTH = 0.62;

export const isBlack = (m: number) => BLACK_PCS.has(((m % 12) + 12) % 12);

export interface PianoKey {
  midi: number;
  black: boolean;
  x: number;
  w: number;
}

export interface PianoLayout {
  lo: number;
  hi: number;
  width: number;
  whiteWidth: number;
  whites: PianoKey[];
  blacks: PianoKey[];
  // index is midi - lo
  byMidi: PianoKey[];
}

export function keyRange(range: [number, number] | null): [number, number] {
  if (!range) return [PIANO_LOW, PIANO_HIGH];
  const clamp = (m: number) => Math.max(PIANO_LOW, Math.min(PIANO_HIGH, Math.round(m)));
  const a = clamp(range[0]);
  const b = Math.max(a, clamp(range[1]));
  let lo = Math.max(PIANO_LOW, Math.floor(a / 12) * 12);
  let hi = Math.ceil(b / 12) * 12;
  if (hi <= lo) hi = lo + 12;
  hi = Math.min(PIANO_HIGH, hi);
  let below = true;
  while (hi - lo < MIN_SPAN) {
    const down = lo > PIANO_LOW;
    const up = hi < PIANO_HIGH;
    if (!down && !up) break;
    if (down && (below || !up)) lo = Math.max(PIANO_LOW, lo - 12);
    else hi = Math.min(PIANO_HIGH, hi + 12);
    below = !below;
  }
  return [lo, hi];
}

// lo and hi must be white keys
export function pianoLayout(lo: number, hi: number, width: number): PianoLayout {
  const whites: PianoKey[] = [];
  const blacks: PianoKey[] = [];
  const byMidi: PianoKey[] = [];
  let count = 0;
  for (let m = lo; m <= hi; m++) if (!isBlack(m)) count++;
  const ww = width / Math.max(1, count);
  let i = 0;
  for (let m = lo; m <= hi; m++) {
    if (isBlack(m)) continue;
    const k = { midi: m, black: false, x: i * ww, w: ww };
    whites.push(k);
    byMidi[m - lo] = k;
    i++;
  }
  for (let m = lo + 1; m < hi; m++) {
    if (!isBlack(m)) continue;
    const left = byMidi[m - 1 - lo];
    const c = left.x + (1 + BLACK_OFFSET[m % 12]) * ww;
    const k = { midi: m, black: true, x: c - (BLACK_WIDTH * ww) / 2, w: BLACK_WIDTH * ww };
    blacks.push(k);
    byMidi[m - lo] = k;
  }
  return { lo, hi, width, whiteWidth: ww, whites, blacks, byMidi };
}

export function keyAt(layout: PianoLayout, midi: number): PianoKey | undefined {
  return midi >= layout.lo && midi <= layout.hi ? layout.byMidi[midi - layout.lo] : undefined;
}

export function noteName(midi: number): string {
  const names = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
  return names[((midi % 12) + 12) % 12] + (Math.floor(midi / 12) - 1);
}
