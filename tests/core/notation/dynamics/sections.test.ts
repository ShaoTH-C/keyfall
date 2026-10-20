import { describe, expect, it } from 'vitest';
import { TPQ } from '../../../../src/core/contracts.ts';
import type { TimedNote } from '../../../../src/core/contracts.ts';
import { analyzeDynamics, analyzeDynamicsWith, DEFAULT_DYNAMICS_PARAMS, LEVELS, loudnessFromVelocities } from '../../../../src/core/notation/dynamics/index.ts';
import { barLevels, cut, touchLevels } from '../../../../src/core/notation/dynamics/sections.ts';
import { gridFor, heard, quarters, SEC_PER_TICK, toInput } from './fixtures.ts';

const bar = (n: number) => n * 4 * TPQ;

describe('cut', () => {
  const ones = (n: number) => new Array<number>(n).fill(1);

  it('cuts a step where it is', () => {
    expect(cut([0, 0, 0, 0, 0, 0, 5, 5, 5, 5, 5, 5], ones(12), 4, 6)).toEqual([0, 6]);
  });

  it('keeps every section at least minBars long', () => {
    const x = [0, 0, 0, 0, 0, 9, 9, 0, 0, 0, 0, 0];
    expect(cut(x, ones(12), 2, 6)).toEqual([0, 5, 7]);
    const s = [...cut(x, ones(12), 4, 6), 12];
    expect(s.length).toBeGreaterThan(2);
    for (let i = 1; i < s.length; i++) expect(s[i] - s[i - 1]).toBeGreaterThanOrEqual(4);
  });

  it('leaves a level that wanders by less than the penalty in one section', () => {
    expect(cut([0, 0.4, -0.3, 0.2, 0, -0.4, 0.3, 0.1, -0.2, 0, 0.3, -0.1], ones(12), 4, 6)).toEqual([0]);
  });

  it('ignores bars without a level', () => {
    expect(cut([0, 0, NaN, 0, 0, 0, 5, 5, NaN, 5, 5, 5], ones(12), 4, 6)).toEqual([0, 6]);
  });
});

describe('barLevels', () => {
  const chord = [60, 64, 67];
  const held: TimedNote[] = chord.map((pitch, i) => ({ id: i, pitch, start: 0, end: bar(1), hand: 'R', velocity: 90, srcOnset: 0, srcOffset: bar(1) * SEC_PER_TICK }));
  const struck: TimedNote[] = [0, 1, 2, 3].flatMap((q) => chord.map((pitch, i) => ({ id: 3 + 3 * q + i, pitch, start: bar(1) + q * TPQ, end: bar(1) + (q + 1) * TPQ, hand: 'R' as const, velocity: 90, srcOnset: (bar(1) + q * TPQ) * SEC_PER_TICK, srcOffset: (bar(1) + (q + 1) * TPQ) * SEC_PER_TICK })));
  const notes = [...held, ...struck];
  const { x, w } = barLevels(notes, loudnessFromVelocities(toInput(notes)), (t) => Math.floor(t / bar(1)), 2, { before: 0.03, after: 0.1, chordSec: 0.03 }, 8);

  it('reads a bar at its onsets, so a chord left to ring is as loud as one struck again', () => {
    expect(Math.abs(x[0] - x[1])).toBeLessThan(1);
  });

  it('weighs a bar by its notes', () => {
    expect(w).toEqual([3 / 8, 1]);
  });
});

describe('touchLevels', () => {
  it("is the power mean of each bar's notes, unknown without one", () => {
    const notes: TimedNote[] = [0, bar(1) / 2, bar(1), bar(1) + TPQ].map((start, id) => ({ id, pitch: 60, start, end: start + TPQ, hand: 'R', velocity: 80, srcOnset: start * SEC_PER_TICK, srcOffset: (start + TPQ) * SEC_PER_TICK }));
    const t = touchLevels(notes, [-20, -20, -20, -10], (tick) => Math.floor(tick / bar(1)), 3);
    expect(t[0]).toBeCloseTo(-20, 9);
    expect(t[1]).toBeCloseTo(10 * Math.log10((0.01 + 0.1) / 2), 9);
    expect(Number.isNaN(t[2])).toBe(true);
  });
});

