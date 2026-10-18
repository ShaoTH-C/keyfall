import { describe, expect, it } from 'vitest';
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

  it('a lone short note among detached notes is noise; two of three are marked', () => {
    const specs = run([72, 74, 76, 77, 79], 0, 1, { gate: 0.7 });
    expect(ids(build(specs.map((s, i) => (i === 2 ? { ...s, gate: 0.3 } : s))), 'staccato')).toEqual([]);
    expect(ids(build(specs.map((s, i) => (i === 1 || i === 3 ? { ...s, gate: 0.3 } : s))), 'staccato')).toEqual([1, 3]);
  });

  it('needs an eighth of written value', () => {
    expect(ids(build(run([72, 74, 76, 77], 0, 0.5, { gate: 0.3 })), 'staccato')).toEqual([0, 1, 2, 3]);
    expect(ids(build(run([72, 74, 76, 77], 0, 0.25, { gate: 0.3 })), 'staccato')).toEqual([]);
  });

  it('a legato pair is not staccato, and a note under a slur never is', () => {
    expect(ids(build(run([72, 74], 0, 1)), 'staccato')).toEqual([]);
    const b = build(run([72, 74, 76, 77, 79, 81], 0, 0.5, { gate: 0.5 }), { bpm: 200 });
    const r = go(b);
    expect(r.slurs).toEqual([{ from: 0, to: 5 }]);
    expect(r.articulations).toEqual([]);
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

  it('judges the written length by the local tempo', () => {
    const sec = (q: number) => (q < 8 ? q : 8 + (q - 8) * 0.5);
    const specs = Array.from({ length: 24 }, (_, i): Spec => ({ p: 72 + (i % 2) * 2, s: i, d: 1, gate: i < 8 ? 0.3 : 0.6 }));
    const got = ids(build(specs, { sec }), 'staccato');
    for (let i = 0; i < 8; i++) expect(got, `note ${i}`).toContain(i);
    for (let i = 10; i < 24; i++) expect(got, `note ${i}`).not.toContain(i);
  });
});

describe('accents', () => {
  const nine = (vel: (i: number) => number): Spec[] => run([72, 74, 76, 77, 79, 81, 83, 84, 86], 0, 1).map((s, i) => ({ ...s, vel: vel(i) }));

  it('a note well above its neighbours gets one; equal velocities give none', () => {
    expect(ids(build(nine((i) => (i === 4 ? 90 : 64))), 'accent')).toEqual([4]);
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
});
