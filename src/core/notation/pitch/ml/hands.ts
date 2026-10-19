// features mirror tools/ml/hands/features.py, keep both in step

import type { ModelSource } from '../../../vision/ml/runner.ts';

export type { ModelSource };

export interface HandNote {
  pitch: number;
  onset: number;
  offset: number;
}

export interface HandPriorOptions {
  chordTolerance?: number;
  chunk?: number;
}

export interface HandsModel {
  run(pitch: Int32Array, feat: Float32Array, n: number): Promise<Float32Array>;
}

export const FEATURES = 24;
const RUN = 16;
const BLACK = [0, 1, 0, 1, 0, 0, 1, 0, 1, 0, 1, 0];
const CHUNK = 4096;
const CTX = 256;

export interface HandFeatures {
  order: Int32Array;
  pitch: Int32Array;
  feat: Float32Array;
}

function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = xs.slice().sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

const clip = (v: number) => Math.max(-2, Math.min(2, v / 12));

export function handFeatures(notes: HandNote[], tol = 0): HandFeatures {
  const n = notes.length;
  const order = new Int32Array(Array.from({ length: n }, (_, i) => i).sort((a, b) => notes[a].onset - notes[b].onset || notes[a].pitch - notes[b].pitch || a - b));
  const p = new Float64Array(n);
  const on = new Float64Array(n);
  const du = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const x = notes[order[i]];
    p[i] = x.pitch;
    on[i] = x.onset;
    du[i] = Math.max(x.offset - x.onset, 0);
  }
  const gid = new Int32Array(n);
  const gstart: number[] = n ? [0] : [];
  for (let i = 1; i < n; i++) {
    if (on[i] - on[gstart[gstart.length - 1]] > tol) gstart.push(i);
    gid[i] = gstart.length - 1;
  }
  const G = gstart.length;
  const gend = (g: number) => (g + 1 < G ? gstart[g + 1] : n);
  const deltas: number[] = [];
  for (let g = 1; g < G; g++) {
    const d = on[gstart[g]] - on[gstart[g - 1]];
    if (d > 0) deltas.push(d);
  }
  const u = deltas.length ? median(deltas) : 1;
  const pm = median(Array.from(p));
  const gmin = new Float64Array(G);
  const gmax = new Float64Array(G);
  const gmean = new Float64Array(G);
  const gstop = new Float64Array(G);
  for (let g = 0; g < G; g++) {
    let lo = Infinity;
    let hi = -Infinity;
    let sum = 0;
    let stop = -Infinity;
    for (let i = gstart[g]; i < gend(g); i++) {
      lo = Math.min(lo, p[i]);
      hi = Math.max(hi, p[i]);
      sum += p[i];
      stop = Math.max(stop, on[i] + du[i]);
    }
    gmin[g] = lo;
    gmax[g] = hi;
    gmean[g] = sum / (gend(g) - gstart[g]);
    gstop[g] = stop;
  }
  const nearest = (g: number, x: number) => {
    let best = p[gstart[g]];
    let bd = Math.abs(best - x);
    let has = best === x;
    for (let i = gstart[g] + 1; i < gend(g); i++) {
      const d = Math.abs(p[i] - x);
      if (d < bd) {
        bd = d;
        best = p[i];
      }
      if (p[i] === x) has = true;
    }
    return { near: best, has };
  };
  const feat = new Float32Array(n * FEATURES);
  const window: number[] = [];
  for (let i = 0; i < n; i++) {
    const g = gid[i];
    const cnt = gend(g) - gstart[g];
    const rank = i - gstart[g];
    const o = i * FEATURES;
    feat[o] = (p[i] - 60) / 24;
    feat[o + 1] = BLACK[p[i] % 12];
    const dtp = g > 0 ? on[gstart[g]] - on[gstart[g - 1]] : 0;
    const dtn = g < G - 1 ? on[gstart[g + 1]] - on[gstart[g]] : 0;
    feat[o + 2] = Math.min(Math.log1p(dtp / u), 6) / 3;
    feat[o + 3] = Math.min(Math.log1p(dtn / u), 6) / 3;
    feat[o + 4] = Math.min(Math.log1p(du[i] / u), 6) / 3;
    feat[o + 5] = Math.min(cnt, 10) / 10;
    feat[o + 6] = rank / Math.max(cnt - 1, 1);
    feat[o + 7] = cnt > 1 && rank === 0 ? 1 : 0;
    feat[o + 8] = cnt > 1 && rank === cnt - 1 ? 1 : 0;
    feat[o + 9] = (p[i] - gmean[g]) / 12;
    feat[o + 10] = (gmax[g] - gmin[g]) / 24;
    window.length = 0;
    for (let j = Math.max(0, i - RUN); j < Math.min(n, i + RUN + 1); j++) window.push(p[j]);
    feat[o + 11] = (p[i] - median(window)) / 12;
    feat[o + 12] = (p[i] - pm) / 12;
    if (g > 0) {
      const { near, has } = nearest(g - 1, p[i]);
      feat[o + 13] = clip(near - p[i]);
      feat[o + 15] = has ? 1 : 0;
      feat[o + 17] = clip(gmax[g - 1] - p[i]);
      feat[o + 18] = clip(gmin[g - 1] - p[i]);
      feat[o + 21] = 1;
      feat[o + 23] = gstop[g - 1] > on[i] + 1e-9 ? 1 : 0;
    }
    if (g < G - 1) {
      const { near, has } = nearest(g + 1, p[i]);
      feat[o + 14] = clip(near - p[i]);
      feat[o + 16] = has ? 1 : 0;
      feat[o + 19] = clip(gmax[g + 1] - p[i]);
      feat[o + 20] = clip(gmin[g + 1] - p[i]);
      feat[o + 22] = 1;
    }
  }
  const pitch = new Int32Array(n);
  for (let i = 0; i < n; i++) pitch[i] = Math.max(0, Math.min(127, Math.round(p[i])));
  return { order, pitch, feat };
}

