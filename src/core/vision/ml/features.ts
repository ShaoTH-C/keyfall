// mirrors `features` in tools/ml/rollnet.py, any change here needs a retrain

import type { RollImage } from '../types.ts';

export const BIN_SEC = 0.01;
export const OUT_STRIDE = 2;
export const CHANNELS = 13;
const MEDIAN_SAMPLES = 4096;
const S = [1, 3, 3];

export function resampleRoll(img: RollImage, dt = BIN_SEC): RollImage {
  if (Math.abs(img.dt - dt) < 1e-9) return img;
  const K = img.nKeys;
  const bins = Math.max(1, Math.round((img.bins * img.dt) / dt));
  const lab = new Float32Array(bins * K * 3).fill(NaN);
  const keyLab = new Float32Array(bins * K * 3).fill(NaN);
  const observed = new Float32Array(bins * K);
  if (img.dt > dt) {
    for (let j = 0; j < bins; j++) {
      const pos = Math.min(img.bins - 1, Math.max(0, ((j + 0.5) * dt) / img.dt - 0.5));
      const i0 = Math.floor(pos);
      const i1 = Math.min(img.bins - 1, i0 + 1);
      const f = pos - i0;
      const near = f < 0.5 ? i0 : i1;
      for (let k = 0; k < K; k++) {
        const a = i0 * K + k;
        const b = i1 * K + k;
        const o = j * K + k;
        const oa = img.observed[a] > 0 && Number.isFinite(img.lab[a * 3]);
        const ob = img.observed[b] > 0 && Number.isFinite(img.lab[b * 3]);
        if (oa && ob) {
          for (let c = 0; c < 3; c++) lab[o * 3 + c] = img.lab[a * 3 + c] * (1 - f) + img.lab[b * 3 + c] * f;
          observed[o] = img.observed[a] * (1 - f) + img.observed[b] * f;
        } else if (oa || ob) {
          const s = oa ? a : b;
          for (let c = 0; c < 3; c++) lab[o * 3 + c] = img.lab[s * 3 + c];
          observed[o] = img.observed[s] * (oa ? 1 - f : f);
        }
        const n = near * K + k;
        for (let c = 0; c < 3; c++) keyLab[o * 3 + c] = img.keyLab[n * 3 + c];
      }
    }
  } else {
    const r = dt / img.dt;
    for (let j = 0; j < bins; j++) {
      const lo = j * r;
      const hi = Math.min(img.bins, (j + 1) * r);
      for (let k = 0; k < K; k++) {
        let wo = 0;
        let wk = 0;
        let l0 = 0, l1 = 0, l2 = 0, q0 = 0, q1 = 0, q2 = 0;
        for (let i = Math.floor(lo); i < hi; i++) {
          const ov = Math.min(hi, i + 1) - Math.max(lo, i);
          if (ov <= 0) continue;
          const s = i * K + k;
          const ob = img.observed[s];
          if (ob > 0 && Number.isFinite(img.lab[s * 3])) {
            const x = ov * ob;
            wo += x;
            l0 += x * img.lab[s * 3];
            l1 += x * img.lab[s * 3 + 1];
            l2 += x * img.lab[s * 3 + 2];
          }
          if (Number.isFinite(img.keyLab[s * 3])) {
            wk += ov;
            q0 += ov * img.keyLab[s * 3];
            q1 += ov * img.keyLab[s * 3 + 1];
            q2 += ov * img.keyLab[s * 3 + 2];
          }
        }
        const o = j * K + k;
        if (wo > 0) {
          lab[o * 3] = l0 / wo;
          lab[o * 3 + 1] = l1 / wo;
          lab[o * 3 + 2] = l2 / wo;
          observed[o] = wo / r;
        }
        if (wk > 0) {
          keyLab[o * 3] = q0 / wk;
          keyLab[o * 3 + 1] = q1 / wk;
          keyLab[o * 3 + 2] = q2 / wk;
        }
      }
    }
  }
  return { nKeys: K, bins, t0: img.t0, dt, lab, observed, keyLab, laneOccluded: img.laneOccluded };
}

export interface RollStats {
  bg: Float32Array;
  idle: Float32Array;
}

function lowerMedian(v: Float32Array, n: number): number {
  const s = v.subarray(0, n).sort();
  return s[(n - 1) >> 1];
}

export function rollStats(img: RollImage): RollStats {
  const K = img.nKeys;
  const step = Math.max(1, Math.floor(img.bins / MEDIAN_SAMPLES));
  const bg = new Float32Array(K * 3);
  const idle = new Float32Array(K * 3);
  const cap = Math.ceil(img.bins / step);
  const a = new Float32Array(cap);
  const b = new Float32Array(cap);
  for (let k = 0; k < K; k++) {
    for (let c = 0; c < 3; c++) {
      let na = 0;
      let nb = 0;
      for (let i = 0; i < img.bins; i += step) {
        const s = i * K + k;
        if (img.observed[s] > 0 && Number.isFinite(img.lab[s * 3])) a[na++] = img.lab[s * 3 + c];
        if (Number.isFinite(img.keyLab[s * 3])) b[nb++] = img.keyLab[s * 3 + c];
      }
      bg[k * 3 + c] = na ? lowerMedian(a, na) : 0;
      idle[k * 3 + c] = nb ? lowerMedian(b, nb) : 0;
    }
  }
  return { bg, idle };
}

export function chunkFeatures(img: RollImage, stats: RollStats, black: ArrayLike<number>, start: number, len: number, kPad: number): Float32Array {
  const K = img.nKeys;
  const plane = len * kPad;
  const x = new Float32Array(CHANNELS * plane);
  const occl = img.laneOccluded;
  for (let t = 0; t < len; t++) {
    const i = start + t;
    for (let k = 0; k < K; k++) {
      const p = t * kPad + k;
      x[11 * plane + p] = black[k];
      x[12 * plane + p] = occl[k];
    }
    if (i < 0 || i >= img.bins) continue;
    for (let k = 0; k < K; k++) {
      const s = i * K + k;
      const p = t * kPad + k;
      const L = img.lab[s * 3];
      if (img.observed[s] > 0 && Number.isFinite(L)) {
        for (let c = 0; c < 3; c++) x[c * plane + p] = (img.lab[s * 3 + c] - stats.bg[k * 3 + c]) * S[c];
        x[6 * plane + p] = Math.min(1, Math.max(0, img.observed[s]));
        x[8 * plane + p] = L - 0.5;
        x[9 * plane + p] = img.lab[s * 3 + 1] * 3;
        x[10 * plane + p] = img.lab[s * 3 + 2] * 3;
      }
      if (Number.isFinite(img.keyLab[s * 3])) {
        for (let c = 0; c < 3; c++) x[(3 + c) * plane + p] = (img.keyLab[s * 3 + c] - stats.idle[k * 3 + c]) * S[c];
        x[7 * plane + p] = 1;
      }
    }
  }
  return x;
}
