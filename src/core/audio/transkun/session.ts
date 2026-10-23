import type { TranscribedAudio } from '../../contracts.ts';
import { ATTR_DIM } from './stitch.ts';

// S [T, T, K], ctx [K, T, CTX_DIM]
export interface ModelOutput {
  S: Float32Array;
  ctx: Float32Array;
  release(): void;
}

export interface TranskunSessions {
  backend: TranscribedAudio['backend'];
  model(features: Float32Array, dims: readonly [number, number, number]): Promise<ModelOutput>;
  heads(attr: Float32Array, rows: number): Promise<{ vel: Float32Array; of: Float32Array }>;
  release(): Promise<void>;
}

interface OrtTensor {
  readonly data: unknown;
  dispose(): void;
}

interface OrtSession {
  run(feeds: Record<string, unknown>): Promise<Record<string, OrtTensor>>;
  release(): Promise<void>;
}

export interface OrtLike {
  Tensor: new (type: 'float32', data: Float32Array, dims: readonly number[]) => unknown;
  InferenceSession: { create(model: Uint8Array, options?: object): Promise<OrtSession> };
}

export async function ortSessions(
  ort: OrtLike,
  model: Uint8Array,
  heads: Uint8Array,
  backend: TranskunSessions['backend'],
  options: object,
): Promise<TranskunSessions> {
  const m = await ort.InferenceSession.create(model, options);
  const h = await ort.InferenceSession.create(heads, options).catch(async (e: unknown) => {
    await m.release();
    throw e;
  });
  return {
    backend,
    async model(features, dims) {
      const o = await m.run({ featuresBatch: new ort.Tensor('float32', features, [1, ...dims]) });
      return {
        S: o.S.data as Float32Array,
        ctx: o.ctx.data as Float32Array,
        release() {
          o.S.dispose();
          o.ctx.dispose();
        },
      };
    },
    async heads(attr, rows) {
      const o = await h.run({ attr: new ort.Tensor('float32', attr, [rows, ATTR_DIM]) });
      return { vel: o.velLogits.data as Float32Array, of: o.ofRaw.data as Float32Array };
    },
    async release() {
      await Promise.all([m.release(), h.release()]);
    },
  };
}
