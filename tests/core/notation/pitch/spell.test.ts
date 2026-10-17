import { describe, expect, it } from 'vitest';
import { assignPitch } from '../../../../src/core/notation/pitch/index.ts';
import { ps13s1, spellNotes } from '../../../../src/core/notation/pitch/spell.ts';
import type { SpellNote } from '../../../../src/core/notation/pitch/spell.ts';
import { STEPS, toSpelling, tonicOf } from '../../../../src/core/notation/pitch/theory.ts';
import type { Mode, Pc } from '../../../../src/core/notation/pitch/theory.ts';
import { chords, names, rhythm } from './build.ts';
import type { N } from './build.ts';

const pcName = (p: Pc) => STEPS[p.step] + ['bb', 'b', '', '#', '##'][p.alter + 2];

function spellLine(pitches: number[], fifths: number, mode: Mode = 'major'): string[] {
  const notes: SpellNote[] = pitches.map((pitch, i) => ({ pitch, start: i * 480, end: (i + 1) * 480, staff: 1, voice: 1 }));
  const key = { fifths, mode, tonic: tonicOf(fifths, mode) };
  return spellNotes(notes, { keyOf: () => key, beatTicks: 960, origin: 0 }).map(pcName);
}

function piece(lh: number[][], rh: number[][]): N[] {
  return [...chords(lh, 4, 'L'), ...rh.flatMap((bar, b) => bar.map((p, i) => [p, b * 4 + i, 1, 'R'] as N))];
}

const inBar = (b: number) => (q: { start: number }) => q.start >= b * 3840 && q.start < (b + 1) * 3840;

describe('ps13s1', () => {
  it('spells a C major scale with naturals', () => {
    expect(ps13s1([60, 62, 64, 65, 67, 69, 71, 72]).map(pcName)).toEqual(['C', 'D', 'E', 'F', 'G', 'A', 'B', 'C']);
  });

  it('spells an F# major scale with sharps, including E#', () => {
    expect(ps13s1([66, 68, 70, 71, 73, 75, 77, 78]).map(pcName)).toEqual(['F#', 'G#', 'A#', 'B', 'C#', 'D#', 'E#', 'F#']);
  });

  it('gives the octave of B# and Cb from the written letter', () => {
    expect(toSpelling(60, { step: 6, alter: 1 })).toEqual({ step: 'B', alter: 1, octave: 3 });
    expect(toSpelling(71, { step: 0, alter: -1 })).toEqual({ step: 'C', alter: -1, octave: 5 });
  });
});

describe('spellNotes', () => {
  it('uses the key signature for diatonic notes', () => {
    expect(spellLine([66, 68, 70, 71, 73, 75, 77], 6)).toEqual(['F#', 'G#', 'A#', 'B', 'C#', 'D#', 'E#']);
    expect(spellLine([66, 68, 70, 71, 73, 75, 77], -6)).toEqual(['Gb', 'Ab', 'Bb', 'Cb', 'Db', 'Eb', 'F']);
  });

  it('spells chromatic passing tones by their direction', () => {
    expect(spellLine([60, 61, 62], 0)).toEqual(['C', 'C#', 'D']);
    expect(spellLine([62, 61, 60], 0)).toEqual(['D', 'Db', 'C']);
    expect(spellLine([67, 66, 67], 0)).toEqual(['G', 'F#', 'G']);
  });

  it('raises the leading tone in minor', () => {
    expect(spellLine([69, 71, 72, 74, 76, 77, 80, 81], 0, 'minor')).toEqual(['A', 'B', 'C', 'D', 'E', 'F', 'G#', 'A']);
    expect(spellLine([75, 74, 75], -6, 'minor')).toEqual(['Eb', 'D', 'Eb']);
  });

  it('avoids double accidentals in keys with few accidentals', () => {
    const out = spellLine([60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71, 72], 0);
    expect(out.some((s) => s.endsWith('##') || s.endsWith('bb'))).toBe(false);
  });
});

