import { describe, expect, it } from 'vitest';
import { analyzePhrasing, ARPEGGIO_DEFAULTS, arpeggios, Clock } from '../../../../src/core/notation/phrasing/index.ts';
import { build } from './build.ts';
import type { Spec } from './build.ts';

const arps = (specs: Spec[]) => {
  const b = build(specs);
  return analyzePhrasing(b.notes, b.timed, b.grid).arpeggios;
};

describe('arpeggio signs', () => {
  it('a chord rolled bottom to top within 300 ms gets one', () => {
    expect(arps([{ p: [60, 64, 67], s: 0, d: 1, late: [0, 0.04, 0.08] }])).toEqual([{ ids: [0, 1, 2] }]);
    expect(arps([{ p: [49, 56, 59, 66], s: 0, d: 1, staff: 2, late: [0, 0.047, 0.107, 0.175] }])).toEqual([{ ids: [0, 1, 2, 3] }]);
  });

  it('a chord struck together does not, nor one spread like a humanised MIDI chord (20-30 ms)', () => {
    expect(arps([{ p: [60, 64, 67], s: 0, d: 1, late: [0, 0.004, 0.002] }])).toEqual([]);
    expect(arps([{ p: [60, 64, 67], s: 0, d: 1, late: [0, 0.012, 0.03] }])).toEqual([]);
  });

  it('a roll slower than 300 ms, or top first, does not', () => {
    expect(arps([{ p: [60, 64, 67], s: 0, d: 1, late: [0, 0.15, 0.32] }])).toEqual([]);
    expect(arps([{ p: [60, 64, 67], s: 0, d: 1, late: [0.08, 0.04, 0] }])).toEqual([]);
  });

  it('one note late is not a roll: a grace-delayed top, an early bass', () => {
    expect(arps([{ p: [59, 61, 66], s: 0, d: 1, late: [0, 0.01, 0.069] }])).toEqual([]);
    expect(arps([{ p: [60, 64, 67], s: 0, d: 1, late: [0, 0.08, 0.085] }])).toEqual([]);
    expect(arps([{ p: [60, 64, 67], s: 0, d: 1, late: [0, 0.03, 0.09] }])).toEqual([{ ids: [0, 1, 2] }]);
  });

  it('two notes never, and a roll through both hands is two chords of two', () => {
    expect(arps([{ p: [60, 64], s: 0, d: 1, late: [0, 0.05] }])).toEqual([]);
    expect(arps([{ p: [48, 52], s: 0, d: 1, late: [0, 0.03] }, { p: [64, 67], s: 0, d: 1, late: [0.06, 0.09] }])).toEqual([]);
  });

  it('two-note rolls when asked for: their one gap is the whole spread, so the share test leaves them be', () => {
    const b = build([{ p: [60, 64], s: 0, d: 1, late: [0, 0.08] }]);
    expect(arpeggios(b.notes, new Clock(b.notes, b.timed, b.grid.beatTicks), { ...ARPEGGIO_DEFAULTS, minNotes: 2 })).toEqual([{ ids: [0, 1] }]);
  });

  it('ids run bottom to top whatever the input order, with 15 ms of slack', () => {
    expect(arps([{ p: [67, 60, 64], s: 0, d: 1, late: [0.08, 0, 0.04] }])).toEqual([{ ids: [1, 2, 0] }]);
    expect(arps([{ p: [60, 64, 67], s: 0, d: 1, late: [0.014, 0, 0.055] }])).toEqual([{ ids: [0, 1, 2] }]);
    expect(arps([{ p: [60, 64, 67], s: 0, d: 1, late: [0.02, 0, 0.05] }])).toEqual([]);
    expect(arps([{ p: [60, 64, 67, 72], s: 0, d: 1, late: [0, 0.04, 0.03, 0.08] }])).toEqual([{ ids: [0, 1, 2, 3] }]);
    expect(arps([{ p: [60, 64, 67, 72, 76], s: 0, d: 1, late: [0, 0.04, 0.03, 0.02, 0.09] }])).toEqual([]);
  });
});