export async function loadHandsModel(src: ModelSource): Promise<HandsModel> {
  const ort = await import('onnxruntime-web/wasm');
  if (src.wasmBase) ort.env.wasm.wasmPaths = src.wasmBase;
  const isolated = (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated === true;
  ort.env.wasm.numThreads = src.threads ?? (isolated ? Math.min(4, globalThis.navigator?.hardwareConcurrency ?? 1) : 1);
  const bytes = src.modelBytes ?? new Uint8Array(await (await fetch(src.modelUrl)).arrayBuffer());
  const session = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
  return {
    async run(pitch, feat, n) {
      const p64 = new BigInt64Array(n);
      for (let i = 0; i < n; i++) p64[i] = BigInt(pitch[i]);
      const out = await session.run({ pitch: new ort.Tensor('int64', p64, [1, n]), feat: new ort.Tensor('float32', feat, [1, n, FEATURES]) });
      const y = out[session.outputNames[0]];
      const data = (y.data as Float32Array).slice();
      y.dispose();
      return data;
    },
  };
}

async function runChunked(model: HandsModel, f: HandFeatures, chunk: number): Promise<Float32Array> {
  const n = f.pitch.length;
  if (n <= chunk + 2 * CTX) return model.run(f.pitch, f.feat, n);
  const logit = new Float32Array(n);
  for (let s = 0; s < n; s += chunk) {
    const e = Math.min(n, s + chunk);
    const a = Math.max(0, s - CTX);
    const b = Math.min(n, e + CTX);
    const y = await model.run(f.pitch.subarray(a, b), f.feat.subarray(a * FEATURES, b * FEATURES), b - a);
    logit.set(y.subarray(s - a, e - a), s);
  }
  return logit;
}

export async function predictHands(model: HandsModel, notes: HandNote[], opts: HandPriorOptions = {}): Promise<Float32Array> {
  const out = new Float32Array(notes.length);
  if (!notes.length) return out;
  const f = handFeatures(notes, opts.chordTolerance ?? 0);
  const logit = await runChunked(model, f, opts.chunk ?? CHUNK);
  for (let i = 0; i < notes.length; i++) out[f.order[i]] = 1 / (1 + Math.exp(-logit[i]));
  return out;
}

export type HandPrior = (notes: HandNote[], opts?: HandPriorOptions) => Promise<Float32Array>;

export async function createHandPrior(src: ModelSource): Promise<HandPrior> {
  const model = await loadHandsModel(src);
  return (notes, opts) => predictHands(model, notes, opts);
}

let shared: Promise<HandsModel> | null = null;

export function configureHands(src: ModelSource): void {
  shared = loadHandsModel(src);
}

export async function handPrior(notes: HandNote[], opts?: HandPriorOptions): Promise<Float32Array> {
  if (!shared) throw new Error('hands model not configured: call configureHands({ modelUrl, wasmBase }) first');
  return predictHands(await shared, notes, opts);
}
