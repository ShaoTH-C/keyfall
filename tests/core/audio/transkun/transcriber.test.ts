import { describe, expect, it } from 'vitest';
import { MelFrontEnd } from '../../../../src/core/audio/transkun/frontend.ts';
import { createTranscriber, parseTables, type ModelOutput, type TranskunSessions } from '../../../../src/core/audio/transkun/index.ts';
import { CTX_DIM, segmentAudio, segments, VELOCITY_CLASSES } from '../../../../src/core/audio/transkun/stitch.ts';

const tables = parseTables(
  { fs: 1024, windowSize: 8, hopSize: 4, nMels: 2, nWindows: 1, eps: 1e-5, rfftBins: 5, segmentSizeSeconds: 1 / 16, segmentHopSeconds: 1 / 32, nSymbols: 3 },
  Float32Array.from([0, 0, 1, 0, 0.5, 0.5, 0, 1, 0, 0.5]).buffer,
  Float32Array.from({ length: 8 }, (_, i) => 0.5 - 0.5 * Math.cos((Math.PI * i) / 4)).buffer,
  Int32Array.from([-64, 60, 62]).buffer,
);
const T = 17;
const K = 3;
const samples = Float32Array.from({ length: 100 }, (_, n) => Math.sin(n * 0.7) + 0.3 * Math.sin(n * 2.1));
const pcm = (start = 0) => ({ samples, sampleRate: 1024, start });

interface Fake extends TranskunSessions {
  inputs: Float32Array[];
  rewritten: number[];
  concurrent: number;
  releases: number[];
  outputs: Promise<ModelOutput>[];
}

// a run takes 5 ms, longer than the transcriber's yield
function fake(fail?: { run: number; with: 'reject' | 'bad S' }): Fake {
  let going = 0;
  const f: Fake = {
    backend: 'native',
    inputs: [],
    rewritten: [],
    concurrent: 0,
    releases: [],
    outputs: [],
    model(features) {
      const i = f.inputs.length;
      const copy = features.slice();
      f.inputs.push(copy);
      if (fail?.run === i && fail.with === 'reject') return Promise.reject(new Error('device lost'));
      going++;
      const out = new Promise<ModelOutput>((resolve) =>
        setTimeout(() => {
          going--;
          if (features.some((x, j) => x !== copy[j])) f.rewritten.push(i);
          const S = new Float32Array(fail?.run === i ? 1 : T * T * K).fill(-1);
          S[(12 * T + 9) * K + 1] = 5;
          if (i === 0) S[(14 * T + 10) * K] = 5;
          f.releases[i] = 0;
          resolve({ S, ctx: new Float32Array(K * T * CTX_DIM), release: () => f.releases[i]++ });
        }, 5),
      );
      f.outputs.push(out);
      return out;
    },
    async heads(_attr, rows) {
      if (going) f.concurrent++;
      const vel = new Float32Array(rows * VELOCITY_CLASSES);
      for (let r = 0; r < rows; r++) vel[r * VELOCITY_CLASSES + 90] = 1;
      return { vel, of: new Float32Array(rows * 4) };
    },
    release: async () => undefined,
  };
  return f;
}

describe('createTranscriber', () => {
  it('runs the model on every segment in order and never rewrites features a run may still read', async () => {
    const f = fake();
    const progress: [number, number][] = [];
    const got = await createTranscriber(f, tables)(pcm(), { onProgress: (done, total) => progress.push([done, total]) });
    const fe = new MelFrontEnd(tables);
    const seg = segments(tables.params);
    expect(f.inputs).toEqual(Array.from({ length: 6 }, (_, i) => fe.compute(segmentAudio(samples, i, seg))));
    expect(f.rewritten).toEqual([]);
    expect(f.concurrent).toBe(0);
    expect(f.releases).toEqual([1, 1, 1, 1, 1, 1]);
    expect(progress).toEqual([1, 2, 3, 4, 5, 6].map((done) => [done, 6]));
    expect(got).toMatchObject({ backend: 'native', segments: 6 });
  });

  it('puts the notes and the pedal on the pcm.start clock', async () => {
    for (const start of [0, 12.5]) {
      const got = await createTranscriber(fake(), tables)(pcm(start));
      expect(got.notes).toEqual(Array.from({ length: 6 }, (_, i) => ({ pitch: 60, onset: start + (8 * i + 1) / 256, offset: start + (8 * i + 4) / 256, velocity: 90, hand: null })));
      expect(got.pedal).toEqual([{ on: start + 2 / 256, off: start + 6 / 256 }]);
      expect(got.soft).toEqual([]);
    }
  });

  it('stops before the next segment when aborted and releases the output it holds', async () => {
    const f = fake();
    const ac = new AbortController();
    const run = createTranscriber(f, tables)(pcm(), { signal: ac.signal, onProgress: (done) => done === 2 && ac.abort() });
    await expect(run).rejects.toMatchObject({ name: 'AbortError' });
    await Promise.allSettled(f.outputs);
    expect(f.inputs).toHaveLength(3);
    expect(f.releases).toEqual([1, 1, 1]);
  });

  it('releases the output it holds and the run in flight when a segment cannot be decoded', async () => {
    const f = fake({ run: 3, with: 'bad S' });
    await expect(createTranscriber(f, tables)(pcm())).rejects.toThrow('S has 1 values');
    await Promise.allSettled(f.outputs);
    expect(f.inputs).toHaveLength(5);
    expect(f.releases).toEqual([1, 1, 1, 1, 1]);
  });

  it('fails with the model error, never left unhandled while the CPU works, and releases every output', async () => {
    const unhandled: unknown[] = [];
    const record = (e: unknown) => unhandled.push(e);
    process.on('unhandledRejection', record);
    try {
      const f = fake({ run: 2, with: 'reject' });
      await expect(createTranscriber(f, tables)(pcm())).rejects.toThrow('device lost');
      await Promise.allSettled(f.outputs);
      await new Promise((r) => setTimeout(r, 10));
      expect(unhandled).toEqual([]);
      expect(f.inputs).toHaveLength(3);
      expect(f.releases).toEqual([1, 1]);
    } finally {
      process.off('unhandledRejection', record);
    }
  });
});
