import { describe, expect, it } from 'vitest';
import { Roll, type RollConfig } from '../../../../src/core/vision/signal/roll.ts';

const nKeys = 5;
const nBins = 200;
const v = 200;
const cfg: RollConfig = { nKeys, nBins, hb: 1, binSec: 1 / v, dir: 1, r0: 10, r1: 190, off: 0, matrix: 'bt709', t: 100, w: 25 };
const ramp = (d: number) => Math.min(1, Math.max(0, (d - cfg.t + cfg.w) / (2 * cfg.w)));

// onset, offset, distance at row r
type Lane = [number, number, (r: number) => number][];

function run(lanes: Lane[]): { key: number; onset: number; offset: number; junctionBefore: boolean; dips?: { t: number; depth: number; obs: number }[] }[] {
  const roll = new Roll(cfg, v);
  const f = { Y: new Uint8Array(nKeys * nBins), U: new Uint8Array(nKeys * nBins).fill(128), V: new Uint8Array(nKeys * nBins).fill(128) };
  const D = new Float32Array(nKeys * nBins);
  const cov = new Float32Array(nKeys * nBins);
  for (let i = 0; i < 4 * 30; i++) {
    const tau = i / 30;
    for (let k = 0; k < nKeys; k++) {
      for (let r = 0; r < nBins; r++) {
        const at = tau + (r + 0.5) / v;
        const bar = (lanes[k] ?? []).find(([a, b]) => at >= a && at < b);
        const d = bar ? bar[2](r) : 5;
        D[k * nBins + r] = d;
        cov[k * nBins + r] = ramp(d);
      }
    }
    roll.accumulate(f, cov, D, tau, v);
    roll.finalize(tau, v);
  }
  roll.flush();
  return roll.bars.map((b) => ({ key: b.key, onset: b.onset, offset: b.offset, junctionBefore: b.junctionBefore, dips: b.dips }));
}

describe('roll occupancy', () => {
  it('finds a translucent bar whose cells straddle the coverage ramp', () => {
    const bars = run([[], [], [[2, 2.5, (r) => (r % 3 ? 60 : 120)]]]);
    expect(bars.length).toBe(1);
    expect(bars[0].key).toBe(2);
    expect(Math.abs(bars[0].onset - 2)).toBeLessThan(0.02);
    expect(Math.abs(bars[0].offset - 2.5)).toBeLessThan(0.02);
  });

  it('does not turn a neighbour bar glow into a bar', () => {
    const bars = run([[], [], [[2, 2.5, () => 200]], [[2, 2.5, () => 90]]]);
    expect(bars.map((b) => b.key)).toEqual([2]);
  });

  it('keeps both bars of a dyad', () => {
    const bars = run([[], [], [[2, 2.5, () => 200]], [[2, 2.5, (r) => (r % 3 ? 150 : 210)]]]);
    expect(bars.map((b) => b.key).sort()).toEqual([2, 3]);
  });
});

describe('seams and dips', () => {
  it('records a shallow hollow as a dip on one whole bar', () => {
    const bars = run([[], [], [[2.24, 2.26, () => 170], [2, 2.5, () => 200]]]);
    expect(bars.length).toBe(1);
    expect(bars[0].junctionBefore).toBe(false);
    const dips = bars[0].dips ?? [];
    expect(dips.length).toBe(1);
    expect(Math.abs(dips[0].t - 2.25)).toBeLessThan(0.02);
    expect(dips[0].depth).toBeGreaterThan(0.75);
    expect(dips[0].depth).toBeLessThan(0.92);
    expect(dips[0].obs).toBeGreaterThan(1);
  });

  it('splits at a deep hollow (a seam) and records no dip there', () => {
    const bars = run([[], [], [[2.24, 2.26, () => 120], [2, 2.5, () => 200]]]);
    expect(bars.length).toBe(2);
    expect(bars[1].junctionBefore).toBe(true);
    expect(Math.abs(bars[1].onset - 2.25)).toBeLessThan(0.02);
    expect(bars.every((b) => !b.dips)).toBe(true);
  });

  it('leaves a clean bar without dips', () => {
    const bars = run([[], [], [[2, 2.5, () => 200]]]);
    expect(bars.length).toBe(1);
    expect(bars[0].dips).toBeUndefined();
  });

  it('records a deep hollow too wide for a seam as a dip', () => {
    const bars = run([[], [], [[2.2, 2.35, () => 120], [2, 2.5, () => 200]]]);
    expect(bars.length).toBe(1);
    const dips = bars[0].dips ?? [];
    expect(dips.length).toBeGreaterThanOrEqual(1);
    expect(Math.min(...dips.map((d) => d.depth))).toBeLessThan(0.75);
    expect(dips.some((d) => d.t > 2.2 && d.t < 2.35)).toBe(true);
  });
});
