import { describe, expect, it } from 'vitest';
import { TPQ } from '../../../../src/core/contracts.ts';
import { beamWindows, decompose, makeMeter, notePoints, noteValue, restPoints, symbolCount } from '../../../../src/core/notation/engrave/meter.ts';

const q = (x: number) => x * TPQ;
const inQuarters = (pts: number[]) => pts.map((p) => p / TPQ);

describe('metre hierarchy', () => {
  it('builds the division lists', () => {
    expect(makeMeter(4, 4).levels.slice(0, 4)).toEqual([q(4), q(2), q(1), q(0.5)]);
    expect(makeMeter(3, 4).levels.slice(0, 3)).toEqual([q(3), q(1), q(0.5)]);
    expect(makeMeter(6, 8).levels.slice(0, 4)).toEqual([q(3), q(1.5), q(0.5), q(0.25)]);
    expect(makeMeter(12, 8).levels.slice(0, 4)).toEqual([q(6), q(3), q(1.5), q(0.5)]);
    expect(makeMeter(2, 2).levels.slice(0, 3)).toEqual([q(4), q(2), q(1)]);
    expect(makeMeter(3, 8).levels.slice(0, 2)).toEqual([q(1.5), q(0.5)]);
    expect(makeMeter(4, 4).levels.at(-1)).toBe(TPQ / 32);
    expect(makeMeter(6, 8).compound).toBe(true);
    expect(makeMeter(3, 8).compound).toBe(false);
  });

  it('falls back to 4/4 for a denominator that is not a power of two', () => {
    expect(makeMeter(4, 3)).toEqual(makeMeter(4, 4));
  });

  it('knows note values with at most one dot', () => {
    expect(noteValue(q(1.5))).toEqual({ type: 'quarter', dots: 1 });
    expect(noteValue(q(3))).toEqual({ type: 'half', dots: 1 });
    expect(noteValue(q(0.125))).toEqual({ type: '32nd', dots: 0 });
    expect(noteValue(q(1.75))).toBeNull();
    expect(symbolCount(q(1.75))).toBe(2);
    expect(decompose(q(1.25))).toEqual([
      { type: 'quarter', dots: 0 },
      { type: '16th', dots: 0 },
    ]);
  });
});

describe('note splitting in 4/4 (Gould: show the half bar, allow one level of syncopation)', () => {
  const m = makeMeter(4, 4);
  const split = (a: number, b: number) => inQuarters(notePoints(q(a), q(b), m));

  it('keeps q-h-q syncopation and a quarter on the and of 1', () => {
    expect(split(1, 3)).toEqual([1, 3]);
    expect(split(0.5, 1.5)).toEqual([0.5, 1.5]);
  });

  it('ties a quarter on the and of 2 across the half bar', () => {
    expect(split(1.5, 2.5)).toEqual([1.5, 2, 2.5]);
  });

  it('keeps dotted values that start on a beat and quarter + dotted half', () => {
    expect(split(0, 1.5)).toEqual([0, 1.5]);
    expect(split(0, 3)).toEqual([0, 3]);
    expect(split(1, 4)).toEqual([1, 4]);
  });

  it('shows the beat inside sixteenth-level syncopation', () => {
    expect(split(0.25, 0.75)).toEqual([0.25, 0.75]);
    expect(split(0.25, 1.25)).toEqual([0.25, 1, 1.25]);
    expect(split(0.75, 1.25)).toEqual([0.75, 1, 1.25]);
  });

  // as the Liraku edition has it, bars 25 and 28
  it('ties three sixteenths from the last sixteenth of a beat to the half of the next', () => {
    expect(split(0.75, 1.5)).toEqual([0.75, 1, 1.5]);
    expect(split(2.75, 3.5)).toEqual([2.75, 3, 3.5]);
  });
});

describe('rest splitting', () => {
  it('splits rests at every level they cross (4/4)', () => {
    const m = makeMeter(4, 4);
    const split = (a: number, b: number) => inQuarters(restPoints(q(a), q(b), m));
    expect(split(1, 3)).toEqual([1, 2, 3]);
    expect(split(2, 4)).toEqual([2, 4]);
    expect(split(0, 1.5)).toEqual([0, 1, 1.5]);
    expect(split(0, 3)).toEqual([0, 2, 3]);
    expect(split(0.5, 1.5)).toEqual([0.5, 1, 1.5]);
  });

  it('never writes a two-beat rest in triple metre', () => {
    const m = makeMeter(3, 4);
    expect(inQuarters(restPoints(0, q(2), m))).toEqual([0, 1, 2]);
    expect(inQuarters(restPoints(q(1), q(3), m))).toEqual([1, 2, 3]);
  });

  it('splits the last two thirds of a compound beat', () => {
    const m = makeMeter(6, 8);
    expect(inQuarters(restPoints(q(0.5), q(1.5), m))).toEqual([0.5, 1, 1.5]);
    expect(inQuarters(restPoints(0, q(1), m))).toEqual([0, 1]);
    expect(inQuarters(restPoints(0, q(1.5), m))).toEqual([0, 1.5]);
  });
});

describe('compound metre notes', () => {
  const m = makeMeter(6, 8);
  it('ties a quarter that crosses the dotted-quarter beat', () => {
    expect(inQuarters(notePoints(q(1), q(2), m))).toEqual([1, 1.5, 2]);
    expect(inQuarters(notePoints(q(0.5), q(1.5), m))).toEqual([0.5, 1.5]);
  });

  it('allows a dotted half from beat 2 in 12/8', () => {
    expect(inQuarters(notePoints(q(1.5), q(4.5), makeMeter(12, 8)))).toEqual([1.5, 4.5]);
  });
});

describe('beam windows', () => {
  it('follows the per-metre table', () => {
    expect(beamWindows(makeMeter(4, 4))).toEqual({ size: TPQ, mergePairs: true });
    expect(beamWindows(makeMeter(3, 4))).toEqual({ size: TPQ, mergePairs: false });
    expect(beamWindows(makeMeter(6, 8))).toEqual({ size: q(1.5), mergePairs: false });
    expect(beamWindows(makeMeter(3, 8))).toEqual({ size: q(1.5), mergePairs: false });
    expect(beamWindows(makeMeter(2, 2))).toEqual({ size: TPQ, mergePairs: true });
  });
});
