import type { Sink } from './schedule.ts';
import { sampleKey, samplesFor, sampleUrl } from './samples.ts';
import type { PlayNote } from './timeline.ts';

const MAX_VOICES = 64;
const RELEASE_TAU = 0.025;
const RELEASE_TAIL = 0.12;
const FADE = 0.02;
// Chrome renders ahead of currentTime, automation at exactly that time steps
const AHEAD_MIN = 0.015;
const SAMPLE_TAIL = 0.15;
const BORROW = 6;
const MASTER = 3;

interface Voice {
  note: PlayNote;
  src: AudioBufferSourceNode;
  gain: GainNode;
  level: number;
  on: number;
  off: number;
  last: number;
  end: number;
  fadeAt: number | null;
}

export function velocityGain(v: number): number {
  const x = Math.min(127, Math.max(1, v)) / 127;
  return Math.pow(x, 1.6);
}

export function volumeGain(v: number): number {
  const x = Math.min(1, Math.max(0, v));
  return MASTER * x * x;
}

export interface LoadResult {
  loaded: number;
  failed: number;
  error: string | null;
}

export class PianoSound implements Sink {
  readonly ctx: AudioContext;
  private readonly base: string;
  private readonly out: GainNode;
  private readonly buffers = new Map<number, AudioBuffer>();
  private readonly loading = new Map<number, Promise<void>>();
  private readonly failed = new Map<number, string>();
  private voices: Voice[] = [];
  stats = { bytes: 0, files: 0 };

  constructor(ctx: AudioContext, base: string, volume: number) {
    this.ctx = ctx;
    this.base = base;
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -3;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.1;
    this.out = ctx.createGain();
    this.out.gain.value = volumeGain(volume);
    this.out.connect(limiter);
    limiter.connect(ctx.destination);
  }

  now(): number {
    return this.ctx.currentTime;
  }

  heard(): number {
    const c = this.ctx;
    return c.currentTime - (c.outputLatency || c.baseLatency || 0);
  }

  private soon(): number {
    const c = this.ctx;
    return c.currentTime + Math.max(AHEAD_MIN, (c.baseLatency || 0) * 1.5);
  }

  setVolume(v: number): void {
    this.out.gain.setTargetAtTime(volumeGain(v), this.soon(), 0.015);
  }

  async load(pitches: Iterable<number>, progress?: (done: number, total: number) => void): Promise<LoadResult> {
    const keys = samplesFor(pitches);
    let done = 0;
    progress?.(0, keys.length);
    const results = await Promise.allSettled(
      keys.map((k) =>
        this.fetchOne(k).finally(() => {
          done++;
          progress?.(done, keys.length);
        }),
      ),
    );
    const bad = results.filter((r) => r.status === 'rejected');
    return {
      loaded: results.length - bad.length,
      failed: bad.length,
      error: bad.length ? String((bad[0] as PromiseRejectedResult).reason?.message ?? (bad[0] as PromiseRejectedResult).reason) : null,
    };
  }

  private fetchOne(key: number): Promise<void> {
    if (this.buffers.has(key)) return Promise.resolve();
    const busy = this.loading.get(key);
    if (busy) return busy;
    const p = (async () => {
      const r = await fetch(sampleUrl(this.base, key));
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const bytes = await r.arrayBuffer();
      // decodeAudioData detaches the buffer
      const size = bytes.byteLength;
      const buf = await this.ctx.decodeAudioData(bytes);
      this.buffers.set(key, buf);
      this.failed.delete(key);
      this.stats.bytes += size;
      this.stats.files++;
    })();
    this.loading.set(key, p);
    p.catch((e: unknown) => this.failed.set(key, e instanceof Error ? e.message : String(e))).finally(() => this.loading.delete(key));
    return p;
  }

  private pick(pitch: number): { buffer: AudioBuffer; rate: number } | null {
    const key = sampleKey(pitch);
    const exact = this.buffers.get(key);
    if (exact) return { buffer: exact, rate: Math.pow(2, (pitch - key) / 12) };
    if (!this.failed.has(key)) void this.fetchOne(key).catch(() => undefined);
    for (let d = 1; d <= BORROW; d++) {
      for (const k of [key - d, key + d]) {
        const b = this.buffers.get(k);
        if (b) return { buffer: b, rate: Math.pow(2, (pitch - k) / 12) };
      }
    }
    return null;
  }

