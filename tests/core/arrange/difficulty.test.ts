import { describe, expect, it } from 'vitest';
import { TPQ } from '../../../src/core/contracts.ts';
import type { ArrangeNote } from '../../../src/core/contracts.ts';
import { COMPONENTS, CUTS, DIFFICULTY_LABELS, LOOKBACK, WEIGHTS, analyzeDifficulty, intervalName, levelOf, reasonsOf, reportOf } from '../../../src/core/arrange/difficulty.ts';
import { assessDifficulty } from '../../../src/core/arrange/index.ts';
import { keyOf } from '../../../src/core/arrange/key.ts';
import { ctxOf, notesOf, randomPiece } from './fixtures.ts';

const easy = () => notesOf([60, 62, 64, 65, 67, 65, 64, 62].map((p, i) => [p, i, 1, 1] as [number, number, number, 1]));

function hard(): ArrangeNote[] {
  const spec: [number, number, number, 1 | 2][] = [];
  const fs = [66, 68, 70, 71, 73, 75, 77, 78];
  for (let i = 0; i < 64; i++) spec.push([fs[i % 8] + (i % 16 < 8 ? 12 : 0), i / 4, 0.25, 1]);
  for (let b = 0; b < 4; b++) for (const k of [0, 1, 2, 3]) for (const p of [30, 37, 42, 46]) spec.push([p + (k % 2 ? 12 : 0), 4 * b + k, 1, 2]);
  return notesOf(spec);
}