describe('assignPitch spelling', () => {
  it('spells an F# major progression with borrowed and secondary chords', () => {
    const ns = piece(
      [[42, 49, 54, 58], [39, 46, 51, 54], [35, 42, 47, 51], [37, 44, 49, 53], [42, 49, 54, 58], [38, 45, 50, 54], [40, 47, 52, 56], [44, 51, 54, 60], [37, 44, 47, 53], [42, 49, 54, 58]],
      [[70, 73, 78, 73], [78, 75, 70, 73], [75, 78, 75, 71], [77, 80, 73, 77], [78, 82, 78, 73], [78, 81, 74, 69], [68, 71, 76, 71], [72, 75, 78, 72], [77, 80, 83, 73], [78, 78, 78, 78]],
    );
    const m = assignPitch(rhythm(ns), { title: 't' });
    expect(m.keys).toEqual([{ tick: 0, fifths: 6, mode: 'major' }]);
    expect(names(m, (q) => q.staff === 2 && inBar(3)(q))).toEqual(['C#2', 'G#2', 'C#3', 'E#3']);
    expect(names(m, (q) => q.staff === 2 && inBar(5)(q))).toEqual(['D2', 'A2', 'D3', 'F#3']);
    expect(names(m, (q) => q.staff === 1 && inBar(5)(q))).toEqual(['F#5', 'A5', 'D5', 'A4']);
    expect(names(m, (q) => q.staff === 2 && inBar(6)(q))).toEqual(['E2', 'B2', 'E3', 'G#3']);
    expect(names(m, (q) => q.staff === 2 && inBar(7)(q))).toEqual(['G#2', 'D#3', 'F#3', 'B#3']);
  });

  it('spells the leading tone of D minor and Eb minor', () => {
    const minor = (t: number) =>
      piece(
        [[38, 45, 50, 53], [43, 50, 55, 58], [45, 52, 55, 61], [38, 45, 50, 53], [38, 45, 50, 53], [43, 50, 55, 58], [45, 52, 55, 61], [38, 45, 50, 53]].map((c) => c.map((p) => p + t)),
        [[74, 77, 81, 77], [79, 77, 74, 70], [73, 76, 69, 73], [74, 74, 74, 74], [74, 77, 81, 77], [79, 77, 74, 70], [73, 76, 69, 73], [74, 74, 74, 74]].map((c) => c.map((p) => p + t)),
      );
    const dm = assignPitch(rhythm(minor(0)), { title: 't' });
    expect(dm.keys[0]).toMatchObject({ fifths: -1, mode: 'minor' });
    expect(names(dm, (q) => inBar(2)(q) && q.pitch % 12 === 1)).toEqual(['C#5', 'C#4', 'C#5']);
    const ebm = assignPitch(rhythm(minor(1)), { title: 't' });
    expect(ebm.keys[0]).toMatchObject({ fifths: -6, mode: 'minor' });
    expect(names(ebm, (q) => inBar(2)(q) && q.pitch % 12 === 2)).toEqual(['D5', 'D4', 'D5']);
  });

  it('spells secondary dominants and borrowed chords in C major', () => {
    const ns = piece(
      [[48, 52, 55], [50, 54, 57], [43, 47, 50], [48, 52, 55], [46, 50, 53], [44, 48, 51], [43, 47, 50], [48, 52, 55]],
      [[72, 76, 79, 76], [74, 78, 81, 78], [79, 74, 71, 74], [72, 72, 72, 72], [70, 74, 77, 74], [68, 72, 75, 72], [71, 74, 79, 74], [72, 72, 72, 72]],
    );
    const m = assignPitch(rhythm(ns), { title: 't' });
    expect(m.keys[0]).toMatchObject({ fifths: 0, mode: 'major' });
    expect(names(m, (q) => q.staff === 1 && inBar(1)(q))).toEqual(['D5', 'F#5', 'A5', 'F#5']);
    expect(names(m, (q) => q.staff === 2 && inBar(4)(q))).toEqual(['Bb2', 'D3', 'F3']);
    expect(names(m, (q) => q.staff === 2 && inBar(5)(q))).toEqual(['Ab2', 'C3', 'Eb3']);
  });

  it('writes a chromatic pitch class one way in the key when one of the ways is a double sharp', () => {
    const minor = [51, 53, 54, 56, 58, 59, 62, 63, 58, 62, 63, 56];
    const later = [66, 62, 61, 66, 62, 61, 54, 58, 61, 54, 58, 61, 54, 58, 61, 54, 58, 61, 54, 58, 61, 54, 58, 61, 66, 62, 61];
    const line = [...minor, ...minor, ...minor, ...minor, ...minor, ...later, ...later];
    const out = spellLine(line, 6);
    expect(new Set(out.filter((_, i) => line[i] % 12 === 2))).toEqual(new Set(['D']));
    expect(out.filter((_, i) => line[i] % 12 === 5)).toEqual(new Array(5).fill('E#'));
  });

  it('gives octave doublings one spelling', () => {
    const m = assignPitch(rhythm([[60, 0, 1, 'L'], [72, 0, 1, 'R'], [61, 1, 1, 'L'], [73, 1, 1, 'R'], [62, 2, 2, 'L'], [74, 2, 2, 'R']]), { title: 't' });
    const sharp = m.notes.filter((q) => q.pitch % 12 === 1).map((q) => `${q.spelling.step}${q.spelling.alter}`);
    expect(new Set(sharp).size).toBe(1);
  });
});
