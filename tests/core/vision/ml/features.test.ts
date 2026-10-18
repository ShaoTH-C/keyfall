import { describe, expect, it } from 'vitest';
import type { RollImage } from '../../../../src/core/vision/types.ts';
import { CHANNELS, chunkFeatures, resampleRoll, rollStats } from '../../../../src/core/vision/ml/features.ts';

function roll(bins: number, nKeys: number, dt: number, fill: (i: number, k: number) => [number, number, number] | null, obs = 1): RollImage {
  const lab = new Float32Array(bins * nKeys * 3).fill(NaN);
  const keyLab = new Float32Array(bins * nKeys * 3).fill(NaN);
  const observed = new Float32Array(bins * nKeys);
  for (let i = 0; i < bins; i++)
    for (let k = 0; k < nKeys; k++) {
      const c = fill(i, k);
      const s = i * nKeys + k;
      if (c) {
        lab.set(c, s * 3);
        observed[s] = obs;
      }
      keyLab.set([0.9, 0, 0], s * 3);
    }
  return { nKeys, bins, t0: 1, dt, lab, observed, keyLab, laneOccluded: new Uint8Array(nKeys) };
}

describe('resampleRoll', () => {
  it('keeps a roll already on 10 ms bins', () => {
    const r = roll(4, 2, 0.01, () => [0.5, 0, 0]);
    expect(resampleRoll(r)).toBe(r);
  });

  it('averages finer bins, weighting by observation and skipping unobserved ones', () => {
    const r = roll(4, 1, 0.005, (i) => (i === 1 ? null : [i * 0.1, 0, 0]));
    const out = resampleRoll(r);
    expect(out.bins).toBe(2);
    expect(out.dt).toBe(0.01);
    expect(out.lab[0]).toBeCloseTo(0, 6);
    expect(out.observed[0]).toBeCloseTo(0.5, 6);
    expect(out.lab[3]).toBeCloseTo(0.25, 6);
    expect(out.observed[1]).toBeCloseTo(1, 6);
    expect(out.t0).toBe(1);
  });

  it('interpolates between the centres of coarser bins and clamps at the ends', () => {
    const r = roll(2, 1, 0.02, (i) => [i, 0, 0]);
    const out = resampleRoll(r);
    expect(out.bins).toBe(4);
    expect(Array.from(out.lab.filter((_, j) => j % 3 === 0)).map((v) => +v.toFixed(3))).toEqual([0, 0.25, 0.75, 1]);
  });
});

describe('rollStats and chunkFeatures', () => {
  it('takes the lower median of the observed bins per key', () => {
    const vals = [0.3, 0.1, NaN, 0.2, 0.4];
    const r = roll(5, 1, 0.01, (i) => (Number.isNaN(vals[i]) ? null : [vals[i], 0.01 * i, 0]));
    const s = rollStats(r);
    expect(s.bg[0]).toBeCloseTo(0.2, 6);
    expect(s.idle[0]).toBeCloseTo(0.9, 6);
  });

  it('writes the 13 channels in NCHW order with padding keys and bins left unobserved', () => {
    const r = roll(3, 3, 0.01, (_i, k) => (k === 1 ? [0.8, 0.1, -0.05] : [0.2, 0, 0]));
    r.laneOccluded[2] = 1;
    const stats = rollStats(r);
    const black = [0, 1, 0];
    const len = 8;
    const kPad = 4;
    const x = chunkFeatures(r, stats, black, -2, len, kPad);
    expect(x.length).toBe(CHANNELS * len * kPad);
    const at = (c: number, t: number, k: number) => x[(c * len + t) * kPad + k];
    expect(at(0, 2, 1)).toBeCloseTo(0, 6);
    expect(at(8, 2, 1)).toBeCloseTo(0.3, 6);
    expect(at(9, 2, 1)).toBeCloseTo(0.3, 6);
    expect(at(10, 2, 1)).toBeCloseTo(-0.15, 6);
    expect(at(6, 2, 0)).toBe(1);
    expect(at(7, 2, 0)).toBe(1);
    expect(at(11, 2, 1)).toBe(1);
    expect(at(12, 2, 2)).toBe(1);
    expect(at(6, 0, 1)).toBe(0);
    expect(at(11, 0, 1)).toBe(1);
    for (let c = 0; c < CHANNELS; c++) expect(at(c, 3, 3)).toBe(0);
  });
});
