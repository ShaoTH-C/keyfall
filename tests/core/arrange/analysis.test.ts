import { describe, expect, it } from 'vitest';
import { SHORT, analyze, findFigures, findMelody, findOrnaments, fitChord, keepersByPc } from '../../../src/core/arrange/analysis.ts';
import { eventsOf } from '../../../src/core/arrange/events.ts';
import { makeGrid } from '../../../src/core/arrange/grid.ts';
import { ctxOf, notesOf, Q } from './fixtures.ts';

const pcWeights = (pcs: number[]) => {
  const w = new Array<number>(12).fill(0);
  for (const pc of pcs) w[pc] += 1;
  return w;
};

describe('fitChord', () => {
  it('names root and tones of triads and sevenths', () => {
    expect(fitChord(pcWeights([0, 4, 7]), 0)).toMatchObject({ root: 0, tones: [0, 4, 7], fit: 1 });
    expect(fitChord(pcWeights([9, 0, 4]), 9)).toMatchObject({ root: 9, tones: [9, 0, 4] });
    expect(fitChord(pcWeights([7, 11, 2, 5]), 7)!.tones).toEqual([7, 11, 2, 5]);
    expect(fitChord(pcWeights([0]), 0)).toBeNull();
  });
});

describe('ornaments and melody', () => {
  it('finds a grace note before its main note and a trill, not plain sixteenths', () => {
    const ns = notesOf([
      [74, 1 - SHORT / Q, SHORT / Q, 1],
      [72, 1, 1, 1],
      [76, 2, 0.125, 1],
      [77, 2.125, 0.125, 1],
      [76, 2.25, 0.125, 1],
      [77, 2.375, 0.125, 1],
      [76, 2.5, 1, 1],
      [60, 4, 0.25, 1],
      [62, 4.25, 0.25, 1],
      [64, 4.5, 0.25, 1],
    ]);
    const { ornament, trills } = findOrnaments(ns, makeGrid(ctxOf()));
    expect([...ornament].sort((a, b) => a - b)).toEqual([0, 3, 4, 5, 6]);
    expect(trills.get(2)).toBe(Math.round(3.5 * Q));
  });

  it('skyline: the top of each onset is melody unless a higher melody note is still held', () => {
    const ns = notesOf([
      [76, 0, 2, 1],
      [64, 0, 2, 1],
      [67, 1, 1, 1],
      [74, 2, 1, 1],
      [48, 0, 4, 2],
    ]);
    expect(findMelody(ns, new Set())).toEqual([0, 3]);
  });
});

describe('analyze', () => {
  const grid = makeGrid(ctxOf([4, 4], 100));
  const ns = notesOf([
    [72, 0, 2, 1],
    [76, 2, 2, 1],
    [48, 0, 0.5, 2],
    [55, 0.5, 0.5, 2],
    [52, 1, 0.5, 2],
    [55, 1.5, 0.5, 2],
    [48, 2, 0.5, 2],
    [55, 2.5, 0.5, 2],
    [52, 3, 0.5, 2],
    [55, 3.5, 0.5, 2],
    [74, 4, 4, 1],
    [48, 4, 0.5, 2],
    [50, 4.5, 0.5, 2],
    [52, 5, 0.5, 2],
    [53, 5.5, 0.5, 2],
  ]);
  const roles = analyze(ns, grid);

  it('detects LH figures per half bar and leaves scales alone', () => {
    expect(roles.figures.map((f) => [f.start, f.bass, f.tone])).toEqual([
      [0, 2, 4],
      [2 * Q, 6, 8],
    ]);
    expect(roles.figures[0].rate).toBeCloseTo(4 / 1.2, 5);
    expect(roles.figures[0].spanEnd).toBe(2 * Q);
    expect(findFigures(eventsOf(ns, 2), grid, roles.role).length).toBe(2);
  });

  it('marks melody and bass and ranks them above inner notes', () => {
    expect([...roles.melody]).toEqual([0, 1, 10]);
    expect(roles.bass.has(2)).toBe(true);
    expect(roles.importance.get(0)!).toBeGreaterThan(50);
    expect(roles.importance.get(2)!).toBeGreaterThan(roles.importance.get(3)!);
    const doubt = analyze(ns.map((n) => (n.id === 3 ? { ...n, confidence: 0.2 } : n)), grid);
    expect(roles.importance.get(3)! - doubt.importance.get(3)!).toBeCloseTo(0.5, 9);
  });

  it('second voice: RH notes outside melody onsets or held under two melody onsets', () => {
    const r = analyze(
      notesOf([
        [76, 0, 1, 1],
        [64, 0, 4, 1],
        [74, 1, 1, 1],
        [72, 2, 1, 1],
        [60, 2.5, 0.5, 1],
      ]),
      grid,
    );
    expect([...r.secondVoice]).toEqual([4]);
    expect([...r.heldUnder]).toEqual([[1, Q]]);
  });

  it('passing tones: off the beat, stepwise on; never two in a row, never the last of a run', () => {
    const run = notesOf([60, 62, 64, 65].map((p, i) => [p, i * 0.25, 0.25, 1] as [number, number, number, 1]).concat([[67, 1, 1, 1]]));
    const r = analyze(run, grid);
    expect([...r.passing]).toEqual([1]);
  });

  it('keepersByPc keeps the anchor of a doubled pitch class, else the most important copy', () => {
    const e = eventsOf(notesOf([[60, 0, 1, 1], [64, 0, 1, 1], [72, 0, 1, 1], [76, 0, 1, 1]]), 1)[0];
    expect([...keepersByPc(e, () => 0)].sort((a, b) => a - b)).toEqual([2, 3]);
    const l = eventsOf(notesOf([[36, 0, 1, 2], [48, 0, 1, 2], [55, 0, 1, 2]]), 2)[0];
    expect([...keepersByPc(l, () => 0)].sort((a, b) => a - b)).toEqual([0, 2]);
  });
});
