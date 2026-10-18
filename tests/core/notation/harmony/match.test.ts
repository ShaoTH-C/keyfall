import { describe, expect, it } from 'vitest';
import type { ChordKind } from '../../../../src/core/contracts.ts';
import {
  CHORD_KINDS,
  CHORD_TONES,
  ChordScorer,
  DEFAULT_HARMONY_PARAMS,
  KIND_TEXT,
  chordName,
  chordPcs,
  diatonicTriad,
  rankChords,
  spellChord,
  symbolPcs,
} from '../../../../src/core/notation/harmony/index.ts';

const w = (spec: Record<number, number>) => Array.from({ length: 12 }, (_, pc) => spec[pc] ?? 0);
const top = (weights: number[], bass = -1, key: { fifths: number; mode: 'major' | 'minor' } | null = null) => {
  const r = rankChords(weights, bass, key)[0];
  return `${r.root}:${r.kind}`;
};

describe('templates', () => {
  it('has the 17 contract kinds, root first, with Verovio kind texts', () => {
    expect(CHORD_KINDS).toHaveLength(17);
    for (const k of CHORD_KINDS) {
      expect(CHORD_TONES[k][0].iv).toBe(0);
      expect(typeof KIND_TEXT[k]).toBe('string');
    }
    expect(Object.values(KIND_TEXT)).toEqual(['', 'm', 'aug', 'dim', '7', 'maj7', 'm7', 'dim7', 'm7♭5', '6', 'm6', '9', 'maj9', 'm9', 'sus2', 'sus4', '5']);
  });

  it('chordPcs lists the tones above any root', () => {
    expect(chordPcs(0, 'dominant')).toEqual([0, 4, 7, 10]);
    expect(chordPcs(11, 'half-diminished')).toEqual([11, 2, 5, 9]);
    expect(chordPcs(-3, 'minor')).toEqual([9, 0, 4]);
    expect(chordPcs(2, 'minor-ninth')).toEqual([2, 5, 9, 0, 4]);
  });

  it('chordName prints ASCII symbols', () => {
    expect(chordName({ root: { step: 'C', alter: 1 }, kind: 'minor-seventh' })).toBe('C#m7');
    expect(chordName({ root: { step: 'B', alter: -1 }, kind: 'major-seventh', bass: { step: 'D', alter: 0 } })).toBe('Bbmaj7/D');
    expect(chordName({ root: { step: 'B', alter: 0 }, kind: 'half-diminished' })).toBe('Bm7b5');
    expect(chordName({ root: { step: 'G', alter: 0 }, kind: 'major', bass: { step: 'B', alter: 0 } })).toBe('G/B');
  });

  it('symbolPcs reads a spelled symbol back as pitch classes', () => {
    expect(symbolPcs({ root: { step: 'E', alter: -1 }, kind: 'major' })).toEqual([3, 7, 10]);
    expect(symbolPcs({ root: { step: 'B', alter: 1 }, kind: 'diminished-seventh' })).toEqual([0, 3, 6, 9]);
  });
});