describe('texture at one touch', () => {
  const notes: TimedNote[] = [];
  const add = (pitch: number, start: number, len: number, hand: 'R' | 'L') =>
    notes.push({ id: notes.length, pitch, start, end: start + len, hand, velocity: 80, srcOnset: start * SEC_PER_TICK, srcOffset: (start + len) * SEC_PER_TICK });
  for (let b = 0; b < 24; b++) {
    for (let e = 0; e < 8; e++) add(72 + (e % 4), bar(b) + (e * TPQ) / 2, TPQ / 2, 'R');
    if (b >= 8 && b < 16) continue;
    for (let q = 0; q < 4; q++) {
      add(43, bar(b) + q * TPQ, TPQ, 'L');
      if (q % 2 === 0) for (const pitch of [55, 59, 62]) add(pitch, bar(b) + q * TPQ, 2 * TPQ, 'L');
    }
  }
  const touchOff = { ...DEFAULT_DYNAMICS_PARAMS, sections: { ...DEFAULT_DYNAMICS_PARAMS.sections, touchStep: 0 } };

  it('a resting hand is not a softer section', () => {
    expect(analyzeDynamics(notes, heard(toInput(notes), () => -20), gridFor(24)).marks).toEqual([{ tick: 0, level: 'mf' }]);
  });

  it('would be, read on the loudness alone', () => {
    const r = analyzeDynamicsWith(notes, heard(toInput(notes), () => -20), gridFor(24), touchOff);
    expect(r.marks.map((m) => m.tick)).toEqual([0, bar(8), bar(16)]);
  });

  it('a resting hand that also plays softer is', () => {
    const r = analyzeDynamics(notes, heard(toInput(notes), (t) => (t >= 16 && t < 32 ? -23 : -20)), gridFor(24));
    expect(r.marks.map((m) => m.tick)).toEqual([0, bar(8), bar(16)]);
    const [a, b, c] = r.marks.map((m) => LEVELS.indexOf(m.level));
    expect(b).toBeLessThan(a);
    expect(c).toBe(a);
  });
});

describe('other metres', () => {
  it.each([
    ['3/4', 3 * TPQ, TPQ],
    ['6/8', 3 * TPQ, 1.5 * TPQ],
  ])('%s: the soft middle is marked at its bar lines', (_, barTicks, beatTicks) => {
    const per = barTicks / (TPQ / 2);
    const notes: TimedNote[] = Array.from({ length: 24 * per }, (_, k) => ({ id: k, pitch: 72 + (k % 3), start: (k * TPQ) / 2, end: ((k + 1) * TPQ) / 2, hand: 'R', velocity: 80, srcOnset: k * 0.25, srcOffset: (k + 1) * 0.25 }));
    const grid = { beatTicks, barTicks, pickupTicks: 0, beats: Array.from({ length: (24 * barTicks) / beatTicks + 1 }, (_, i) => (i * beatTicks * 0.5) / TPQ) };
    const soft = (t: number) => t >= 8 * per * 0.25 && t < 16 * per * 0.25;
    const r = analyzeDynamics(notes, heard(toInput(notes), (t) => (soft(t) ? -26 : -20)), grid);
    expect(r.marks).toEqual([
      { tick: 0, level: 'mf' },
      { tick: 8 * barTicks, level: 'pp' },
      { tick: 16 * barTicks, level: 'mf' },
    ]);
  });
});

describe('section marks', () => {
  it('merges neighbours closer than minStep, then classes each against the median', () => {
    const notes = quarters(18);
    const r = analyzeDynamics(notes, heard(toInput(notes), (t) => (t < 12 ? -20 : t < 24 ? -19.2 : -24)), gridFor(18));
    expect(r.marks.map((m) => m.tick)).toEqual([0, bar(12)]);
    expect(r.marks.map((m) => m.level)).toEqual(['mf', 'pp']);
  });

  it('writes nothing new for a section in the class already written', () => {
    const notes = quarters(16);
    const loud = heard(toInput(notes), (t) => (t < 16 ? -20.65 : -19.35));
    expect(analyzeDynamics(notes, loud, gridFor(16)).marks).toEqual([{ tick: 0, level: 'mf' }]);
    const fine = { ...DEFAULT_DYNAMICS_PARAMS, sections: { ...DEFAULT_DYNAMICS_PARAMS.sections, edges: DEFAULT_DYNAMICS_PARAMS.sections.edges.map((e) => e / 2) as [number, number, number, number, number] } };
    expect(analyzeDynamicsWith(notes, loud, gridFor(16), fine).marks).toEqual([
      { tick: 0, level: 'mp' },
      { tick: bar(8), level: 'f' },
    ]);
  });

  it('puts a section that starts inside a hairpin where the hairpin arrives', () => {
    const notes = quarters(21);
    const r = analyzeDynamics(notes, heard(toInput(notes), (t) => (t < 16 ? -29 : t < 22 ? -29 + (13 * (t - 16)) / 6 : -16)), gridFor(21));
    expect(r.wedges).toHaveLength(1);
    const end = r.wedges[0].end;
    expect(r.marks.filter((m) => m.tick > r.wedges[0].start && m.tick < end)).toEqual([]);
    expect(r.marks[r.marks.length - 1].tick).toBe(end);
  });
});
