import type { AudioPcm } from '../../core/contracts.ts';
import type { AudioLike } from '../worker/loudness.ts';

// samples, timestamps are rounded to whole µs
const JITTER = 2;

export async function monoPcm(chunks: AsyncIterable<AudioLike>, signal?: AbortSignal): Promise<AudioPcm | null> {
  let rate = 0;
  let t0 = 0;
  let end = 0;
  let out = new Float32Array(0);
  let planes = new Float32Array(0);
  for await (const chunk of chunks) {
    try {
      signal?.throwIfAborted();
      const n = chunk.numberOfFrames;
      const ch = chunk.numberOfChannels;
      if (!rate) {
        rate = chunk.sampleRate;
        t0 = chunk.timestamp / 1e6;
      }
      const at = Math.round((chunk.timestamp / 1e6 - t0) * rate);
      const from = Math.abs(at - end) <= JITTER || at < 0 ? end : at;
      if (from + n > out.length) {
        const grown = new Float32Array(Math.max(from + n, Math.ceil(out.length * 1.5), rate * 60));
        grown.set(out.subarray(0, end));
        out = grown;
      }
      if (planes.length < n * ch) planes = new Float32Array(n * ch);
      for (let c = 0; c < ch; c++) chunk.copyTo(planes.subarray(c * n, (c + 1) * n), { planeIndex: c, format: 'f32-planar' });
      for (let i = 0; i < n; i++) {
        let s = 0;
        for (let c = 0; c < ch; c++) s += planes[c * n + i];
        out[from + i] = s / ch;
      }
      end = Math.max(end, from + n);
    } finally {
      chunk.close();
    }
  }
  return rate ? { samples: out.subarray(0, end), sampleRate: rate, start: t0 } : null;
}
