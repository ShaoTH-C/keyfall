import { describe, expect, it } from 'vitest';
import { TPQ } from '../../../../src/core/contracts.ts';
import { analyzePhrasing } from '../../../../src/core/notation/phrasing/index.ts';
import { build, run } from './build.ts';
import type { Built, Spec } from './build.ts';

const go = (b: Built) => analyzePhrasing(b.notes, b.timed, b.grid);
const ids = (b: Built, kind: 'staccato' | 'accent') => go(b).articulations.filter((a) => a.kind === kind).map((a) => a.id);

describe('staccato', () => {
  it('marks quarters played short in a row', () => {
    const b = build(run([72, 74, 76, 77], 0, 1, { gate: 0.3 }));
    expect(ids(b, 'staccato')).toEqual([0, 1, 2, 3]);
  });

  it('two short notes in a row are marked; a lone one, or short notes between held ones, are not', () => {
    const specs = run([72, 74, 76, 77, 79], 0, 1, { gate: 0.7 });
    const shortAt = (...at: number[]) => build(specs.map((s, i) => (at.includes(i) ? { ...s, gate: 0.3 } : s)));
    expect(ids(shortAt(2), 'staccato')).toEqual([]);
    expect(ids(shortAt(1, 3), 'staccato')).toEqual([]);
    expect(ids(shortAt(1, 2), 'staccato')).toEqual([1, 2]);
  });

  it('needs a sixteenth and 0.12 s of written value', () => {
    const sixteenths = run([72, 74, 76, 77], 0, 0.25, { gate: 0.3 });
    expect(ids(build(sixteenths), 'staccato')).toEqual([0, 1, 2, 3]);
    expect(ids(build(sixteenths, { bpm: 140 }), 'staccato')).toEqual([]);
    expect(ids(build(run([72, 74, 76, 77], 0, 0.125, { gate: 0.3 }), { bpm: 40 }), 'staccato')).toEqual([]);
  });

  it('a legato pair is not staccato', () => {
    expect(ids(build(run([72, 74], 0, 1)), 'staccato')).toEqual([]);
  });

  it('dots stay under a slur: a left-hand sweep played short is slurred and dotted (portato)', () => {
    const ph = go(build(run([36, 43, 48, 52, 55, 60], 0, 0.5, { gate: 0.4, staff: 2 })));
    expect(ph.slurs).toEqual([{ from: 0, to: 5 }]);
    expect(ph.articulations.filter((a) => a.kind === 'staccato').map((a) => a.id)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('a note held into the next onset on its staff is not staccato', () => {
    const melody = run([72, 74, 76], 0, 1, { gate: 0.3 });
    const under: Spec[] = [0, 1, 2].flatMap((q) => [{ p: 60, s: q, d: 0.5, voice: 2 }, { p: 62, s: q + 0.5, d: 0.5, voice: 2 }]);
    expect(ids(build([...melody, ...under]), 'staccato')).toEqual([]);
    expect(ids(build(melody), 'staccato')).toEqual([0, 1, 2]);
  });

  it('marks a chord as a whole', () => {
    const b = build([{ p: [60, 64, 67], s: 0, d: 1, gate: 0.3 }, { p: [60, 64, 67], s: 1, d: 1, gate: 0.3 }, { p: [62, 65, 69], s: 2, d: 1, gate: 0.3 }]);
    expect(ids(b, 'staccato')).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('judges the written length by the onsets played at its ends, the local tempo where there is none', () => {
    const sec = (q: number) => (q < 8 ? q : 8 + (q - 8) * 0.5);
    const specs = Array.from({ length: 24 }, (_, i): Spec => ({ p: 72 + (i % 2) * 2, s: i, d: 1, gate: i < 8 ? 0.3 : 0.6 }));
    const got = ids(build(specs, { sec }), 'staccato');
    expect(got).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    const rit = (q: number) => 0.5 * q + 0.03 * q * q;
    const slowing = (s: number) => Array.from({ length: 12 }, (_, i): Spec => ({ p: 72 + (i % 3), s: i, d: 1, gate: s / (rit(i + 1) - rit(i)) }));
    expect(ids(build(slowing(0.2), { sec: rit }), 'staccato')).toEqual(Array.from({ length: 12 }, (_, i) => i));
    expect(ids(build(slowing(0.45), { sec: rit }), 'staccato')).toEqual([7, 8, 9, 10, 11]);
  });

  it('a human detached passage: sixteenths sounding a quarter to under half of their value, unevenly', () => {
    const gates = [0.32, 0.38, 0.28, 0.4, 0.36, 0.4, 0.3, 0.42];
    const late = [0, 0.012, -0.008, 0.015, 0.004, -0.01, 0.009, 0];
    const b = build(gates.map((gate, i): Spec => ({ p: 72 + (i % 3), s: i / 4, d: 0.25, gate, late: late[i] })), { bpm: 96 });
    expect(ids(b, 'staccato')).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it('judges the shorter of the value the rhythm stage wrote and the engraved one', () => {
    const spaced = (): Built => build([72, 74, 76, 77].map((p, i): Spec => ({ p, s: 2 * i, d: 1 })));
    const lengthened = spaced();
    for (const n of lengthened.notes) n.end = n.start + 2 * TPQ;
    expect(ids(lengthened, 'staccato')).toEqual([]);
    for (const t of lengthened.timed) t.end = t.start + 2 * TPQ;
    expect(ids(lengthened, 'staccato')).toEqual([0, 1, 2, 3]);
    const halves = build(run([72, 74, 76, 77], 0, 2, { gate: 0.4 }));
    expect(ids(halves, 'staccato')).toEqual([0, 1, 2, 3]);
    for (const n of halves.notes) n.end = n.start + TPQ;
    expect(ids(halves, 'staccato')).toEqual([]);
  });
});

describe('accents', () => {
  const nine = (vel: (i: number) => number): Spec[] => run([72, 74, 76, 77, 79, 81, 83, 84, 86], 0, 1).map((s, i) => ({ ...s, vel: vel(i) }));

  it('a note 12 or more above its neighbours gets one; equal velocities give none', () => {
    expect(ids(build(nine((i) => (i === 4 ? 90 : 64))), 'accent')).toEqual([4]);
    expect(ids(build(nine((i) => (i === 4 ? 78 : 64))), 'accent')).toEqual([4]);
    expect(ids(build(nine((i) => (i === 4 ? 70 : 64))), 'accent')).toEqual([]);
    const flat = go(build(nine(() => 64)));
    expect(flat.articulations).toEqual([]);
    expect(flat.warnings).toContain('velocities all equal: no accents');
  });

  it('one accent per chord, on its loudest note', () => {
    const chords = (vel: (i: number) => number[]): Spec[] => Array.from({ length: 9 }, (_, i) => ({ p: [60, 64, 67], s: i, d: 1, vel: vel(i) }));
    expect(ids(build(chords((i) => (i === 4 ? [60, 60, 85] : [60, 60, 60]))), 'accent')).toEqual([14]);
    expect(ids(build(chords((i) => (i === 4 ? [85, 60, 88] : [60, 60, 60]))), 'accent')).toEqual([14]);
    expect(ids(build(chords((i) => (i === 4 ? [88, 60, 85] : [60, 60, 60]))), 'accent')).toEqual([12]);
  });

  it('a melody played over a softer accompaniment is not a row of accents', () => {
    const b = build(Array.from({ length: 9 }, (_, i) => ({ p: [60, 64, 79], s: i, d: 1, vel: [50, 50, 85] })));
    expect(ids(b, 'accent')).toEqual([]);
  });

  it('a move to a louder passage raises the level: no accent at the change; a single loud chord is one', () => {
    const step = run(Array.from({ length: 16 }, (_, i) => 72 + (i % 5)), 0, 0.5).map((s, i) => ({ ...s, vel: i < 8 ? 50 : 90 }));
    expect(ids(build(step), 'accent')).toEqual([]);
    const sf = step.map((s, i) => ({ ...s, vel: i === 8 ? 110 : 50 }));
    expect(ids(build(sf), 'accent')).toEqual([8]);
  });

  it('an accent on the first note of a louder passage, or on the last before a softer one', () => {
    const line = (vel: (i: number) => number) => build(run(Array.from({ length: 16 }, (_, i) => 72 + (i % 5)), 0, 0.5).map((s, i) => ({ ...s, vel: vel(i) })));
    expect(ids(line((i) => (i === 8 ? 116 : i < 8 ? 64 : 96)), 'accent')).toEqual([8]);
    expect(ids(line((i) => (i === 7 ? 116 : i < 8 ? 96 : 64)), 'accent')).toEqual([7]);
  });

  it('a note must stand out from its line by more than the line varies', () => {
    expect(ids(build(nine((i) => (i === 4 ? 90 : 60))), 'accent')).toEqual([4]);
    expect(ids(build(nine((i) => (i === 4 ? 90 : i % 2 ? 70 : 50))), 'accent')).toEqual([]);
  });
});