  noteOn(note: PlayNote, on: number, off: number): void {
    const s = this.pick(note.pitch);
    if (!s) return;
    const ctx = this.ctx;
    this.reap();
    const live = this.voices.filter((v) => v.end > on && v.fadeAt === null);
    if (live.length >= MAX_VOICES) {
      let oldest = live[0];
      for (const v of live) if (v.on < oldest.on) oldest = v;
      this.fade(oldest, Math.max(on, this.soon()));
    }
    const src = ctx.createBufferSource();
    src.buffer = s.buffer;
    src.playbackRate.value = s.rate;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    const level = velocityGain(note.velocity);
    const last = on + s.buffer.duration / s.rate - SAMPLE_TAIL;
    const rel = Math.max(on + 0.01, Math.min(off, last));
    gain.gain.setValueAtTime(level, on);
    gain.gain.setValueAtTime(level, rel);
    gain.gain.setTargetAtTime(0, rel, RELEASE_TAU);
    src.connect(gain);
    gain.connect(this.out);
    const v: Voice = { note, src, gain, level, on, off: rel, last, end: rel + RELEASE_TAIL, fadeAt: null };
    src.onended = () => this.drop(v);
    src.start(on);
    src.stop(v.end);
    this.voices.push(v);
  }

  private envelope(v: Voice, t: number): number {
    return t <= v.off ? v.level : v.level * Math.exp(-(t - v.off) / RELEASE_TAU);
  }

  // Chrome's cancelAndHoldAtTime ramps from the voice's first event, so set the value
  private fade(v: Voice, t: number): void {
    if (v.fadeAt !== null && v.fadeAt <= t) return;
    v.fadeAt = t;
    if (v.on > t) {
      v.src.stop();
      v.end = t;
      return;
    }
    const p = v.gain.gain;
    p.cancelScheduledValues(t);
    p.setValueAtTime(this.envelope(v, t), t);
    p.linearRampToValueAtTime(0, t + FADE);
    v.end = Math.min(v.end, t + FADE + 0.005);
    v.src.stop(v.end);
  }

  silence(): void {
    const now = this.ctx.currentTime;
    const t = this.soon();
    for (const v of this.voices) if (v.end > now) this.fade(v, t);
  }

  retime(off: (note: PlayNote) => number): number {
    const t = this.soon();
    for (const v of this.voices) {
      if (v.end <= t || v.fadeAt !== null) continue;
      if (v.on > t) {
        this.fade(v, t);
        continue;
      }
      if (v.off <= t) continue;
      const rel = Math.max(t, Math.min(off(v.note), v.last));
      const p = v.gain.gain;
      p.cancelScheduledValues(t);
      p.setValueAtTime(v.level, t);
      p.setValueAtTime(v.level, rel);
      p.setTargetAtTime(0, rel, RELEASE_TAU);
      v.off = rel;
      v.end = rel + RELEASE_TAIL;
      v.src.stop(v.end);
    }
    return t;
  }

  private drop(v: Voice): void {
    const i = this.voices.indexOf(v);
    if (i >= 0) this.voices.splice(i, 1);
    v.src.disconnect();
    v.gain.disconnect();
  }

  private reap(): void {
    const t = this.ctx.currentTime - 0.5;
    for (const v of this.voices.filter((x) => x.end < t)) this.drop(v);
  }

  get active(): number {
    const now = this.ctx.currentTime;
    return this.voices.filter((v) => v.on <= now && v.end > now).length;
  }

  close(): void {
    const now = this.ctx.currentTime;
    const sounding = this.voices.some((v) => v.end > now);
    const done = () => {
      for (const v of [...this.voices]) this.drop(v);
      void this.ctx.close().catch(() => undefined);
    };
    if (!sounding) return done();
    this.silence();
    setTimeout(done, (this.soon() - now + FADE + 0.03) * 1000);
  }
}
