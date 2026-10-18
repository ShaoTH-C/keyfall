import type { ChordKind, ChordSymbol } from '../../contracts.ts';

// ninthSeventh: without it a ninth chord is an add9
export type ToneRole = 'root' | 'third' | 'fifth' | 'altered' | 'seventh' | 'ninthSeventh' | 'sixth' | 'ninth' | 'sus';

export interface Tone {
  iv: number;
  // letters above the root, a third = 2
  steps: number;
  role: ToneRole;
}

const R: Tone = { iv: 0, steps: 0, role: 'root' };
const m3: Tone = { iv: 3, steps: 2, role: 'third' };
const M3: Tone = { iv: 4, steps: 2, role: 'third' };
const P5: Tone = { iv: 7, steps: 4, role: 'fifth' };
const d5: Tone = { iv: 6, steps: 4, role: 'altered' };
const A5: Tone = { iv: 8, steps: 4, role: 'altered' };
const m7: Tone = { iv: 10, steps: 6, role: 'seventh' };
const M7: Tone = { iv: 11, steps: 6, role: 'seventh' };
const d7: Tone = { iv: 9, steps: 6, role: 'altered' };
const M6: Tone = { iv: 9, steps: 5, role: 'sixth' };
const M9: Tone = { iv: 2, steps: 1, role: 'ninth' };
const m7n: Tone = { ...m7, role: 'ninthSeventh' };
const M7n: Tone = { ...M7, role: 'ninthSeventh' };
const S2: Tone = { iv: 2, steps: 1, role: 'sus' };
const S4: Tone = { iv: 5, steps: 3, role: 'sus' };

export const CHORD_TONES: Record<ChordKind, readonly Tone[]> = {
  major: [R, M3, P5],
  minor: [R, m3, P5],
  augmented: [R, M3, A5],
  diminished: [R, m3, d5],
  dominant: [R, M3, P5, m7],
  'major-seventh': [R, M3, P5, M7],
  'minor-seventh': [R, m3, P5, m7],
  'diminished-seventh': [R, m3, d5, d7],
  'half-diminished': [R, m3, d5, m7],
  'major-sixth': [R, M3, P5, M6],
  'minor-sixth': [R, m3, P5, M6],
  'dominant-ninth': [R, M3, P5, m7n, M9],
  'major-ninth': [R, M3, P5, M7n, M9],
  'minor-ninth': [R, m3, P5, m7n, M9],
  'suspended-second': [R, S2, P5],
  'suspended-fourth': [R, S4, P5],
  power: [R, P5],
};

export const CHORD_KINDS = Object.keys(CHORD_TONES) as ChordKind[];

// Verovio prints it verbatim and draws a flat sign with the music font
export const KIND_TEXT: Record<ChordKind, string> = {
  major: '',
  minor: 'm',
  augmented: 'aug',
  diminished: 'dim',
  dominant: '7',
  'major-seventh': 'maj7',
  'minor-seventh': 'm7',
  'diminished-seventh': 'dim7',
  'half-diminished': 'm7♭5',
  'major-sixth': '6',
  'minor-sixth': 'm6',
  'dominant-ninth': '9',
  'major-ninth': 'maj9',
  'minor-ninth': 'm9',
  'suspended-second': 'sus2',
  'suspended-fourth': 'sus4',
  power: '5',
};

type Name = ChordSymbol['root'];

const noteName = (p: Name): string => p.step + (p.alter < 0 ? 'b' : p.alter > 0 ? '#' : '');

export function chordName(c: Pick<ChordSymbol, 'root' | 'kind' | 'bass'>): string {
  return noteName(c.root) + KIND_TEXT[c.kind].replace('♭', 'b') + (c.bass ? `/${noteName(c.bass)}` : '');
}

export function chordPcs(root: number, kind: ChordKind): number[] {
  return CHORD_TONES[kind].map((t) => (((root + t.iv) % 12) + 12) % 12);
}
