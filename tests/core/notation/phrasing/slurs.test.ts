import { describe, expect, it } from 'vitest';
import type { Slur } from '../../../../src/core/contracts.ts';
import { analyzePhrasing, barPieces, disjointSlurs } from '../../../../src/core/notation/phrasing/index.ts';
import { build, run, slurViolations } from './build.ts';
import type { Built } from './build.ts';

const go = (b: Built) => analyzePhrasing(b.notes, b.timed, b.grid);
const onStaff = (b: Built, slurs: Slur[], staff: 1 | 2) => slurs.filter((s) => b.notes[s.from].staff === staff);

describe('melody slurs', () => {
  it('slurs a legato run from its first to its last note', () => {
    const b = build(run([72, 74, 76, 77, 79], 0, 1));
    expect(go(b).slurs).toEqual([{ from: 0, to: 4 }]);
  });

  it('a rest longer than a sixteenth ends the phrase, and a leftover pair is no phrase', () => {
    const b = build([...run([72, 74, 76, 77], 0, 1), ...run([79, 81], 4.5, 1)]);
    expect(go(b).slurs).toEqual([{ from: 0, to: 3 }]);
  });

  it('a written sixteenth of gap still joins when the playing is close; an eighth does not', () => {
    const close = build([{ p: 72, s: 0, d: 0.75 }, { p: 74, s: 1, d: 1 }, { p: 76, s: 2, d: 1 }], { bpm: 200 });
    expect(go(close).slurs).toEqual([{ from: 0, to: 2 }]);
    const apart = build([{ p: 72, s: 0, d: 0.5 }, { p: 74, s: 1, d: 1 }, { p: 76, s: 2, d: 1 }], { bpm: 200 });
    expect(go(apart).slurs).toEqual([]);
  });

  it('detached playing breaks the phrase although the writing is continuous', () => {
    const b = build(run([72, 74, 76, 77, 79], 0, 1, { gate: 0.5 }));
    expect(go(b).slurs).toEqual([]);
  });

  it('a leap over an octave starts a new phrase', () => {
    const b = build(run([72, 74, 76, 89, 91, 93], 0, 1));
    expect(go(b).slurs).toEqual([{ from: 0, to: 2 }, { from: 3, to: 5 }]);
  });

  it('one repeated pitch stays inside the phrase, a third in a row starts anew', () => {
    expect(go(build(run([72, 72, 74, 76, 77], 0, 1))).slurs).toEqual([{ from: 0, to: 4 }]);
    expect(go(build(run([72, 72, 72, 74, 76], 0, 1))).slurs).toEqual([{ from: 2, to: 4 }]);
  });

  it('the top note of a chord carries the slur', () => {
    const b = build([{ p: [67, 72], s: 0, d: 1 }, { p: [69, 74], s: 1, d: 1 }, { p: [71, 76], s: 2, d: 1 }]);
    expect(go(b).slurs).toEqual([{ from: 1, to: 5 }]);
  });

  it('a long phrase is cut at bar starts into pieces of 2 to 4 bars', () => {
    const ten = build(run(Array.from({ length: 40 }, (_, i) => (i % 2 ? 74 : 72)), 0, 1));
    expect(go(ten).slurs).toEqual([{ from: 0, to: 15 }, { from: 16, to: 27 }, { from: 28, to: 39 }]);
    const five = build(run(Array.from({ length: 20 }, (_, i) => (i % 2 ? 74 : 72)), 0, 1));
    expect(go(five).slurs).toEqual([{ from: 0, to: 11 }, { from: 12, to: 19 }]);
  });

  it('counts the pickup bar as a bar when cutting', () => {
    const b = build(run(Array.from({ length: 21 }, (_, i) => (i % 2 ? 74 : 72)), -1, 1), { pickupQ: 1 });
    expect(go(b).slurs).toEqual([{ from: 0, to: 8 }, { from: 9, to: 20 }]);
  });

  it('barPieces keeps every piece within 2..max bars', () => {
    expect(barPieces(0, 3, 4)).toEqual([[0, 3]]);
    expect(barPieces(0, 4, 4)).toEqual([[0, 2], [3, 4]]);
    expect(barPieces(0, 9, 4)).toEqual([[0, 3], [4, 6], [7, 9]]);
    expect(barPieces(-1, 5, 4)).toEqual([[-1, 2], [3, 5]]);
    for (let n = 5; n <= 40; n++) {
      for (const [a, b] of barPieces(0, n - 1, 4)) expect(b - a + 1).toBeGreaterThanOrEqual(2);
      for (const [a, b] of barPieces(0, n - 1, 4)) expect(b - a + 1).toBeLessThanOrEqual(4);
    }
  });
});

