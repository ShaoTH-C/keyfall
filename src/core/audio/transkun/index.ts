// Transkun V2 piano transcription by Yujia Yan (MIT), ONNX export by TuesdayCrowd (MIT),
// decode ported from audio-claudio's C# (Unlicense)

import type { NoteInput, TranscribeAudio } from '../../contracts.ts';
import { resample } from '../resample.ts';
import { MelFrontEnd } from './frontend.ts';
import type { ModelOutput, TranskunSessions } from './session.ts';
import { finishEvents, gatherAttr, mergeSegment, segmentAudio, segmentCount, segmentEvents, segments, type TkEvent } from './stitch.ts';
import type { TranskunTables } from './tables.ts';
import { decodeIntervals } from './viterbi.ts';

export { ortSessions, type ModelOutput, type OrtLike, type TranskunSessions } from './session.ts';
export { parseTables, TABLE_FILES, type TranskunParams, type TranskunTables } from './tables.ts';

const SUSTAIN = -64;

export interface StageTimes {
  resample: number;
  frontend: number;
  model: number;
  decode: number;
  heads: number;
}

// One macrotask, enough for onnxruntime to dispatch the run
const yieldTask = () => new Promise((r) => setTimeout(r, 0));

export function createTranscriber(sessions: TranskunSessions, tables: TranskunTables, times?: StageTimes): TranscribeAudio {
  const fe = new MelFrontEnd(tables);
  const seg = segments(tables.params);
  const { fs, nMels, nWindows, nSymbols } = tables.params;
  const T = fe.frames(seg.segSamples);
  const dims = [T, nMels, nWindows] as const;
  const lap = (stage: keyof StageTimes, since: number) => {
    const now = performance.now();
    if (times) times[stage] += now - since;
    return now;
  };

  return async (pcm, opts = {}) => {
    const t0 = performance.now();
    const audio = resample(pcm.samples, pcm.sampleRate, fs);
    let t = lap('resample', t0);
    const total = segmentCount(audio.length, seg);
    const startPos = new Int32Array(nSymbols).fill(seg.startFrame);
    const bySymbol = new Map<number, TkEvent[]>();
    const buf = new Float32Array(seg.segSamples);
    // two, the model may still be reading the other
    const F = [new Float32Array(T * nMels * nWindows), new Float32Array(T * nMels * nWindows)];
    const features = (i: number) => {
      fe.compute(segmentAudio(audio, i, seg, buf), F[i & 1]);
      t = lap('frontend', t);
    };
    const run = (i: number) => {
      const p = sessions.model(F[i & 1], dims);
      // Without this an early failure is an unhandled rejection
      p.catch(() => undefined);
      return p;
    };

    features(0);
    const first = run(0);
    await yieldTask();
    t = lap('model', t);
    features(1);
    let out: ModelOutput | null = await first;
    let pending: Promise<ModelOutput> | null = null;
    t = lap('model', t);
    try {
      for (let i = 0; out; i++) {
        opts.signal?.throwIfAborted();
        if (i + 1 < total) {
          pending = run(i + 1);
          await yieldTask();
        }
        t = lap('model', t);
        const intervals = decodeIntervals(out.S, T, nSymbols, startPos);
        const { attr, rows } = gatherAttr(intervals, out.ctx, T);
        // 172 MB, free it before the next one arrives
        out.release();
        out = null;
        t = lap('decode', t);
        if (i + 2 < total) features(i + 2);
        out = pending && (await pending);
        pending = null;
        t = lap('model', t);
        const h = rows ? await sessions.heads(attr, rows) : { vel: new Float32Array(0), of: new Float32Array(0) };
        mergeSegment(segmentEvents(intervals, tables.symbols, h.vel, h.of, (i * seg.stepSamples) / fs - seg.padSeconds, seg, startPos), bySymbol);
        t = lap('heads', t);
        opts.onProgress?.(i + 1, total);
      }
    } finally {
      out?.release();
      pending?.then((o) => o.release(), () => undefined);
    }

    const notes: NoteInput[] = [];
    const pedal: { on: number; off: number }[] = [];
    const soft: { on: number; off: number }[] = [];
    for (const e of finishEvents(bySymbol)) {
      const on = e.start + pcm.start;
      const off = e.end + pcm.start;
      if (e.pitch > 0) notes.push({ pitch: e.pitch, onset: on, offset: off, velocity: e.velocity, hand: null });
      else (e.pitch === SUSTAIN ? pedal : soft).push({ on, off });
    }
    return { notes, pedal, soft, backend: sessions.backend, ms: performance.now() - t0, segments: total };
  };
}
