import { describe, expect, it } from 'vitest';
import type { Calibration } from '../../../../src/core/contracts.ts';
import type { RollImage } from '../../../../src/core/vision/types.ts';
import { rollStats } from '../../../../src/core/vision/ml/features.ts';
import { buildFromSegments, decodeSegments, keyEdges, seamCheck } from '../../../../src/core/vision/ml/mask-notes.ts';

const gauss = (i: number, u: number) => Math.exp(-((i + 0.5 - u) ** 2) / 2);

function maps(n: number, K: number, notes: { k: number; a: number; b: number; peak?: number }[]): Float32Array {
  const p = new Float32Array(3 * n * K);
  for (const { k, a, b, peak = 1 } of notes) {
    for (let i = 0; i < n; i++) {
      const cov = Math.max(0, Math.min(i + 1, b) - Math.max(i, a));
      p[i * K + k] = Math.min(1, p[i * K + k] + cov);
      p[(n + i) * K + k] = Math.max(p[(n + i) * K + k], peak * gauss(i, a));
      p[(2 * n + i) * K + k] = Math.max(p[(2 * n + i) * K + k], gauss(i, b));
    }
  }
  return p;
}

describe('decodeSegments', () => {
  it('finds notes, splits a zero-gap re-strike and keeps sub-bin edges', () => {
    const n = 100;
    const p = maps(n, 2, [
      { k: 0, a: 10.3, b: 30 },
      { k: 0, a: 40, b: 55.5 },
      { k: 0, a: 55.5, b: 70.2 },
      { k: 1, a: 20, b: 21.5 },
    ]);
    const segs = decodeSegments(p, n, 2);
    expect(segs.map((s) => s.key)).toEqual([0, 0, 0, 1]);
    const [a, b, c, d] = segs;
    expect(a.start).toBeCloseTo(10.3, 1);
    expect(a.end).toBeCloseTo(30, 1);
    expect(b.start).toBeCloseTo(40, 1);
    expect(b.end).toBeCloseTo(55.5, 1);
    expect(c.start).toBeCloseTo(55.5, 1);
    expect(c.restrike).toBe(true);
    expect(c.end).toBeCloseTo(70.2, 1);
    expect(d.start).toBeCloseTo(20, 1);
  });

  it('bridges a short dropout without an onset and drops weak flicker', () => {
    const n = 80;
    const p = maps(n, 1, [{ k: 0, a: 5, b: 40 }]);
    p[20] = 0.2;
    p[60] = 0.9;
    const segs = decodeSegments(p, n, 1);
    expect(segs.length).toBe(1);
    expect(segs[0].start).toBeCloseTo(5, 1);
    expect(segs[0].end).toBeCloseTo(40, 1);
  });

  it('continues a note across a longer dropout when the next run has no onset', () => {
    const n = 80;
    const p = maps(n, 1, [{ k: 0, a: 5, b: 60 }]);
    for (let i = 40; i < 46; i++) p[i] = 0.1;
    const segs = decodeSegments(p, n, 1);
    expect(segs.length).toBe(1);
    expect(segs[0].start).toBeCloseTo(5, 1);
    expect(segs[0].end).toBeCloseTo(60, 0);
  });

  it('does not split a held note where the key light only comes back after a gap', () => {
    const n = 60;
    const p = maps(n, 1, [{ k: 0, a: 5, b: 50 }]);
    for (let i = 26; i < 31; i++) p[n + i] = Math.max(p[n + i], 0.75 * gauss(i, 28));
    const img: RollImage = { nKeys: 1, bins: 2 * n, t0: 0, dt: 0.01, lab: new Float32Array(2 * n * 3), observed: new Float32Array(2 * n).fill(1), keyLab: new Float32Array(2 * n * 3), laneOccluded: new Uint8Array(1) };
    for (let i = 0; i < 56; i++) img.keyLab[i * 3] = NaN;
    expect(decodeSegments(p, n, 1).length).toBe(2);
    expect(decodeSegments(p, n, 1, keyEdges(img, n, 2)).length).toBe(1);
  });

  it('splits a held note only where the roll shows a seam, unless the onset is very confident', () => {
    const n = 60;
    const p = maps(n, 1, [{ k: 0, a: 5, b: 50 }]);
    for (let i = 26; i < 31; i++) p[n + i] = Math.max(p[n + i], 0.75 * gauss(i, 28));
    const img: RollImage = { nKeys: 1, bins: 2 * n, t0: 0, dt: 0.01, lab: new Float32Array(2 * n * 3), observed: new Float32Array(2 * n).fill(1), keyLab: new Float32Array(2 * n * 3), laneOccluded: new Uint8Array(1) };
    for (let i = 0; i < 2 * n; i++) {
      img.lab[i * 3] = 0.97;
      img.keyLab[i * 3] = 0.75;
    }
    expect(decodeSegments(p, n, 1, undefined, seamCheck(img, 2)).length).toBe(1);
    img.lab[56 * 3] = 0.95;
    expect(decodeSegments(p, n, 1, undefined, seamCheck(img, 2)).length).toBe(2);
    img.lab[56 * 3] = 0.97;
    p[n + 28] = 0.95;
    expect(decodeSegments(p, n, 1, undefined, seamCheck(img, 2)).length).toBe(2);
  });

  it('flags runs touching the ends of the roll as clipped', () => {
    const n = 40;
    const p = new Float32Array(3 * n);
    for (let i = 0; i < 10; i++) p[i] = 1;
    for (let i = 30; i < 40; i++) p[i] = 1;
    p[n + 30] = 0.9;
    const segs = decodeSegments(p, n, 1);
    expect(segs.length).toBe(2);
    expect(segs[0].clippedStart).toBe(true);
    expect(segs[0].start).toBe(0);
    expect(segs[1].clippedEnd).toBe(true);
    expect(segs[1].end).toBe(40);
  });
});