describe('left-hand figures', () => {
  const alberti = (from: number) => run([48, 55, 52, 55, 48, 55, 52, 55], from, 0.5);

  it('an Alberti bar gets one slur, a block-chord bar none', () => {
    const b = build([...alberti(0), { p: [48, 52, 55], s: 4, d: 2 }, { p: [48, 52, 55], s: 6, d: 2 }]);
    expect(go(b).slurs).toEqual([{ from: 0, to: 7 }]);
  });

  it('a repeated bass note, a wide span, a leap or too few notes make no figure', () => {
    expect(go(build(run([48, 48, 52, 55, 48, 55, 52, 55], 0, 0.5))).slurs).toEqual([]);
    expect(go(build(run([36, 43, 48, 55, 57, 55, 48, 43], 0, 0.5))).slurs).toEqual([]);
    expect(go(build(run([48, 60, 62, 36, 48, 55, 52, 55], 0, 0.5, { staff: 2 }))).slurs).toEqual([]);
    expect(go(build(run([48, 52, 55], 0, 1))).slurs).toEqual([]);
    expect(go(build(run([36, 43, 48, 52, 55], 0, 0.5))).slurs).toEqual([{ from: 0, to: 4 }]);
  });

  it('one slur per bar', () => {
    const b = build([...alberti(0), ...alberti(4)]);
    expect(go(b).slurs).toEqual([{ from: 0, to: 7 }, { from: 8, to: 15 }]);
  });

  it('a broken-chord bar in 6/8 and a voice-2 bass are told apart', () => {
    const b = build(run([48, 55, 60, 64, 60, 55], 0, 0.5, { staff: 2 }), { ts: [6, 8] });
    expect(go(b).slurs).toEqual([{ from: 0, to: 5 }]);
    const pedal = build([{ p: 36, s: 0, d: 3, voice: 2 }, ...run([48, 55, 60, 64, 60, 55], 0, 0.5, { staff: 2 })], { ts: [6, 8] });
    expect(go(pedal).slurs).toEqual([{ from: 1, to: 6 }]);
  });
});

describe('slur invariants', () => {
  it('drops a slur that shares or nests a note with another on the staff', () => {
    const b = build(run([72, 74, 76, 77, 79, 81], 0, 1));
    const byId = new Map(b.notes.map((n) => [n.id, n]));
    expect(disjointSlurs([{ from: 0, to: 3 }, { from: 2, to: 5 }], byId)).toEqual({ slurs: [{ from: 0, to: 3 }], dropped: 1 });
    expect(disjointSlurs([{ from: 0, to: 3 }, { from: 3, to: 5 }], byId)).toEqual({ slurs: [{ from: 0, to: 3 }], dropped: 1 });
    expect(disjointSlurs([{ from: 0, to: 2 }, { from: 3, to: 5 }], byId).dropped).toBe(0);
    expect(disjointSlurs([{ from: 3, to: 0 }, { from: 0, to: 9 }], byId)).toEqual({ slurs: [], dropped: 2 });
  });

  it('melody and figure slurs together never cover a note twice', () => {
    const melody = run(Array.from({ length: 16 }, (_, i) => 72 + [0, 2, 4, 5][i % 4]), 0, 1);
    const lh = [0, 4, 8, 12].flatMap((from) => run([48, 55, 52, 55, 48, 55, 52, 55], from, 0.5));
    const b = build([...melody, ...lh]);
    const r = go(b);
    expect(onStaff(b, r.slurs, 1)).toEqual([{ from: 0, to: 15 }]);
    expect(onStaff(b, r.slurs, 2)).toHaveLength(4);
    expect(slurViolations(b.notes, r.slurs)).toBe(0);
    expect(r.warnings).toEqual(['velocities all equal: no accents']);
  });
});
