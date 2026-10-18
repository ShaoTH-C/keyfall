import type { Loudness, SessionPhase } from '../../core/contracts.ts';

export interface AudioLike {
  readonly numberOfFrames: number;
  readonly numberOfChannels: number;
  readonly sampleRate: number;
  readonly format: AudioSampleFormat | null;
  // µs, performance.now() for a capture, container time for a file
  readonly timestamp: number;
  copyTo(destination: AllowSharedBufferSource, options: { planeIndex: number; format?: AudioSampleFormat; frameOffset?: number; frameCount?: number }): void;
  close(): void;
}

export interface AudioSourceInfo {
  codec: string | null;
  sampleRate: number;
  channels: number;
  start: number;
  duration: number | null;
}

export interface AudioSource {
  info: AudioSourceInfo;
  chunks(opts: { end?: number; signal?: AbortSignal }): AsyncIterable<AudioLike>;
  close(): void;
}

export const BIN_S = 0.02;
// 16-bit dither sits near -96 dB
export const FLOOR_DB = -100;
const MAX_BINS = 360_000;

const PLAYING: ReadonlySet<SessionPhase> = new Set<SessionPhase>(['calibrating', 'learning', 'tracking']);

export function playing(phase: SessionPhase): boolean {
  return PLAYING.has(phase);
}

export class LoudnessBuilder {
  readonly dt: number;
  private readonly maxBins: number;
  private first = NaN;
  private n = 0;
  private filled = 0;
  private sum = new Float32Array(1024);
  private count = new Float32Array(1024);
  private planes = new Float32Array(0);
  chunks = 0;
  failed = 0;
  dropped = 0;

  constructor(dt = BIN_S, maxBins = MAX_BINS) {
    this.dt = dt;
    this.maxBins = maxBins;
  }

  get seconds(): number {
    return this.filled * this.dt;
  }

  get bins(): number {
    return this.n;
  }

  memoryBytes(): number {
    return this.sum.byteLength + this.count.byteLength + this.planes.byteLength;
  }

  add(chunk: AudioLike): void {
    const n = chunk.numberOfFrames;
    const ch = chunk.numberOfChannels;
    const sr = chunk.sampleRate;
    if (!(n > 0) || !(ch > 0) || !(sr > 0) || !Number.isFinite(chunk.timestamp)) {
      this.failed++;
      return;
    }
    if (this.planes.length < n * ch) this.planes = new Float32Array(Math.ceil(n * ch * 1.5));
    const p = this.planes;
    try {
      for (let c = 0; c < ch; c++) chunk.copyTo(p.subarray(c * n, (c + 1) * n), { planeIndex: c, format: 'f32-planar' });
    } catch {
      this.failed++;
      return;
    }
    this.chunks++;
    const t = chunk.timestamp / 1e6;
    let j = 0;
    while (j < n) {
      // 20 ns of slack for samples on a bin edge
      const b = Math.floor((t + j / sr) / this.dt + 1e-6);
      let end = Math.ceil(((b + 1) * this.dt - t) * sr - 1e-6);
      if (end <= j) end = j + 1;
      if (end > n) end = n;
      let s = 0;
      for (let c = 0; c < ch; c++) {
        const o = c * n;
        for (let i = o + j; i < o + end; i++) s += p[i] * p[i];
      }
      this.addBin(b, s, (end - j) * ch);
      j = end;
    }
  }

  private addBin(b: number, s: number, values: number): void {
    if (Number.isNaN(this.first)) this.first = b;
    const k = b - this.first;
    if (k < 0 || k >= this.maxBins) {
      this.dropped += values;
      return;
    }
    if (k >= this.sum.length) this.grow(k + 1);
    if (k >= this.n) this.n = k + 1;
    if (this.count[k] === 0) this.filled++;
    this.sum[k] += s;
    this.count[k] += values;
  }

  private grow(min: number): void {
    const cap = Math.min(this.maxBins, Math.max(min, Math.ceil(this.sum.length * 1.5)));
    const s = new Float32Array(cap);
    s.set(this.sum);
    const c = new Float32Array(cap);
    c.set(this.count);
    this.sum = s;
    this.count = c;
  }

