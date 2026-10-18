import { describe, expect, it } from 'vitest';
import { analyzePhrasing } from '../../../../src/core/notation/phrasing/index.ts';
import { build } from './build.ts';
import type { Spec } from './build.ts';

const arps = (specs: Spec[]) => {
  const b = build(specs);
  return analyzePhrasing(b.notes, b.timed, b.grid).arpeggios;
};

describe('arpeggio signs', () => {
  it('a chord rolled bottom to top within 150 ms gets one', () => {
    expect(arps([{ p: [60, 64, 67], s: 0, d: 1, late: [0, 0.04, 0.08] }])).toEqual([{ ids: [0, 1, 2] }]);
  });

  it('a chord struck together does not, nor one spread like a humanised MIDI chord (20-30 ms)', () => {
    expect(arps([{ p: [60, 64, 67], s: 0, d: 1, late: [0, 0.004, 0.002] }])).toEqual([]);
    expect(arps([{ p: [60, 64, 67], s: 0, d: 1, late: [0, 0.012, 0.03] }])).toEqual([]);
  });

  it('a roll slower than 150 ms, or top first, does not', () => {
    expect(arps([{ p: [60, 64, 67], s: 0, d: 1, late: [0, 0.1, 0.3] }])).toEqual([]);
    expect(arps([{ p: [60, 64, 67], s: 0, d: 1, late: [0.08, 0.04, 0] }])).toEqual([]);
  });

  it('two notes never, and a roll through both hands is two chords of two', () => {
    expect(arps([{ p: [60, 64], s: 0, d: 1, late: [0, 0.05] }])).toEqual([]);
    expect(arps([{ p: [48, 52], s: 0, d: 1, late: [0, 0.03] }, { p: [64, 67], s: 0, d: 1, late: [0.06, 0.09] }])).toEqual([]);
  });

  it('ids run bottom to top whatever the input order, with 5 ms of slack', () => {
    expect(arps([{ p: [67, 60, 64], s: 0, d: 1, late: [0.08, 0, 0.04] }])).toEqual([{ ids: [1, 2, 0] }]);
    expect(arps([{ p: [60, 64, 67], s: 0, d: 1, late: [0, -0.003, 0.06] }])).toEqual([{ ids: [0, 1, 2] }]);
    expect(arps([{ p: [60, 64, 67], s: 0, d: 1, late: [0, -0.01, 0.06] }])).toEqual([]);
  });
});