describe('rankChords on pitch-class weights', () => {
  it.each(CHORD_KINDS.map((k) => [k] as const))('%s in root position on every root', (kind: ChordKind) => {
    for (let root = 0; root < 12; root++) {
      const spec: Record<number, number> = {};
      for (const pc of chordPcs(root, kind)) spec[pc] = 1;
      spec[root] += 1;
      expect(top(w(spec), root)).toBe(`${root}:${kind}`);
    }
  });

  it('keeps the chord when another tone is in the bass (inversions)', () => {
    expect(top(w({ 0: 1, 4: 2, 7: 1 }), 4)).toBe('0:major');
    expect(top(w({ 0: 1, 4: 1, 7: 2 }), 7)).toBe('0:major');
    expect(top(w({ 7: 1, 11: 2, 2: 1, 5: 1 }), 11)).toBe('7:dominant');
    expect(top(w({ 7: 1, 11: 1, 2: 1, 5: 2 }), 5)).toBe('7:dominant');
    expect(top(w({ 9: 1, 0: 2, 4: 1 }), 0)).toBe('9:minor');
  });

  it('lets the bass decide between chords with the same tones', () => {
    // C6 = Am7, Cm6 = Am7b5, Csus2 = Gsus4
    expect(top(w({ 0: 2, 4: 1, 7: 1, 9: 1 }), 0)).toBe('0:major-sixth');
    expect(top(w({ 0: 1, 4: 1, 7: 1, 9: 2 }), 9)).toBe('9:minor-seventh');
    expect(top(w({ 0: 2, 3: 1, 7: 1, 9: 1 }), 0)).toBe('0:minor-sixth');
    expect(top(w({ 9: 2, 0: 1, 3: 1, 7: 1 }), 9)).toBe('9:half-diminished');
    expect(top(w({ 0: 2, 2: 1, 7: 1 }), 0)).toBe('0:suspended-second');
    expect(top(w({ 7: 2, 0: 1, 2: 1 }), 7)).toBe('7:suspended-fourth');
    for (const bass of [1, 4, 7, 10]) expect(top(w({ 1: 1, 4: 1, 7: 1, 10: 1, [bass]: 2 }), bass)).toBe(`${bass}:diminished-seventh`);
    for (const bass of [0, 4, 8]) expect(top(w({ 0: 1, 4: 1, 8: 1, [bass]: 2 }), bass)).toBe(`${bass}:augmented`);
  });

  it('wants a real share of the seventh before it writes one', () => {
    expect(top(w({ 0: 3, 4: 2, 7: 2, 10: 0.15 }), 0)).toBe('0:major');
    expect(top(w({ 0: 3, 4: 2, 7: 2, 10: 1 }), 0)).toBe('0:dominant');
    expect(top(w({ 0: 3, 4: 2, 7: 2, 11: 1 }), 0)).toBe('0:major-seventh');
  });

  it('writes a power chord only for a bare fifth', () => {
    expect(top(w({ 0: 3, 7: 2 }), 0)).toBe('0:power');
    expect(top(w({ 0: 3, 7: 2, 4: 0.4, 2: 0.3 }), 0)).toBe('0:major');
  });

  it('never calls a chord with a real third sus or power (an add9 is the major chord)', () => {
    const score = (weights: number[], kind: ChordKind) => rankChords(weights, 0).find((r) => r.root === 0 && r.kind === kind)!.score;
    expect(score(w({ 0: 4, 7: 2, 2: 2, 4: 0.9 }), 'suspended-second')).toBe(-Infinity);
    expect(score(w({ 0: 4, 7: 2, 5: 2, 4: 0.9 }), 'suspended-fourth')).toBe(-Infinity);
    expect(score(w({ 0: 4, 7: 2, 3: 0.9 }), 'power')).toBe(-Infinity);
    expect(top(w({ 0: 4, 7: 2, 2: 2, 4: 0.9 }), 0)).toBe('0:major');
    expect(top(w({ 0: 4, 7: 2, 2: 2, 4: 0.2 }), 0)).toBe('0:suspended-second');
  });

  it('uses the key for a bare third: C-E is C major in C, A minor in A minor', () => {
    expect(top(w({ 0: 1, 4: 1 }), -1, { fifths: 0, mode: 'major' })).toBe('0:major');
    expect(top(w({ 0: 1, 4: 1, 9: 0.5 }), -1, { fifths: 0, mode: 'minor' })).toBe('9:minor');
  });

  it('treats secondary dominants as cheaper than other chromatic chords', () => {
    const s = new ChordScorer();
    const t = s.keyTable({ fifths: 0, mode: 'major' });
    const k = (kind: ChordKind) => CHORD_KINDS.indexOf(kind);
    expect(t[4 * 17 + k('dominant')]).toBeGreaterThan(t[8 * 17 + k('dominant')]);
    expect(t[0 * 17 + k('major')]).toBe(0);
    expect(s.keyTable(null)[0 * 17 + k('dominant')]).toBe(DEFAULT_HARMONY_PARAMS.kindPrior.dominant);
    const weights = w({ 4: 2, 8: 1, 11: 1, 2: 1 });
    const best = s.best(weights, 5, 4, t);
    expect(`${best.root}:${CHORD_KINDS[best.ki]}`).toBe(top(weights, 4, { fifths: 0, mode: 'major' }));
    expect(best.score).toBeCloseTo(s.score(weights, 5, 4, t, best.root, best.ki));
  });

  it('reports the chord-tone share as fit', () => {
    const r = rankChords(w({ 0: 2, 4: 1, 7: 1, 2: 1 }), 0)[0];
    expect(r.kind).toBe('major');
    expect(r.fit).toBeCloseTo(0.8);
  });
});

