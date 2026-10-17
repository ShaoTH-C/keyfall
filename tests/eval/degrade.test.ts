import { describe, expect, it } from 'vitest';
import { degrade, rng, RUNGS, type SourceNote } from '../../tools/eval/degrade.ts';

const piece: SourceNote[] = [];
for (let i = 0; i < 400; i++) {
  piece.push({ pitch: 48 + (i % 7), onset: i * 0.25, offset: i * 0.25 + 0.2, hand: 'L' });
  piece.push({ pitch: 72, onset: i * 0.25, offset: i * 0.25 + 0.22, hand: 'R' });
}

describe('degrade', () => {
  it('is the identity on timing for the clean rung', () => {
    const d = degrade(piece, RUNGS.clean);
    expect(d.notes.length).toBe(piece.length);
    d.notes.forEach((n, k) => {
      const t = piece[d.src[k]];
      expect(n.pitch).toBe(t.pitch);
      expect(n.onset).toBeCloseTo(t.onset, 12);
      expect(n.hand).toBe(t.hand);
      expect(n.velocity).toBeNull();
    });
  });

  it('floors onsets onto one frame grid', () => {
    const d = degrade(piece, { fps: 30, seed: 3 });
    // notes at 0 are clamped, off the grid
    const phases = d.notes.filter((n) => n.onset > 0.1).map((n) => {
      const x = n.onset * 30;
      return x - Math.floor(x + 1e-6);
    });
    for (const p of phases) expect(Math.abs(p - phases[0])).toBeLessThan(1e-6);
    d.notes.forEach((n, k) => {
      const t = piece[d.src[k]];
      expect(n.onset).toBeLessThanOrEqual(t.onset + 1e-9);
      expect(t.onset - n.onset).toBeLessThan(1 / 30 + 1e-9);
      expect(n.offset).toBeGreaterThan(n.onset);
    });
  });

  it('is deterministic per seed', () => {
    const a = degrade(piece, { ...RUNGS['fps30-all'], seed: 9 });
    const b = degrade(piece, { ...RUNGS['fps30-all'], seed: 9 });
    const c = degrade(piece, { ...RUNGS['fps30-all'], seed: 10 });
    expect(a).toEqual(b);
    expect(a).not.toEqual(c);
  });

  it('drops about the requested fraction', () => {
    const d = degrade(piece, { dropout: 0.1, seed: 5 });
    expect(d.notes.length / piece.length).toBeGreaterThan(0.85);
    expect(d.notes.length / piece.length).toBeLessThan(0.95);
  });

  it('merges only same-pitch re-strikes', () => {
    const d = degrade(piece, { merge: 1, seed: 1 });
    const rh = d.notes.filter((n) => n.pitch === 72);
    expect(rh.length).toBe(1);
    expect(rh[0].offset).toBeCloseTo(399 * 0.25 + 0.22, 9);
    expect(d.notes.filter((n) => n.pitch !== 72).length).toBe(400);
  });

  it('swaps and removes hands', () => {
    const s = degrade(piece, { handSwap: 0.2, seed: 2 });
    const flipped = s.notes.filter((n, k) => n.hand !== piece[s.src[k]].hand).length / s.notes.length;
    expect(flipped).toBeGreaterThan(0.15);
    expect(flipped).toBeLessThan(0.25);
    expect(degrade(piece, { noHands: true }).notes.every((n) => n.hand === null)).toBe(true);
  });

  it('rng is uniform enough', () => {
    const r = rng(42);
    let s = 0;
    for (let i = 0; i < 10000; i++) s += r();
    expect(s / 10000).toBeGreaterThan(0.48);
    expect(s / 10000).toBeLessThan(0.52);
  });
});