  private span(k: number, toVideo: (t: number) => number | null): [number, number] | null {
    const ta = (this.first + k) * this.dt;
    const a = toVideo(ta);
    if (a === null) return null;
    const b = toVideo(ta + this.dt);
    if (b === null) return null;
    return a <= b ? [a, b] : [b, a];
  }

  build(toVideo: (t: number) => number | null): Loudness | null {
    const dt = this.dt;
    let lo = Infinity;
    let hi = -Infinity;
    for (let k = 0; k < this.n; k++) {
      if (!(this.count[k] > 0)) continue;
      const s = this.span(k, toVideo);
      if (!s) continue;
      if (s[0] < lo) lo = s[0];
      if (s[1] > hi) hi = s[1];
    }
    if (!(lo <= hi)) return null;
    const j0 = Math.floor(lo / dt);
    const nb = Math.min(this.maxBins, Math.max(j0, Math.ceil(hi / dt) - 1) - j0 + 1);
    const wsum = new Float64Array(nb);
    const w = new Float64Array(nb);
    for (let k = 0; k < this.n; k++) {
      if (!(this.count[k] > 0)) continue;
      const s = this.span(k, toVideo);
      if (!s) continue;
      const ms = this.sum[k] / this.count[k];
      const [a, b] = s;
      if (b - a < 1e-9) {
        const j = Math.min(nb - 1, Math.floor(a / dt) - j0);
        if (j >= 0) {
          wsum[j] += ms * dt;
          w[j] += dt;
        }
        continue;
      }
      const ja = Math.max(0, Math.floor(a / dt) - j0);
      const jb = Math.min(nb - 1, Math.ceil(b / dt) - 1 - j0);
      for (let j = ja; j <= jb; j++) {
        const o = Math.min(b, (j0 + j + 1) * dt) - Math.max(a, (j0 + j) * dt);
        if (o > 0) {
          wsum[j] += ms * o;
          w[j] += o;
        }
      }
    }
    const floor = 10 ** (FLOOR_DB / 10);
    const db = new Float32Array(nb);
    for (let j = 0; j < nb; j++) db[j] = w[j] > 0 ? 10 * Math.log10(Math.max(floor, wsum[j] / w[j])) : NaN;
    return { t0: j0 * dt, dt, db };
  }
}

export class VideoClock {
  private n = 0;
  private t = new Float64Array(256);
  private v = new Float64Array(256);
  // ok[i]: played throughout from pair i to i + 1
  private ok = new Uint8Array(256);
  private bad = false;

  get pairs(): number {
    return this.n;
  }

  push(t: number, videoTime: number, playing: boolean): void {
    if (!Number.isFinite(t) || !Number.isFinite(videoTime)) return;
    if (this.n && !(t > this.t[this.n - 1])) return;
    if (!playing) this.bad = true;
    if (this.n && !(videoTime > this.v[this.n - 1])) return;
    if (this.n === this.t.length) this.grow();
    if (this.n) this.ok[this.n - 1] = this.bad ? 0 : 1;
    this.bad = !playing;
    this.t[this.n] = t;
    this.v[this.n] = videoTime;
    this.n++;
  }

  toVideo(t: number): number | null {
    const n = this.n;
    if (n < 2 || !(t >= this.t[0]) || !(t <= this.t[n - 1])) return null;
    let lo = 0;
    let hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (this.t[mid] <= t) lo = mid;
      else hi = mid;
    }
    if (!this.ok[lo]) return null;
    const f = (t - this.t[lo]) / (this.t[hi] - this.t[lo]);
    return this.v[lo] + f * (this.v[hi] - this.v[lo]);
  }

  memoryBytes(): number {
    return this.t.byteLength + this.v.byteLength + this.ok.byteLength;
  }

  private grow(): void {
    const cap = Math.ceil(this.t.length * 1.5);
    const t = new Float64Array(cap);
    t.set(this.t);
    const v = new Float64Array(cap);
    v.set(this.v);
    const ok = new Uint8Array(cap);
    ok.set(this.ok);
    this.t = t;
    this.v = v;
    this.ok = ok;
  }
}