describe('assessDifficulty', () => {
  it('rates an empty input as the easiest band with no reasons', () => {
    const r = assessDifficulty([], ctxOf());
    expect([r.level, r.score, r.reasons.length, r.perBar.length]).toEqual([1, 0, 0, 1]);
  });

  it('separates an easy melody from fast runs over wide chords', () => {
    const a = assessDifficulty(easy(), ctxOf([4, 4], 90));
    const b = assessDifficulty(hard(), ctxOf([4, 4], 120));
    expect(a.level).toBe(1);
    expect(a.score).toBeLessThan(CUTS[0]);
    expect(b.score).toBeGreaterThan(CUTS[2]);
    expect(b.level).toBeGreaterThanOrEqual(4);
    expect(b.reasons.length).toBeGreaterThan(0);
    expect(b.reasons.length).toBeLessThanOrEqual(3);
    for (const s of b.reasons) expect(s).toMatch(/[一-鿿]/);
    expect(b.reasons.join()).toMatch(/右手每秒约 \d+ 个起音|升降号多（F♯ 大调）|左手/);
  });

  it('reports the contract features', () => {
    const f = assessDifficulty(hard(), ctxOf([4, 4], 120)).features;
    expect(f.maxChord).toEqual([1, 4]);
    expect(f.maxSpan).toEqual([0, 16]);
    expect(f.fastestValue).toBe(16);
    expect(f.tempoBpm).toBe(120);
    expect(f.bars).toBe(4);
    expect(f.notesPerSecond).toBeCloseTo((64 + 64) / 8, 5);
    expect(f.peakNotesPerSecond).toBeCloseTo(128 / 8, 5);
    expect(f.accidentalsPerBar).toBe(0);
    expect(f.polyphony).toBe(0);
    expect(analyzeDifficulty(hard(), ctxOf([4, 4], 120)).components.leap).toBeGreaterThan(0);
    const jump = notesOf([
      [30, 0, 0.5, 2],
      [55, 0.5, 0.5, 2],
      [30, 1, 0.5, 2],
      [55, 1.5, 0.5, 2],
    ]);
    expect(assessDifficulty(jump, ctxOf([4, 4], 120)).features.leapsPerBar).toEqual([0, 3]);
  });

  it('counts accidentals against the key, polyphony and syncopation', () => {
    const ns = notesOf([
      [60, 0, 4, 1],
      [64, 1, 0.5, 1],
      [66, 1.5, 0.5, 1],
      [67, 2, 0.5, 1],
      [61, 2.5, 1, 1],
      [48, 0, 1, 2],
    ]);
    const f = analyzeDifficulty(ns, ctxOf(), { key: keyOf(0, 'major') }).features;
    expect(f.accidentalsPerBar).toBe(2);
    expect(f.polyphony).toBe(1);
    expect(f.syncopation).toBeGreaterThan(0);
  });

  it('indexes bars from the pickup bar and uses its own length', () => {
    const ctx = ctxOf([4, 4], 100, TPQ);
    const r = assessDifficulty(notesOf([[67, -1, 1, 1], [72, 0, 4, 1], [74, 4, 4, 1]]), ctx);
    expect(r.perBar.length).toBe(3);
    expect(r.features.bars).toBe(3);
  });

  it('per-bar values are bar scores / 100 and components are means in 0..1', () => {
    const r = assessDifficulty(randomPiece(3).notes, randomPiece(3).ctx);
    expect(Math.max(...r.perBar)).toBeLessThanOrEqual(1);
    expect(Object.keys(r.components!).sort()).toEqual([...COMPONENTS].sort());
    const total = COMPONENTS.reduce((s, c) => s + 100 * WEIGHTS[c] * r.components![c], 0);
    expect(total).toBeCloseTo(r.score, 0);
  });

  it('never rises when notes are removed (random pieces)', () => {
    for (let seed = 1; seed <= 25; seed++) {
      const { notes, ctx } = randomPiece(seed);
      const key = keyOf(0, 'major');
      const last = notes.reduce((a, b) => (b.start > a.start ? b : a));
      let cur = notes;
      let prev = analyzeDifficulty(cur, ctx, { key }).score;
      for (let k = 0; k < 4; k++) {
        cur = cur.filter((n, i) => n === last || (i * 7919 + seed + k) % 5 !== 0);
        const s = analyzeDifficulty(cur, ctx, { key }).score;
        expect(s).toBeLessThanOrEqual(prev + 1e-9);
        prev = s;
      }
    }
  });

  it('counts a low-confidence note half in speed and chords and not in span', () => {
    const ns = notesOf([
      [48, 0, 1, 2],
      [64, 0, 1, 2],
    ]);
    const sure = analyzeDifficulty(ns, ctxOf());
    const doubt = analyzeDifficulty(
      ns.map((n) => (n.pitch === 64 ? { ...n, confidence: 0.2 } : n)),
      ctxOf(),
    );
    expect(sure.features.maxSpan[1]).toBe(16);
    expect(doubt.features.maxSpan[1]).toBe(0);
    expect(doubt.features.maxChord[1]).toBe(1.5);
  });

  it('flags missing tempo and, for pitch-split staves, chords wider than a tenth', () => {
    const ns = notesOf([
      [40, 0, 1, 2],
      [60, 0, 1, 2],
    ]);
    const codes = (ctx: ReturnType<typeof ctxOf>) => (analyzeDifficulty(ns, ctx).flags ?? []).map((f) => f.code);
    expect(codes({ ...ctxOf(), tempos: [] })).toContain('tempo-unknown');
    expect(codes({ ...ctxOf(), staffSource: 'model' })).toContain('hand-split-suspect');
    expect(codes({ ...ctxOf(), staffSource: 'hands' })).not.toContain('hand-split-suspect');
  });

  it('reading weight only scales the reading component', () => {
    const { notes, ctx } = randomPiece(7);
    const a = analyzeDifficulty(notes, ctx);
    const b = analyzeDifficulty(notes, ctx, { readingWeight: 0 });
    expect(b.contrib.reading).toBe(0);
    expect(b.contrib.speed).toBeGreaterThan(0);
    expect(b.score).toBeLessThan(a.score);
  });

  it('bands, labels, interval names and reasons', () => {
    expect([0, 14.9, 15, 29.9, 30, 45, 59.9, 60, 100].map(levelOf)).toEqual([1, 1, 2, 2, 3, 4, 4, 5, 5]);
    expect(DIFFICULTY_LABELS).toEqual(['入门', '初级', '中级', '高级', '专业']);
    expect([7, 12, 16, 17].map(intervalName)).toEqual(['五度', '八度', '十度', '十一度']);
    expect(intervalName(30)).toBe('2 个八度以上');
    expect(LOOKBACK).toBeGreaterThan(0);
    const a = analyzeDifficulty(hard(), ctxOf([4, 4], 120));
    expect(reasonsOf(a)).toEqual(reportOf(a).reasons);
    expect(reportOf(a).level).toBe(levelOf(reportOf(a).score));
  });
});
