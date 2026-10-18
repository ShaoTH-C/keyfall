import type { AudioLike } from '../../../src/web/worker/loudness.ts';

export interface FakeChunkInit {
  planes: Float32Array[];
  sampleRate: number;
  // µs
  timestamp: number;
  format?: AudioSampleFormat | null;
}

export class FakeChunk implements AudioLike {
  readonly numberOfFrames: number;
  readonly numberOfChannels: number;
  readonly sampleRate: number;
  readonly format: AudioSampleFormat | null;
  readonly timestamp: number;
  readonly planes: Float32Array[];
  closes = 0;
  copies = 0;

  constructor(init: FakeChunkInit) {
    this.planes = init.planes;
    this.numberOfFrames = init.planes[0]?.length ?? 0;
    this.numberOfChannels = init.planes.length;
    this.sampleRate = init.sampleRate;
    this.format = init.format === undefined ? 'f32-planar' : init.format;
    this.timestamp = init.timestamp;
  }

  copyTo(destination: AllowSharedBufferSource, options: { planeIndex: number; format?: AudioSampleFormat; frameOffset?: number; frameCount?: number }): void {
    if (this.closes) throw new DOMException('closed', 'InvalidStateError');
    if (options.format && options.format !== 'f32-planar') throw new DOMException(`conversion to ${options.format}`, 'NotSupportedError');
    const plane = this.planes[options.planeIndex];
    if (!plane) throw new RangeError('planeIndex out of range');
    const off = options.frameOffset ?? 0;
    const n = options.frameCount ?? plane.length - off;
    const dst = ArrayBuffer.isView(destination) ? new Float32Array(destination.buffer, destination.byteOffset, destination.byteLength >> 2) : new Float32Array(destination);
    if (dst.length < n) throw new RangeError('destination too small');
    dst.set(plane.subarray(off, off + n));
    this.copies++;
  }

  close(): void {
    this.closes++;
  }
}

export function chunksOf(opts: { from: number; to: number; value: (t: number) => number; sampleRate?: number; chunkS?: number; channels?: number }): FakeChunk[] {
  const sr = opts.sampleRate ?? 48000;
  const chunkS = opts.chunkS ?? 0.01;
  const ch = opts.channels ?? 2;
  const n = Math.round(chunkS * sr);
  const out: FakeChunk[] = [];
  for (let k = 0; opts.from + k * chunkS < opts.to - 1e-9; k++) {
    const t0 = opts.from + k * chunkS;
    const plane = new Float32Array(n);
    for (let i = 0; i < n; i++) plane[i] = opts.value(t0 + i / sr);
    out.push(new FakeChunk({ planes: Array.from({ length: ch }, () => plane), sampleRate: sr, timestamp: Math.round(t0 * 1e6) }));
  }
  return out;
}