describe('spellChord', () => {
  const sp = (root: number, kind: ChordKind, bass: number | null, fifths: number, mode: 'major' | 'minor' = 'major') =>
    chordName({ ...spellChord(root, kind, bass, { fifths, mode }), kind });

  it('spells in sharp keys with sharps: F# major has C#, D#m, E#dim', () => {
    expect(sp(1, 'major', null, 6)).toBe('C#');
    expect(sp(3, 'minor', null, 6)).toBe('D#m');
    expect(sp(5, 'diminished', null, 6)).toBe('E#dim');
    expect(sp(10, 'minor-seventh', null, 6)).toBe('A#m7');
    expect(sp(1, 'dominant', 5, 6)).toBe('C#7/E#');
    expect(sp(8, 'major', 0, 4, 'minor')).toBe('G#/B#');
  });

  it('spells in flat keys with flats: Db major has Gb, Bbm, Ab7/C', () => {
    expect(sp(6, 'major', null, -5)).toBe('Gb');
    expect(sp(10, 'minor', null, -5)).toBe('Bbm');
    expect(sp(8, 'dominant', 0, -5)).toBe('Ab7/C');
    expect(sp(11, 'major', null, -6)).toBe('Cb');
    expect(sp(3, 'minor', 6, -6, 'minor')).toBe('Ebm/Gb');
  });

  it('spells chromatic chords by their own tones: C major has Ab and Bb, but G#dim and F#m7b5', () => {
    expect(sp(8, 'major', null, 0)).toBe('Ab');
    expect(sp(10, 'major', null, 0)).toBe('Bb');
    expect(sp(8, 'diminished', null, 0)).toBe('G#dim');
    expect(sp(6, 'half-diminished', null, 0)).toBe('F#m7b5');
    expect(sp(4, 'dominant', 8, 0)).toBe('E7/G#');
    expect(sp(2, 'dominant', 6, 1)).toBe('D7/F#');
    expect(sp(1, 'major', null, 0)).toBe('Db');
    expect(sp(1, 'minor', null, 0)).toBe('C#m');
  });

  it('never writes a double accidental on the root or bass', () => {
    for (const fifths of [-7, -6, 0, 6, 7]) {
      for (let root = 0; root < 12; root++) {
        for (const kind of CHORD_KINDS) {
          const s = spellChord(root, kind, chordPcs(root, kind)[1], { fifths, mode: 'major' });
          expect(Math.abs(s.root.alter)).toBeLessThanOrEqual(1);
          expect(Math.abs(s.bass!.alter)).toBeLessThanOrEqual(1);
          expect(symbolPcs({ root: s.root, kind })[0]).toBe(root);
        }
      }
    }
  });

  it('keeps the key letter for a root in the key and writes the slash bass with one accidental at most', () => {
    expect(sp(10, 'major', 2, 6)).toBe('A#/D');
    expect(sp(10, 'dominant', 2, 6)).toBe('A#7/D');
    expect(sp(3, 'major-seventh', 2, 6)).toBe('D#maj7/D');
    expect(sp(10, 'major', null, 6)).toBe('A#');
    expect(sp(5, 'major', null, 6)).toBe('E#');
    expect(sp(2, 'major', null, 6)).toBe('D');
    expect(sp(7, 'major', null, 6)).toBe('G');
  });

  it('names the key triad on a root, natural minor first in a minor key', () => {
    const C = { fifths: 0, mode: 'major' } as const;
    const Am = { fifths: 0, mode: 'minor' } as const;
    expect([0, 2, 4, 5, 7, 9, 11, 1].map((r) => diatonicTriad(r, C))).toEqual(['major', 'minor', 'minor', 'major', 'major', 'minor', null, null]);
    expect([9, 0, 2, 4, 5, 7, 11].map((r) => diatonicTriad(r, Am))).toEqual(['minor', 'major', 'minor', 'minor', 'major', 'major', null]);
    expect(diatonicTriad(6, { fifths: 6, mode: 'major' })).toBe('major');
    expect(diatonicTriad(11, { fifths: 6, mode: 'major' })).toBe('major');
  });

  it('leaves out the bass when it is the root', () => {
    expect(spellChord(0, 'major', 0, { fifths: 0, mode: 'major' }).bass).toBeUndefined();
    expect(spellChord(0, 'major', null, { fifths: 0, mode: 'major' }).bass).toBeUndefined();
  });
});
