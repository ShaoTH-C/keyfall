import { describe, expect, it } from 'vitest';
import { mergeMarks, noMarks, playOrder, type Marks } from '../../../src/core/import/repeats.ts';

function score(n: number, marks: Record<number, Partial<Marks>>): Marks[] {
  return Array.from({ length: n }, (_, i) => ({ ...noMarks(), ...marks[i] }));
}

function order(n: number, marks: Record<number, Partial<Marks>>) {
  const warnings: string[] = [];
  return { order: playOrder(score(n, marks), warnings), warnings };
}

describe('play order', () => {
  it('is the written order without signs', () => {
    expect(order(3, {})).toEqual({ order: [0, 1, 2], warnings: [] });
  });

  it('repeats to the last forward sign, else from the end of the last finished repeat, else from the start', () => {
    expect(order(3, { 1: { backward: 2 } }).order).toEqual([0, 1, 0, 1, 2]);
    expect(order(4, { 1: { forward: true }, 2: { backward: 2 } }).order).toEqual([0, 1, 2, 1, 2, 3]);
    expect(order(4, { 0: { backward: 2 }, 2: { backward: 2 } })).toEqual({ order: [0, 0, 1, 2, 1, 2, 3], warnings: ['repeats expanded: 2'] });
  });

  it('plays voltas 1, 2 and 3 in turn when each ends with a repeat sign', () => {
    const marks = { 1: { ending: [1], endingStop: true, backward: 2 }, 2: { ending: [2], endingStop: true, backward: 2 }, 3: { ending: [3], endingStop: true } };
    expect(order(5, marks).order).toEqual([0, 1, 0, 2, 0, 3, 4]);
  });

  it('reads a volta without a repeat sign as written, and a volta for every pass on each pass', () => {
    expect(order(4, { 1: { ending: [1], endingStop: true }, 2: { ending: [2], endingStop: true } }).order).toEqual([0, 1, 2, 3]);
    expect(order(3, { 1: { ending: [], endingStop: true, backward: 2 } }).order).toEqual([0, 1, 0, 1, 2]);
  });

  it('after D.C. plays only the last volta of a group and takes no repeat', () => {
    const marks = { 1: { ending: [1], endingStop: true, backward: 2 }, 2: { ending: [2], endingStop: true }, 3: { dacapo: true } };
    expect(order(4, marks)).toEqual({ order: [0, 1, 0, 2, 3, 0, 2, 3], warnings: ['repeats expanded: 1', 'D.C./D.S. jumps followed: 1'] });
  });

  it('goes to the named segno and coda, else the first one, and stops at Fine only after the jump', () => {
    const named = order(6, { 0: { segno: 'a', fine: true }, 1: { segno: 'b', toCoda: 'x' }, 3: { dalsegno: 'b' }, 4: { coda: 'y' }, 5: { coda: 'x' } }).order;
    expect(named).toEqual([0, 1, 2, 3, 1, 5]);
    expect(order(4, { 1: { segno: 's' }, 2: { dalsegno: 'other' } }).order).toEqual([0, 1, 2, 1, 2, 3]);
    expect(order(3, { 0: { fine: true }, 2: { dacapo: true } }).order).toEqual([0, 1, 2, 0]);
  });

  it('reads on where a To Coda has no coda after it', () => {
    expect(order(4, { 0: { segno: '' }, 1: { toCoda: 'c' }, 2: { dalsegno: '' } })).toEqual({
      order: [0, 1, 2, 0, 1, 2, 3],
      warnings: ['D.C./D.S. jumps followed: 1', '1 D.S./To Coda jumps without a segno or coda not followed'],
    });
  });

  it('falls back to the written order when the expansion runs away', () => {
    expect(order(2, { 1: { backward: 1000 } })).toEqual({ order: [0, 1], warnings: ['the repeat structure could not be expanded: the music is read once, as written'] });
  });
});

describe('marks of several parts', () => {
  it('count a sign from any part', () => {
    const a = { ...noMarks(), forward: true, backward: 2, ending: [1] };
    const b = { ...noMarks(), backward: 3, endingStop: true, dacapo: true, segno: 's', coda: 'c', toCoda: 'c', dalsegno: 's', fine: true };
    expect(mergeMarks([a, b])).toEqual({ forward: true, backward: 3, ending: [1], endingStop: true, dacapo: true, dalsegno: 's', segno: 's', coda: 'c', toCoda: 'c', fine: true });
    expect(mergeMarks([])).toEqual(noMarks());
  });
});
