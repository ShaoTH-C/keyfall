import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { defaultCorpusDir, loadCorpus, loadPiece, loadVideoTruth, parseFraction, parseNoteName, parsePiece } from '../../tools/eval/truth.ts';

describe('truth parsing', () => {
  it('reads compose.py fractions', () => {
    expect(parseFraction('15/4')).toBe(3.75);
    expect(parseFraction('-1/2')).toBe(-0.5);
    expect(parseFraction('0')).toBe(0);
    expect(parseFraction('1.5')).toBe(1.5);
    expect(parseFraction(2)).toBe(2);
    expect(() => parseFraction('x')).toThrow();
  });

  it('reads spelled names', () => {
    expect(parseNoteName('F#4')).toEqual({ step: 'F', alter: 1, octave: 4 });
    expect(parseNoteName('Bb3')).toEqual({ step: 'B', alter: -1, octave: 3 });
    expect(parseNoteName('C##5')).toEqual({ step: 'C', alter: 2, octave: 5 });
    expect(parseNoteName('Ebb2')).toEqual({ step: 'E', alter: -2, octave: 2 });
    expect(parseNoteName('H2')).toBeNull();
  });

  it('reads the score block', () => {
    const p = parsePiece({ score: { tempo: 108, time: '6/8', key: 'A minor', fifths: 0, pickup_quarters: '1/2', measures: 16, humanize_ms: 15 }, notes: [] });
    expect(p.score).toMatchObject({ tempo: 108, time: [6, 8], mode: 'minor', fifths: 0, pickup: 0.5, measures: 16, humanizeMs: 15 });
  });
});

const corpus = loadCorpus();

describe.skipIf(!corpus)('corpus truth files', () => {
  it('video truth and piece truth list the same notes in the same order', () => {
    for (const c of corpus ?? []) {
      const v = loadVideoTruth(c.truth);
      const p = loadPiece(c.score);
      expect(v.notes.length).toBe(p.notes.length);
      v.notes.forEach((n, i) => {
        expect(n.pitch).toBe(p.notes[i].pitch);
        expect(n.beat).toBe(p.notes[i].beat);
        expect(n.onset - v.leadIn).toBeCloseTo(p.notes[i].onset, 5);
      });
      expect(fs.existsSync(c.video)).toBe(true);
    }
  });

  it('is found at the default place', () => {
    expect(fs.existsSync(defaultCorpusDir())).toBe(true);
  });
});
