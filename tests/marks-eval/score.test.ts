import { describe, expect, it } from 'vitest';
import { addPrf, prf, scoreDynamics, scorePerNote, scoreSections, scoreSlurs, scoreWedges, type SlurNotes } from '../../tools/marks-eval/score.ts';

const slur = (staff: 1 | 2, ...ids: number[]): SlurNotes => ({ staff, notes: new Set(ids) });
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

describe('precision / recall', () => {
  it('leaves undefined ratios as NaN and sums as micro averages', () => {
    expect(prf(0, 0, 0)).toMatchObject({ precision: NaN, recall: NaN, f1: NaN });
    expect(prf(5, 0, 0)).toMatchObject({ precision: NaN, recall: 0, f1: 0 });
    expect(prf(0, 3, 0)).toMatchObject({ precision: 0, recall: NaN, f1: 0 });
    expect(prf(4, 4, 2)).toMatchObject({ precision: 0.5, recall: 0.5, f1: 0.5 });
    expect(addPrf(prf(4, 4, 2), prf(6, 2, 2))).toMatchObject({ truth: 10, predicted: 6, hits: 4, found: 4, recall: 0.4 });
  });
});

describe('slurs', () => {
  it('hits when a true slur on the same staff holds at least 70 % of the predicted notes', () => {
    const truth = [slur(1, ...range(1, 10))];
    expect(scoreSlurs([slur(1, ...range(1, 7), 11, 12, 13)], truth)).toMatchObject({ hits: 1, found: 1 });
    expect(scoreSlurs([slur(1, ...range(1, 6), 11, 12, 13, 14)], truth)).toMatchObject({ hits: 0, found: 0 });
    expect(scoreSlurs([slur(2, ...range(1, 10))], truth)).toMatchObject({ hits: 0, found: 0 });
  });

  it('scores recall from the true slur side', () => {
    const truth = [slur(1, ...range(1, 10)), slur(1, 20, 21, 22)];
    const r = scoreSlurs([slur(1, 1, 2), slur(1, 20, 21, 22, 23)], truth);
    expect(r).toMatchObject({ truth: 2, predicted: 2, hits: 2, found: 1, precision: 1, recall: 0.5 });
    expect(r.f1).toBeCloseTo(2 / 3, 9);
  });
});

describe('dynamics', () => {
  const truth = [
    { bar: 2, level: 'p' as const },
    { bar: 2, level: 'f' as const },
    { bar: 5, level: 'mf' as const },
  ];
  it('matches in the same bar within one step, one to one', () => {
    const pred = [
      { bar: 2, level: 'mp' as const },
      { bar: 2, level: 'mp' as const },
      { bar: 5, level: 'ff' as const },
      { bar: 6, level: 'mf' as const },
    ];
    expect(scoreDynamics(pred, truth, 1)).toMatchObject({ truth: 3, predicted: 4, hits: 1 });
    expect(scoreDynamics(pred, truth, 0)).toMatchObject({ hits: 0 });
    expect(scoreDynamics([{ bar: 5, level: 'mf' }], truth, 0)).toMatchObject({ hits: 1, recall: 1 / 3 });
  });

  it('prefers the exact level when two true marks share the bar', () => {
    const two = [
      { bar: 2, level: 'f' as const },
      { bar: 2, level: 'mf' as const },
    ];
    expect(scoreDynamics([{ bar: 2, level: 'mf' }, { bar: 2, level: 'ff' }], two, 1)).toMatchObject({ hits: 2 });
    expect(scoreDynamics([{ bar: 2, level: 'f' }, { bar: 2, level: 'mp' }], truth, 1)).toMatchObject({ hits: 2 });
  });
});

describe('hairpins', () => {
  const truth = [{ start: 0, end: 1000, kind: 'crescendo' as const }];
  it('hits on the same direction with an overlap of at least half the shorter span', () => {
    expect(scoreWedges([{ start: 500, end: 2000, kind: 'crescendo' }], truth, [], 960).hairpins).toMatchObject({ hits: 1 });
    expect(scoreWedges([{ start: 800, end: 2000, kind: 'crescendo' }], truth, [], 960).hairpins).toMatchObject({ hits: 0 });
    expect(scoreWedges([{ start: 0, end: 1000, kind: 'diminuendo' }], truth, [], 960).hairpins).toMatchObject({ hits: 0 });
    expect(scoreWedges([{ start: 200, end: 300, kind: 'crescendo' }], truth, [], 960).hairpins).toMatchObject({ hits: 1 });
  });

  it('matches one to one and explains a hairpin by a text cresc. within a bar', () => {
    const r = scoreWedges(
      [
        { start: 0, end: 900, kind: 'crescendo' },
        { start: 100, end: 1000, kind: 'crescendo' },
        { start: 5000, end: 6000, kind: 'diminuendo' },
        { start: 9000, end: 9500, kind: 'crescendo' },
      ],
      truth,
      [
        { tick: 4500, kind: 'diminuendo' },
        { tick: 20000, kind: 'crescendo' },
      ],
      960,
    );
    expect(r.hairpins).toMatchObject({ truth: 1, predicted: 3, hits: 1 });
    expect(r.onText).toBe(1);
    expect(r.texts).toEqual({ truth: 2, found: 1 });
  });
});

describe('per note marks and sections', () => {
  it('counts exact note and kind pairs once', () => {
    expect(scorePerNote(['1:staccato', '1:staccato', '2:accent', '3:tenuto'], ['1:staccato', '2:tenuto'])).toMatchObject({ truth: 2, predicted: 3, hits: 1 });
    expect(scorePerNote(['4', '5'], ['4', '5', '6'])).toMatchObject({ precision: 1, recall: 2 / 3 });
  });

  it('matches rehearsal bars within one bar, nearest first and one to one', () => {
    expect(scoreSections([8, 9, 17, 30], [8, 16, 24])).toMatchObject({ truth: 3, predicted: 4, hits: 2 });
    expect(scoreSections([9], [8])).toMatchObject({ hits: 1 });
    expect(scoreSections([10], [8])).toMatchObject({ hits: 0 });
    expect(scoreSections([], [8])).toMatchObject({ recall: 0 });
  });
});
