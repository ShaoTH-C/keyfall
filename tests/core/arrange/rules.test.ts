import { describe, expect, it } from 'vitest';
import { DEFAULT_ARRANGE_RULES } from '../../../src/core/contracts.ts';
import type { ArrangeNote } from '../../../src/core/contracts.ts';
import { analyze } from '../../../src/core/arrange/analysis.ts';
import { makeGrid } from '../../../src/core/arrange/grid.ts';
import {
  HAND_SIZE_SHIFT,
  LEVEL_RULES,
  accompaniment,
  capAt,
  capViolations,
  chords,
  doublings,
  duplicates,
  ornaments,
  passing,
  retime,
  runLevel,
  secondVoice,
  span,
  speed,
} from '../../../src/core/arrange/rules.ts';
import { Work } from '../../../src/core/arrange/work.ts';
import { ctxOf, notesOf, Q } from './fixtures.ts';

function work(ns: ArrangeNote[], ctx = ctxOf()): Work {
  const grid = makeGrid(ctx);
  return new Work(ns, grid, analyze(ns, grid));
}
const omitted = (w: Work) => [...w.states.values()].filter((s) => s.omit).map((s) => s.src.id).sort((a, b) => a - b);
const reasons = (w: Work) => Object.fromEntries([...w.states.values()].filter((s) => s.omit).map((s) => [s.src.id, s.omit!.reason]));

describe('Work guards', () => {
  it('never omits melody (except for passing), the last strike of a hand on a strong beat, or the last note of a bar', () => {
    const w = work(notesOf([[72, 0, 1, 1], [64, 0, 1, 1], [48, 0, 1, 2], [55, 1, 1, 2]]));
    expect(w.omit([0], 'chord')).toEqual([]);
    expect(w.omit([2], 'chord')).toEqual([]);
    expect(w.omit([1, 3], 'chord').sort()).toEqual([1, 3]);
    expect(w.isKept(0) && w.isKept(2)).toBe(true);
    const lone = work(notesOf([[72, 0, 4, 1], [60, 4, 1, 2], [62, 5, 1, 2]]));
    expect(lone.omit([1, 2], 'speed')).toEqual([2]);
    expect(lone.omit([0], 'passing')).toEqual([]);
  });

  it('extensions stop at the next kept onset of the same staff and follow later omissions', () => {
    const w = work(notesOf([[48, 0, 0.5, 2], [55, 0.5, 0.5, 2], [52, 1, 0.5, 2], [72, 0, 4, 1]]));
    w.extendTo(0, 2 * Q, 'accompaniment');
    expect(w.states.get(0)!.end).toBe(Q / 2);
    w.omit([1], 'accompaniment');
    expect(w.states.get(0)!.end).toBe(Q);
    w.omit([2], 'accompaniment');
    expect(w.states.get(0)!.end).toBe(2 * Q);
    w.shift(1, 12, 'span');
    expect(w.states.get(1)!.octave).toBeNull();
    w.shift(2, 0, 'span');
    expect(w.kept().map((n) => n.id)).toEqual([3, 0]);
    expect(w.view(w.states.get(0)!).end).toBe(2 * Q);
  });
});

