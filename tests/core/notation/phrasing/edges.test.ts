import { describe, expect, it } from 'vitest';
import { TPQ } from '../../../../src/core/contracts.ts';
import { analyzePhrasing } from '../../../../src/core/notation/phrasing/index.ts';
import { build, run, slurViolations } from './build.ts';
import type { Built } from './build.ts';

const go = (b: Built) => analyzePhrasing(b.notes, b.timed, b.grid);
const grid = { beatTicks: TPQ, barTicks: 4 * TPQ, pickupTicks: 0 };

describe('edges', () => {
  it('nothing in, nothing out', () => {
    expect(analyzePhrasing([], [], grid)).toEqual({ slurs: [], articulations: [], arpeggios: [], warnings: [] });
  });

  it('one note, one rolled chord', () => {
    expect(go(build([{ p: 72, s: 0, d: 1, gate: 0.2 }]))).toMatchObject({ slurs: [], articulations: [], arpeggios: [] });
    const chord = go(build([{ p: [60, 64, 67], s: 0, d: 1, late: [0, 0.04, 0.08] }]));
    expect(chord).toMatchObject({ slurs: [], articulations: [], arpeggios: [{ ids: [0, 1, 2] }] });
  });

  it('a two-bar piece: one melody slur, one figure slur per bar', () => {
    const melody = run([72, 74, 76, 77, 79, 77, 76, 74, 72, 74, 76, 77, 79, 81, 83, 84], 0, 0.5);
    const lh = [0, 4].flatMap((q) => run([48, 55, 52, 55, 48, 55, 52, 55], q, 0.5));
    const r = go(build([...melody, ...lh]));
    expect(r.slurs).toEqual([{ from: 0, to: 15 }, { from: 16, to: 23 }, { from: 24, to: 31 }]);
    expect(r.articulations).toEqual([]);
    expect(r.arpeggios).toEqual([]);
  });

  it('the pickup bar is bar -1: a figure there gets its slur, a phrase runs across the first barline', () => {
    const b = build([...run([72, 74, 76, 77, 79, 81], -1, 0.5), ...run([48, 52, 55, 59], -1, 0.25, { staff: 2 })], { pickupQ: 1 });
    expect(go(b).slurs).toEqual([{ from: 0, to: 5 }, { from: 6, to: 9 }]);
  });

  it('an eighth-note pickup under a long phrase is cut with the bars', () => {
    const b = build(run(Array.from({ length: 41 }, (_, i) => (i % 2 ? 74 : 72)), -0.5, 0.5), { pickupQ: 0.5 });
    const r = go(b);
    expect(r.slurs).toEqual([{ from: 0, to: 16 }, { from: 17, to: 40 }]);
  });

  it('duplicate pitches at one tick and a second voice on the staff give well-formed output', () => {
    const b = build([
      { p: [72, 72, 76], s: 0, d: 1, late: [0, 0.03, 0.06] },
      { p: 74, s: 1, d: 1 },
      { p: 76, s: 2, d: 1 },
      { p: 60, s: 0, d: 3, staff: 1, voice: 2 },
      { p: [48, 52, 55], s: 0, d: 1, staff: 2 },
      { p: 48, s: 0, d: 4, staff: 2, voice: 2 },
    ]);
    const r = go(b);
    const byId = new Map(b.notes.map((n) => [n.id, n]));
    expect(slurViolations(b.notes, r.slurs)).toBe(0);
    expect(r.slurs).toEqual([{ from: 2, to: 4 }]);
    for (const a of r.arpeggios) {
      const ns = a.ids.map((id) => byId.get(id)!);
      expect(new Set(ns.map((n) => `${n.start}/${n.staff}`)).size).toBe(1);
      for (let i = 1; i < ns.length; i++) expect(ns[i].pitch).toBeGreaterThanOrEqual(ns[i - 1].pitch);
    }
  });

  it('NaN velocities: no accents and the warning; the timing still gives staccato', () => {
    const b = build(run([72, 74, 76, 77, 79, 81, 83, 84, 86], 0, 1, { gate: 0.3 }));
    for (const n of b.notes) n.velocity = NaN;
    const r = go(b);
    expect(r.warnings).toContain('velocities all equal: no accents');
    expect(r.articulations.map((a) => a.kind)).toEqual(Array(9).fill('staccato'));
  });

  it('NaN timing on one note: counted as untimed, the phrase goes by the written gap there', () => {
    const b = build(run([72, 74, 76, 77, 79], 0, 1));
    b.timed[2] = { ...b.timed[2], srcOnset: NaN, srcOffset: NaN };
    const r = go(b);
    expect(r.warnings).toContain('1 notes have no played timing: slurs there go by the written gaps, no staccato or arpeggio signs');
    expect(r.slurs).toEqual([{ from: 0, to: 4 }]);
  });

  it('no timing at all: slurs from the written gaps, no staccato, no arpeggio signs', () => {
    const b = build([...run([72, 74, 76, 77, 79], 0, 1, { gate: 0.3 }), { p: [48, 52, 55], s: 0, d: 1, late: [0, 0.04, 0.08] }]);
    const r = analyzePhrasing(b.notes, [], b.grid);
    expect(r.slurs).toEqual([{ from: 0, to: 4 }]);
    expect(r.articulations).toEqual([]);
    expect(r.arpeggios).toEqual([]);
    expect(r.warnings).toContain('8 notes have no played timing: slurs there go by the written gaps, no staccato or arpeggio signs');
  });

  it('a bad grid falls back to a 4/4 bar with a warning', () => {
    const b = build(run(Array.from({ length: 24 }, (_, i) => 72 + (i % 2) * 2), 0, 1));
    const r = analyzePhrasing(b.notes, b.timed, { beatTicks: NaN, barTicks: 0, pickupTicks: 0 });
    expect(r.warnings).toContain('bar length 0 replaced by a 4/4 bar');
    expect(r.slurs).toEqual([{ from: 0, to: 11 }, { from: 12, to: 23 }]);
  });

  it('notes with no length or non-finite ticks are ignored', () => {
    const b = build(run([72, 74, 76, 77, 79], 0, 1));
    b.notes[1].end = b.notes[1].start;
    b.notes[3].start = NaN;
    const r = go(b);
    expect(r.slurs).toEqual([]);
    expect(r.articulations).toEqual([]);
  });

  it('timed entries for notes that are not engraved are ignored', () => {
    const b = build(run([72, 74, 76, 77, 79], 0, 1));
    const extra = { ...b.timed[0], id: 99, srcOnset: 0.1, srcOffset: 0.2 };
    expect(analyzePhrasing(b.notes, [...b.timed, extra], b.grid)).toEqual(go(b));
  });
});
