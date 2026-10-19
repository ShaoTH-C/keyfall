// fixture written by tools/ml/hands/make_fixture.py

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { FEATURES, createHandPrior, handFeatures, loadHandsModel, predictHands, type HandNote, type HandPrior, type HandsModel } from '../../../../../src/core/notation/pitch/ml/hands.ts';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '../../../../..');

interface Variant {
  notes: [number, number, number][];
  feat: number[][];
  prob: number[];
  tol?: number;
}

interface Fixture extends Variant {
  piece: string;
  hand: number[];
  perf?: Variant;
}

const toNotes = (v: Variant): HandNote[] => v.notes.map(([pitch, onset, offset]) => ({ pitch, onset, offset }));

function maxFeatureDiff(v: Variant): number {
  const notes = toNotes(v);
  const f = handFeatures(notes, v.tol ?? 0);
  let max = 0;
  for (let i = 0; i < notes.length; i++) {
    const row = v.feat[f.order[i]];
    for (let k = 0; k < FEATURES; k++) max = Math.max(max, Math.abs(f.feat[i * FEATURES + k] - row[k]));
  }
  return max;
}

const maxAbs = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  let m = 0;
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i]));
  return m;
};

describe('hands-v1 under onnxruntime-web', () => {
  let fx: Fixture;
  let model: HandsModel;
  let prior: HandPrior;

  beforeAll(async () => {
    fx = JSON.parse(readFileSync(join(here, 'fixtures/hands-parity.json'), 'utf8')) as Fixture;
    const dist = dirname(createRequire(import.meta.url).resolve('onnxruntime-web/wasm'));
    const src = { modelUrl: '', wasmBase: pathToFileURL(join(dist, '/')).href, modelBytes: readFileSync(join(root, 'public/vendor/keyfall-ml/hands-v1.onnx')), threads: 1 };
    model = await loadHandsModel(src);
    prior = await createHandPrior(src);
  });

  it('computes the features of features.py', () => {
    expect(maxFeatureDiff(fx)).toBeLessThan(1e-5);
    if (fx.perf) expect(maxFeatureDiff(fx.perf)).toBeLessThan(1e-5);
  });

  it('matches the PyTorch probabilities and labels the fixture piece', async () => {
    const notes = toNotes(fx);
    const prob = await predictHands(model, notes);
    expect(prob.length).toBe(notes.length);
    expect(maxAbs(prob, fx.prob)).toBeLessThan(1e-3);
    let correct = 0;
    for (let i = 0; i < notes.length; i++) if (prob[i] >= 0.5 === (fx.hand[i] === 1)) correct++;
    expect(correct / notes.length).toBeGreaterThanOrEqual(0.95);
    const again = await prior(notes);
    expect(maxAbs(again, prob)).toBe(0);
  });

  it('handles performance timing with a chord tolerance', async () => {
    if (!fx.perf) return;
    const prob = await predictHands(model, toNotes(fx.perf), { chordTolerance: fx.perf.tol });
    expect(maxAbs(prob, fx.perf.prob)).toBeLessThan(1e-3);
  });

  it('stitches chunks within tolerance and runs 3,000 notes', async () => {
    const base = toNotes(fx);
    const span = Math.max(...base.map((n) => n.offset)) + 960;
    const long: HandNote[] = [];
    for (let r = 0; long.length < 9000; r++) for (const n of base) long.push({ pitch: n.pitch, onset: n.onset + r * span, offset: n.offset + r * span });
    const whole = await predictHands(model, long, { chunk: long.length });
    const chunked = await predictHands(model, long, { chunk: 2048 });
    const diff = maxAbs(whole, chunked);
    expect(diff).toBeLessThan(0.05);
    const three = long.slice(0, 3000);
    const t0 = performance.now();
    await predictHands(model, three);
    const ms = performance.now() - t0;
    console.log(`hands-v1: ${three.length} notes in ${ms.toFixed(0)} ms (features + wasm), chunk stitch max diff ${diff.toExponential(2)}`);
    expect(prob0(whole)).toBe(true);
  });
});

const prob0 = (p: Float32Array) => p.every((v) => v >= 0 && v <= 1);
