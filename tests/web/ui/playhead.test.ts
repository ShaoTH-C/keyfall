import { describe, expect, it } from 'vitest';
import { measureAnchors, sameIds, soundingIds, xAt } from '../../../src/web/ui/playhead.ts';

describe('playhead inside a measure', () => {
  it('sits on the heads that sound, not at a fixed share of the width', () => {
    const a = measureAnchors(4, 8, 100, 400, [
      { t: 4, x: 120 },
      { t: 6, x: 220 },
      { t: 7, x: 320 },
    ]);
    expect(a).toEqual([
      { t: 4, x: 120 },
      { t: 6, x: 220 },
      { t: 7, x: 320 },
      { t: 8, x: 400 },
    ]);
    expect(xAt(a, 4)).toBe(120);
    expect(xAt(a, 5)).toBe(170);
    expect(xAt(a, 6.5)).toBe(270);
    expect(xAt(a, 7.5)).toBe(360);
  });

  it('starts at the leftmost symbol when the bar opens with a rest, and skips the clef area of a system', () => {
    const a = measureAnchors(0, 4, 160, 500, [{ t: 1, x: 200 }]);
    expect(a[0]).toEqual({ t: 0, x: 160 });
    expect(xAt(a, 0.5)).toBe(180);
    expect(xAt(a, 4)).toBe(500);
  });

  it('takes the leftmost head of a chord and never goes back for a head drawn to the left', () => {
    const a = measureAnchors(0, 2, 10, 300, [
      { t: 0, x: 60 },
      { t: 0, x: 52 },
      { t: 1, x: 40 },
    ]);
    expect(a.map((p) => p.x)).toEqual([52, 52, 300]);
  });

  it('ignores heads outside the bar and heads without a position', () => {
    const a = measureAnchors(8, 12, 0, 100, [
      { t: 7.9, x: 5 },
      { t: 12, x: 99 },
      { t: 9, x: NaN },
      { t: 10, x: 50 },
    ]);
    expect(a).toEqual([
      { t: 8, x: 0 },
      { t: 10, x: 50 },
      { t: 12, x: 100 },
    ]);
  });

  it('clamps outside the anchors and handles an empty list', () => {
    const a = measureAnchors(0, 1, 10, 20, []);
    expect(xAt(a, -1)).toBe(10);
    expect(xAt(a, 5)).toBe(20);
    expect(xAt([], 0)).toBeNaN();
  });
});

describe('sounding notes', () => {
  const notes = [
    { id: 1, start: 0, end: 4 },
    { id: 2, start: 1, end: 2 },
    { id: 3, start: 2, end: 3 },
    { id: 4, start: 3, end: 3.5 },
  ];
  it('lists the notes whose span holds t, a long note included', () => {
    expect(soundingIds(notes, 4, 1.5)).toEqual([1, 2]);
    expect(soundingIds(notes, 4, 2)).toEqual([1, 3]);
    expect(soundingIds(notes, 4, 3.7)).toEqual([1]);
    expect(soundingIds(notes, 4, 4)).toEqual([]);
  });
  it('compares id lists', () => {
    expect(sameIds([1, 2], [1, 2])).toBe(true);
    expect(sameIds([1, 2], [1, 3])).toBe(false);
    expect(sameIds([1], [])).toBe(false);
  });
});