describe('buildFromSegments', () => {
  it('turns segments into timed notes with hands from two bar colours', () => {
    const K = 2;
    const n = 100;
    const bins = 2 * n;
    const lab = new Float32Array(bins * K * 3);
    const keyLab = new Float32Array(bins * K * 3);
    const observed = new Float32Array(bins * K).fill(1);
    const notes: { k: number; a: number; b: number }[] = [];
    for (let j = 0; j < 12; j++) notes.push({ k: 0, a: 2 + j * 8, b: 5 + j * 8 }, { k: 1, a: 3 + j * 8, b: 6 + j * 8 });
    for (let i = 0; i < bins; i++) {
      for (let k = 0; k < K; k++) {
        const s = i * K + k;
        const on = notes.some((x) => x.k === k && i >= 2 * x.a && i < 2 * x.b);
        lab.set(on ? (k === 0 ? [0.75, 0.15, 0.1] : [0.7, -0.05, -0.15]) : [0.1, 0, 0], s * 3);
        keyLab.set(on ? (k === 0 ? [0.8, 0.12, 0.1] : [0.7, -0.05, -0.12]) : [0.95, 0, 0], s * 3);
      }
    }
    const img: RollImage = { nKeys: K, bins, t0: 2, dt: 0.01, lab, observed, keyLab, laneOccluded: new Uint8Array(K) };
    const cal = { keys: [{ midi: 48, black: false }, { midi: 72, black: false }] } as unknown as Calibration;
    const p = maps(n, K, notes);
    const out = buildFromSegments(decodeSegments(p, n, K), p, n, img, rollStats(img), cal, 0.02);
    expect(out.notes.length).toBe(24);
    const first = out.notes[0];
    expect(first.pitch).toBe(48);
    expect(first.onset).toBeCloseTo(2 + 2 * 0.02, 2);
    expect(first.offset).toBeCloseTo(2 + 5 * 0.02, 2);
    expect(first.evidence).toEqual({ bar: true, keys: true, audio: false });
    expect(out.colorScheme).toBe('hands');
    expect(out.notes.filter((x) => x.pitch === 48).every((x) => x.hand === 'L')).toBe(true);
    expect(out.notes.filter((x) => x.pitch === 72).every((x) => x.hand === 'R')).toBe(true);
  });
});