describe('rules', () => {
  it('duplicates: the same key in both hands keeps the melody copy and its longest end', () => {
    const w = work(notesOf([[67, 0, 1, 1], [67, 0, 2, 2], [48, 0, 2, 2]]));
    duplicates(w);
    expect(reasons(w)).toEqual({ 1: 'duplicate' });
    expect(w.states.get(0)!.end).toBe(2 * Q);
  });

  it('doublings: octaves in one hand keep the melody top and the bass bottom', () => {
    const w = work(notesOf([[84, 0, 1, 1], [72, 0, 1, 1], [76, 0, 1, 1], [36, 0, 1, 2], [48, 0, 1, 2], [43, 0, 1, 2]]));
    doublings(w);
    expect(reasons(w)).toEqual({ 1: 'doubling', 4: 'doubling' });
  });

  it('chords: per-hand caps with a looser cap on strong beats, anchors always kept', () => {
    const w = work(notesOf([[79, 0, 1, 1], [76, 0, 1, 1], [72, 0, 1, 1], [79, 1, 1, 1], [76, 1, 1, 1], [36, 0, 1, 2], [43, 0, 1, 2], [52, 0, 1, 2]]));
    chords(w, LEVEL_RULES[3]);
    expect(omitted(w)).toEqual([1, 4]);
    expect(capAt(LEVEL_RULES[3], 1, true)).toBe(2);
    expect(capAt(LEVEL_RULES[3], 1, false)).toBe(1);
    chords(w, LEVEL_RULES[4]);
    expect(omitted(w)).toEqual([1, 2, 4, 6]);
  });

  it('span: a far note moves an octave inward when it fits and the hands stay apart, else it goes', () => {
    const w = work(notesOf([[36, 0, 1, 2], [43, 0, 1, 2], [52, 0, 1, 2], [79, 0, 1, 1], [60, 0, 1, 1], [74, 2, 1, 1], [55, 2, 1, 1], [67, 2, 1, 2]]));
    span(w, 12);
    expect(w.states.get(2)!.pitch).toBe(40);
    expect(w.states.get(4)!.pitch).toBe(72);
    expect(reasons(w)).toEqual({ 6: 'span' });
    expect(capViolations(w.kept(), w.grid, 2).length).toBe(0);
  });

  it('accompaniment: bass only (extended over the figure) or bass plus one chord tone', () => {
    const alberti = notesOf([[72, 0, 2, 1], [48, 0, 0.25, 2], [55, 0.25, 0.25, 2], [52, 0.5, 0.25, 2], [55, 0.75, 0.25, 2], [48, 1, 0.25, 2], [55, 1.25, 0.25, 2], [52, 1.5, 0.25, 2], [55, 1.75, 0.25, 2]]);
    const bass = work(alberti);
    accompaniment(bass, LEVEL_RULES[3]);
    expect(omitted(bass)).toEqual([2, 3, 4, 5, 6, 7, 8]);
    expect(bass.states.get(1)!.end).toBe(2 * Q);
    const thin = work(alberti);
    accompaniment(thin, LEVEL_RULES[2]);
    const kept = thin.kept().filter((n) => n.staff === 2);
    expect(kept.map((n) => n.pitch)).toEqual([48, 52]);
    expect(kept[0].end).toBe(kept[1].start);
    const slow = work(alberti, ctxOf([4, 4], 30));
    accompaniment(slow, LEVEL_RULES[2]);
    expect(omitted(slow)).toEqual([]);
  });

  it('speed: thins non-melody onsets over the rate cap, least important first, never the melody', () => {
    const spec: [number, number, number, 1 | 2][] = Array.from({ length: 32 }, (_, i) => [i % 2 ? 50 : 43, i / 4, 0.25, 2]);
    const ns = notesOf([...spec, [76, 0, 8, 1]]);
    const w = work(ns, ctxOf([4, 4], 120));
    speed(w, LEVEL_RULES[3].rate);
    const t = w.kept().filter((n) => n.staff === 2).map((n) => w.grid.seconds(n.start));
    for (let t0 = 0; t0 < 4; t0 += 0.5) expect(t.filter((x) => x >= t0 && x < t0 + 2).length).toBeLessThanOrEqual(6);
    expect(w.isKept(32)).toBe(true);
    expect(w.isKept(0)).toBe(true);
    expect(Object.values(reasons(w)).every((r) => r === 'speed')).toBe(true);
  });

  it('second voice, passing tones (with the line extended), ornaments (trill held)', () => {
    const sv = work(notesOf([[76, 0, 1, 1], [64, 0, 4, 1], [74, 1, 1, 1], [72, 2, 2, 1], [60, 2.5, 0.5, 1], [48, 0, 4, 2]]));
    secondVoice(sv);
    expect(reasons(sv)).toEqual({ 4: 'second-voice' });
    expect(sv.states.get(1)!.end).toBe(Q);
    expect(sv.states.get(1)!.extend!.reason).toBe('second-voice');

    const run = work(notesOf([[60, 0, 0.25, 1], [62, 0.25, 0.25, 1], [64, 0.5, 0.25, 1], [65, 0.75, 0.25, 1], [67, 1, 1, 1], [48, 0, 2, 2]]));
    passing(run);
    expect(reasons(run)).toEqual({ 1: 'passing' });
    expect(run.states.get(0)!.end).toBe(Q / 2);

    const tr = work(notesOf([[76, 0, 0.125, 1], [77, 0.125, 0.125, 1], [76, 0.25, 0.125, 1], [77, 0.375, 0.125, 1], [76, 0.5, 1.5, 1], [48, 0, 2, 2]]));
    ornaments(tr);
    expect(omitted(tr)).toEqual([1, 2, 3, 4]);
    expect(tr.states.get(0)!.end).toBe(2 * Q);
  });

  it('retime: a tie over the beat starts on it, a late entry goes back to its own beat', () => {
    const lh = (...spec: [number, number][]) => {
      const w = work(notesOf([[72, 0, 4, 1], [74, 4, 4, 1], ...spec.map(([at, length], i): [number, number, number, 2] => [48 + i, at, length, 2])]));
      retime(w);
      return w.kept().filter((n) => n.staff === 2).map((n) => [n.start / Q, n.end / Q]);
    };
    expect(lh([0, 1.5], [1.5, 2.5])).toEqual([[0, 2], [2, 4]]);
    expect(lh([0, 3.5], [3.5, 4.5])).toEqual([[0, 4], [4, 8]]);
    expect(lh([0, 1], [2.5, 1.5])).toEqual([[0, 1], [2, 4]]);
    expect(lh([0, 2.5], [2.5, 0.5])).toEqual([[0, 2], [2, 3]]);
    expect(lh([0, 1], [1, 0.5], [1.5, 0.5], [2, 2])).toEqual([[0, 1], [1, 1.5], [1.5, 2], [2, 4]]);
  });

  it('retime keeps the only note of a bar in it and stays clear of the melody', () => {
    const alone = work(notesOf([[72, 0, 4, 1], [48, 7.5, 4.5, 2], [74, 8, 4, 1]]));
    expect(retime(alone)).toBe(true);
    expect(alone.states.get(1)!.start).toBe(7 * Q);
    const clash = work(notesOf([[72, 0, 2, 1], [60, 2, 2, 1], [48, 0, 1, 2], [60, 2.5, 1.5, 2]]));
    expect(retime(clash)).toBe(false);
  });

  it('runLevel respects switches and hand size widens the span cap', () => {
    const ns = notesOf([[36, 0, 1, 2], [49, 0, 1, 2], [79, 0, 1, 1], [76, 0, 1, 1], [72, 0, 1, 1], [67, 0, 1, 1], [64, 0, 1, 1], [60, 0, 1, 1]]);
    const off = work(ns);
    runLevel(off, 2, { ...DEFAULT_ARRANGE_RULES, chords: false, span: false });
    expect(omitted(off)).toEqual([]);
    const on = work(ns);
    runLevel(on, 2, DEFAULT_ARRANGE_RULES);
    expect(on.kept().filter((n) => n.staff === 1).length).toBe(3);
    const large = work(ns);
    runLevel(large, 1, DEFAULT_ARRANGE_RULES, HAND_SIZE_SHIFT.large);
    expect(large.states.get(1)!.pitch).toBe(49);
    const medium = work(ns);
    runLevel(medium, 1, DEFAULT_ARRANGE_RULES, HAND_SIZE_SHIFT.medium);
    expect(medium.states.get(1)!.pitch).toBe(37);
  });
});
