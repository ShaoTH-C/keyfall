import type { Calibration } from '../keyboard.ts';
import type { LiveKeyTracker } from '../types.ts';
import { idleColours } from './keylight.ts';

export const LIVE = {
  tOn: 0.1,
  offRatio: 0.6,
  warmSamples: 48,
  sampleEvery: 4,
  adapt: 0.02,
  eventKeys: 12,
  eventFraction: 0.3,
  priorDist: 0.05,
  litChroma: 0.05,
};

function typeMedians(lab: Float32Array, black: boolean[], out: Float32Array): void {
  for (const type of [false, true]) {
    for (let c = 0; c < 3; c++) {
      const v: number[] = [];
      for (let k = 0; k < black.length; k++) if (black[k] === type && Number.isFinite(lab[k * 3 + c])) v.push(lab[k * 3 + c]);
      v.sort((a, b) => a - b);
      const m = v.length ? v[v.length >> 1] : NaN;
      for (let k = 0; k < black.length; k++) if (black[k] === type) out[k * 3 + c] = m;
    }
  }
}

export function liveKeyTracker(calibration: Calibration): LiveKeyTracker {
  const n = calibration.keys.length;
  const black = calibration.keys.map((k) => k.black);
  const idle = new Float32Array(n * 3);
  const ref = new Float32Array(n * 3);
  const samples: Float32Array[] = [];
  const lit = new Uint8Array(n);
  const d = new Float32Array(n);
  const tOff = LIVE.tOn * LIVE.offRatio;
  const eventLimit = Math.max(LIVE.eventKeys, Math.ceil(LIVE.eventFraction * n));
  let learned = false;
  let frames = 0;
  return {
    update(lab, invalid) {
      if (invalid || lab.length < n * 3) return lit.slice();
      if (!learned) {
        if (frames++ % LIVE.sampleEvery === 0) samples.push(lab.slice(0, n * 3));
        if (samples.length >= LIVE.warmSamples) {
          const m = samples.length;
          const all = new Float32Array(m * n * 3);
          samples.forEach((s, i) => all.set(s, i * n * 3));
          idle.set(idleColours({ nKeys: n, n: m, times: new Float64Array(m), lab: all, invalid: new Uint8Array(m) }, new Uint8Array(m).fill(1), black));
          typeMedians(idle, black, ref);
          for (let k = 0; k < n; k++) {
            const o = k * 3;
            const far = Math.hypot(idle[o] - ref[o], idle[o + 1] - ref[o + 1], idle[o + 2] - ref[o + 2]) > LIVE.priorDist;
            const unseen = !Number.isFinite(idle[o]);
            if (unseen || (far && Math.hypot(idle[o + 1], idle[o + 2]) >= LIVE.litChroma)) idle.set(ref.subarray(o, o + 3), o);
          }
          samples.length = 0;
          learned = true;
        }
      }
      if (learned) ref.set(idle);
      else typeMedians(lab, black, ref);
      let count = 0;
      for (let k = 0; k < n; k++) {
        const o = k * 3;
        d[k] = Math.hypot(lab[o] - ref[o], lab[o + 1] - ref[o + 1], lab[o + 2] - ref[o + 2]);
        if (d[k] > LIVE.tOn) count++;
      }
      if (count >= eventLimit) return lit.slice();
      for (let k = 0; k < n; k++) {
        lit[k] = lit[k] ? (d[k] >= tOff ? 1 : 0) : d[k] > LIVE.tOn ? 1 : 0;
        if (learned && d[k] < 0.5 * tOff) {
          const o = k * 3;
          for (let c = 0; c < 3; c++) idle[o + c] += LIVE.adapt * (lab[o + c] - idle[o + c]);
        }
      }
      return lit.slice();
    },
  };
}
