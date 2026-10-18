import { describe, expect, it } from 'vitest';
import { continuingLanes, edgeCells } from '../../../../src/core/vision/signal/motion.ts';
import type { LanePlan } from '../../../../src/core/vision/signal/plan.ts';

const nKeys = 8;
const nBins = 120;
const plan = { nKeys, nBins } as LanePlan;

function frame(bars: [number, number, number][], shift: number): Float32Array {
  const c = new Float32Array(nKeys * nBins);
  for (const [k, a, b] of bars) for (let r = Math.max(0, a - shift); r < Math.min(nBins, b - shift); r++) c[k * nBins + r] = 1;
  return c;
}

function lanes(prev: Float32Array, cur: Float32Array, pred: number): number {
  const cells = new Int32Array(nKeys * nBins);
  const n = edgeCells(prev, plan, 0, nBins, cells);
  return continuingLanes(prev, cur, plan, 0, nBins, pred, cells, n);
}

describe('continuingLanes', () => {
  const bars: [number, number, number][] = [
    [0, 30, 50],
    [1, 60, 90],
    [2, 20, 40],
    [2, 70, 85],
  ];

  it('counts the lanes whose bars moved as predicted', () => {
    expect(lanes(frame(bars, 0), frame(bars, 6), 6)).toBe(3);
    expect(lanes(frame(bars, 0), frame(bars, 6.5 | 0), 6.4)).toBe(3);
  });

  it('ignores lanes spoilt by text and finds none after a jump', () => {
    const prev = frame([...bars, [5, 10, 14], [6, 10, 14], [7, 10, 14]], 0);
    const cur = frame(bars, 6);
    expect(lanes(prev, cur, 6)).toBe(3);
    const jumped = frame([
      [0, 5, 12],
      [1, 95, 110],
      [2, 50, 58],
    ], 0);
    expect(lanes(frame(bars, 0), jumped, 6)).toBe(0);
  });

  it('does not count bars that stood still', () => {
    expect(lanes(frame(bars, 0), frame(bars, 0), 6)).toBe(0);
  });
});
