// logits stored by tools/ml/make_fixture.py

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Calibration } from '../../../../src/core/contracts.ts';
import type { RollImage } from '../../../../src/core/vision/types.ts';
import { BIN_SEC, OUT_STRIDE, loadModel, predictRoll, resampleRoll, rollStats, segmentRoll, type RollModel } from '../../../../src/core/vision/ml/index.ts';
import { chunkFeatures } from '../../../../src/core/vision/ml/features.ts';
import { matchNotes } from '../../../../tools/eval/metrics.ts';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '../../../..');

function half(h: number): number {
  const s = h & 0x8000 ? -1 : 1;
  const e = (h >> 10) & 0x1f;
  const m = h & 0x3ff;
  if (e === 0) return s * m * 2 ** -24;
  if (e === 31) return m ? NaN : s * Infinity;
  return s * (1 + m / 1024) * 2 ** (e - 15);
}

interface Fixture {
  image: RollImage;
  calibration: Calibration;
  truth: { pitch: number; onset: number; offset: number }[];
  logits: Float32Array;
  shape: number[];
}

function readFixture(): Fixture {
  const b = readFileSync(join(here, 'fixtures/parity.bin'));
  expect(b.subarray(0, 4).toString('latin1')).toBe('KFML');
  const hl = b.readUInt32LE(4);
  const h = JSON.parse(b.subarray(8, 8 + hl).toString('utf8'));
  let o = 8 + hl;
  const f16 = (n: number) => {
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) out[i] = half(b.readUInt16LE(o + 2 * i));
    o += 2 * n;
    return out;
  };
  const { bins, K } = h;
  const lab = f16(bins * K * 3);
  const keyLab = f16(bins * K * 3);
  const observed = f16(bins * K);
  const laneOccluded = new Uint8Array(b.subarray(o, o + K));
  o += K;
  const n = h.logits.reduce((x: number, y: number) => x * y, 1);
  const logits = new Float32Array(n);
  for (let i = 0; i < n; i++) logits[i] = b.readFloatLE(o + 4 * i);
  const keys = (h.black as number[]).map((bk, i) => ({ midi: h.lowest + i, black: !!bk }));
  return {
    image: { nKeys: K, bins, t0: h.t0, dt: h.dt, lab, observed, keyLab, laneOccluded },
    calibration: { keys } as unknown as Calibration,
    truth: (h.truth as number[][]).map(([pitch, onset, offset]) => ({ pitch, onset, offset })),
    logits,
    shape: h.logits,
  };
}

describe('roll-seg-v1 under onnxruntime-web', () => {
  let model: RollModel;
  let fx: Fixture;

  beforeAll(async () => {
    fx = readFixture();
    const dist = dirname(createRequire(import.meta.url).resolve('onnxruntime-web/wasm'));
    model = await loadModel({ modelUrl: '', wasmBase: pathToFileURL(join(dist, '/')).href, modelBytes: readFileSync(join(root, 'public/vendor/keyfall-ml/roll-seg-v1.onnx')), threads: 1 });
  });

  it('matches the PyTorch logits through resampling, features and chunking', async () => {
    const img = resampleRoll(fx.image, BIN_SEC);
    expect(img.bins).toBe(Math.round((fx.image.bins * fx.image.dt) / BIN_SEC));
    const stats = rollStats(img);
    const black = fx.calibration.keys.map((k) => (k.black ? 1 : 0));
    const [, n, K] = fx.shape;
    const ctx = 64;
    const len = Math.ceil(img.bins / 8) * 8 + 2 * ctx;
    const kPad = Math.ceil(K / 4) * 4;
    const y = await model.run(chunkFeatures(img, stats, black, -ctx, len, kPad), len, kPad);
    const to = len / OUT_STRIDE;
    let maxAbs = 0;
    for (let c = 0; c < 3; c++)
      for (let t = 0; t < n; t++)
        for (let k = 0; k < K; k++) maxAbs = Math.max(maxAbs, Math.abs(y[(c * to + ctx / OUT_STRIDE + t) * kPad + k] - fx.logits[(c * n + t) * K + k]));
    expect(maxAbs).toBeLessThan(1e-3);
    const { prob, n: got } = await predictRoll(model, img, stats, black);
    expect(got).toBe(n);
    let maxP = 0;
    for (let i = 0; i < fx.logits.length; i++) maxP = Math.max(maxP, Math.abs(prob[i] - 1 / (1 + Math.exp(-fx.logits[i]))));
    expect(maxP).toBeLessThan(1e-4);
  });

  it('reproduces the truth notes of the fixture roll', async () => {
    const out = await segmentRoll(model, fx.image, fx.calibration);
    const m = matchNotes(fx.truth, out.notes);
    expect(m.f1).toBeGreaterThanOrEqual(0.95);
    expect(m.onsetErrMedianMs).toBeLessThan(10);
    expect(OUT_STRIDE * BIN_SEC).toBeCloseTo(0.02, 9);
  });
});
