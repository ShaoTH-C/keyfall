import { describe, expect, it } from 'vitest';
import { BLACK_WIDTH, isBlack, keyAt, keyRange, noteName, PIANO_HIGH, PIANO_LOW, pianoLayout } from '../../../src/web/player/keyboard.ts';

describe('pianoLayout', () => {
  const kb = pianoLayout(21, 108, 520);

  it('has 52 white and 36 black keys on 88 keys, whites tiling the width', () => {
    expect(kb.whites).toHaveLength(52);
    expect(kb.blacks).toHaveLength(36);
    expect(kb.whiteWidth).toBe(10);
    kb.whites.forEach((k, i) => {
      expect(k.x).toBeCloseTo(i * 10, 9);
      expect(k.w).toBe(10);
    });
    expect(kb.whites[51].x + kb.whites[51].w).toBeCloseTo(520, 9);
  });

  it('places black keys off-centre like the videos (vision calibration defaults)', () => {
    const c4 = keyAt(kb, 60);
    const cs4 = keyAt(kb, 61);
    const fs4 = keyAt(kb, 66);
    const f4 = keyAt(kb, 65);
    expect(c4?.x).toBeCloseTo(230, 9);
    expect(cs4?.black).toBe(true);
    expect((cs4?.x ?? 0) + (cs4?.w ?? 0) / 2).toBeCloseTo(230 + (1 - 0.071) * 10, 9);
    expect(cs4?.w).toBeCloseTo(BLACK_WIDTH * 10, 9);
    expect((fs4?.x ?? 0) + (fs4?.w ?? 0) / 2).toBeCloseTo((f4?.x ?? 0) + (1 - 0.133) * 10, 9);
  });

  it('keeps each black key over the boundary of its two white neighbours, never overlapping another black key', () => {
    for (const b of kb.blacks) {
      const left = keyAt(kb, b.midi - 1);
      const right = keyAt(kb, b.midi + 1);
      expect(left?.black).toBe(false);
      expect(right?.black).toBe(false);
      expect(b.x).toBeGreaterThan(left?.x ?? Infinity);
      expect(b.x + b.w).toBeLessThan((right?.x ?? -Infinity) + (right?.w ?? 0));
    }
    for (let i = 1; i < kb.blacks.length; i++) expect(kb.blacks[i].x).toBeGreaterThan(kb.blacks[i - 1].x + kb.blacks[i - 1].w);
  });

  it('indexes every key in range by midi', () => {
    for (let m = 21; m <= 108; m++) expect(keyAt(kb, m)?.midi).toBe(m);
    expect(keyAt(kb, 20)).toBeUndefined();
    expect(keyAt(kb, 109)).toBeUndefined();
  });

  it('lays out a partial range from a C', () => {
    const k = pianoLayout(48, 84, 700);
    expect(k.whites).toHaveLength(22);
    expect(k.blacks).toHaveLength(15);
    expect(k.whites[0].midi).toBe(48);
    expect(k.whites[21].midi).toBe(84);
  });
});

describe('keyRange', () => {
  it('shows all 88 keys without notes', () => {
    expect(keyRange(null)).toEqual([PIANO_LOW, PIANO_HIGH]);
  });

  it.each([
    [[60, 72], 48],
    [[55, 79], 48],
    [[21, 108], 87],
    [[100, 108], 48],
    [[21, 23], 48],
    [[60, 60], 48],
    [[30, 100], 84],
    [[5, 120], 87],
  ] as [[number, number], number][])('pads %j to Cs, at least four octaves, inside A0..C8', (range, minSpan) => {
    const [lo, hi] = keyRange(range);
    expect(lo).toBeGreaterThanOrEqual(PIANO_LOW);
    expect(hi).toBeLessThanOrEqual(PIANO_HIGH);
    expect(lo).toBeLessThanOrEqual(Math.max(PIANO_LOW, range[0]));
    expect(hi).toBeGreaterThanOrEqual(Math.min(PIANO_HIGH, range[1]));
    expect(hi - lo).toBeGreaterThanOrEqual(minSpan);
    expect(isBlack(lo)).toBe(false);
    expect(isBlack(hi)).toBe(false);
    expect(lo === PIANO_LOW || lo % 12 === 0).toBe(true);
    expect(hi % 12).toBe(0);
  });

  it('does not pad a wide piece further', () => {
    expect(keyRange([36, 84])).toEqual([36, 84]);
    expect(keyRange([37, 83])).toEqual([36, 84]);
  });
});

describe('names', () => {
  it('names keys with middle C as C4', () => {
    expect(noteName(60)).toBe('C4');
    expect(noteName(21)).toBe('A0');
    expect(noteName(61)).toBe('C♯4');
    expect(isBlack(61)).toBe(true);
    expect(isBlack(64)).toBe(false);
  });
});
