import type { RollImage } from '../types.ts';
import { CHANNELS, OUT_STRIDE, chunkFeatures, type RollStats } from './features.ts';

export interface RollModel {
  // (1, CHANNELS, len, kPad) in, (3, len / OUT_STRIDE, kPad) out, len % 8 == 0, kPad % 4 == 0
  run(x: Float32Array, len: number, kPad: number): Promise<Float32Array>;
}

export interface ModelSource {
  modelUrl: string;
  // ends with '/', '' = the bundler's copy
  wasmBase: string;
  modelBytes?: Uint8Array;
  // 1 unless the page is cross-origin isolated
  threads?: number;
}

export async function loadModel(src: ModelSource): Promise<RollModel> {
  const ort = await import('onnxruntime-web/wasm');
  if (src.wasmBase) ort.env.wasm.wasmPaths = src.wasmBase;
  const isolated = (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated === true;
  ort.env.wasm.numThreads = src.threads ?? (isolated ? Math.min(4, globalThis.navigator?.hardwareConcurrency ?? 1) : 1);
  const bytes = src.modelBytes ?? new Uint8Array(await (await fetch(src.modelUrl)).arrayBuffer());
  const session = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
  return {
    async run(x, len, kPad) {
      const out = await session.run({ x: new ort.Tensor('float32', x, [1, CHANNELS, len, kPad]) });
      const y = out[session.outputNames[0]];
      const data = (y.data as Float32Array).slice();
      y.dispose();
      return data;
    },
  };
}

const ceil = (v: number, m: number) => Math.ceil(v / m) * m;

export async function predictRoll(model: RollModel, img: RollImage, stats: RollStats, black: ArrayLike<number>, chunk = 2048, ctx = 64): Promise<{ prob: Float32Array; n: number }> {
  const K = img.nKeys;
  const kPad = ceil(K, 4);
  const n = Math.ceil(img.bins / OUT_STRIDE);
  const prob = new Float32Array(3 * n * K);
  const step = ceil(chunk, 8);
  for (let s = 0; s < img.bins; s += step) {
    const len = Math.min(step, ceil(img.bins - s, 8));
    const total = len + 2 * ctx;
    const x = chunkFeatures(img, stats, black, s - ctx, total, kPad);
    const y = await model.run(x, total, kPad);
    const to = total / OUT_STRIDE;
    const skip = ctx / OUT_STRIDE;
    const o0 = s / OUT_STRIDE;
    const m = Math.min(len / OUT_STRIDE, n - o0);
    for (let c = 0; c < 3; c++) {
      for (let t = 0; t < m; t++) {
        const src = (c * to + skip + t) * kPad;
        const dst = (c * n + o0 + t) * K;
        for (let k = 0; k < K; k++) prob[dst + k] = 1 / (1 + Math.exp(-y[src + k]));
      }
    }
  }
  return { prob, n };
}
