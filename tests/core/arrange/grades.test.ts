import { describe, expect, it } from 'vitest';
import type { DifficultyComponent } from '../../../src/core/contracts.ts';
import { gradeBand, gradeName, gradeOf, gradeText, levelAt, predictor } from '../../../src/core/arrange/grades.ts';

const comps = (v: number): Record<DifficultyComponent, number> => ({ speed: v, chord: v, span: v, leap: v, reading: v, indep: v, rhythm: v });

describe('exam grade estimate', () => {
  it('rises with the components and with the length of the piece', () => {
    const easy = predictor(comps(0.1), 200, 60);
    const mid = predictor(comps(0.5), 600, 120);
    const hard = predictor(comps(0.9), 3000, 400);
    expect(easy).toBeLessThan(mid);
    expect(mid).toBeLessThan(hard);
    expect(levelAt(easy)).toBeLessThan(levelAt(mid));
    expect(levelAt(mid)).toBeLessThan(levelAt(hard));
  });

  it('maps the predictor onto 0..10, flat beyond the knots', () => {
    expect(levelAt(-100)).toBeCloseTo(0.5, 6);
    expect(levelAt(100)).toBe(10);
    expect(levelAt(4.988)).toBeCloseTo(5, 6);
    for (let x = -3; x < 14; x += 0.05) expect(levelAt(x + 0.05)).toBeGreaterThanOrEqual(levelAt(x));
  });

  it('gives a level with its usual range, and nothing for a handful of notes', () => {
    const g = gradeOf(comps(0.5), 600, 120);
    expect(g).not.toBeNull();
    expect(g?.rounded).toBeGreaterThanOrEqual(0);
    expect(g?.rounded).toBeLessThanOrEqual(10);
    expect(g?.low).toBeLessThanOrEqual(g?.rounded ?? 0);
    expect(g?.high).toBeGreaterThanOrEqual(g?.rounded ?? 0);
    expect(gradeOf(comps(0.5), 4, 10)).toBeNull();
    expect(gradeOf(undefined, 600, 120)).toBeNull();
  });

  it('names the levels the way a Chinese learner says them', () => {
    expect(gradeName(0)).toBe('预备级');
    expect(gradeName(5)).toBe('5 级');
    expect(gradeName(9)).toBe('演奏级');
    expect(gradeName(10)).toBe('演奏级');
    expect(gradeText({ level: 5.3, rounded: 5, low: 3, high: 7 })).toBe('约 5 级（音协、央院、英皇大致相同，多半在 4 到 6 级之间）');
    expect(gradeText({ level: 1, rounded: 1, low: 0, high: 2 })).toBe('约 1 级（音协、央院、英皇大致相同，多半在预备级到 2 级之间）');
    expect(gradeText({ level: 8, rounded: 8, low: 7, high: 9 })).toBe('约 8 级（音协、央院、英皇大致相同，多半在 7 到演奏级之间）');
    expect(gradeText({ level: 9.6, rounded: 10, low: 9, high: 10 })).toBe('约演奏级（英皇 ARSM 以上，音协、央院 10 级）');
    expect(gradeText({ level: 0.4, rounded: 0, low: 0, high: 1 })).toBe('约预备级（英皇 Initial，音协、央院 1 级）');
  });

  it('puts the grades into the five bands of the panel', () => {
    expect([0, 1, 2, 3, 4, 6, 7, 8, 9, 10].map(gradeBand)).toEqual([1, 1, 2, 2, 3, 3, 4, 4, 5, 5]);
  });
});
