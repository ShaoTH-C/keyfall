import { describe, expect, it } from 'vitest';
import { BIN_S, FLOOR_DB, LoudnessBuilder, VideoClock, playing } from '../../../src/web/worker/loudness.ts';
import { FakeChunk, chunksOf } from './fake-audio.ts';

const identity = (t: number) => t;
const dB = (v: number) => 20 * Math.log10(v);

function need<T>(x: T | null): T {
  if (x === null) throw new Error('null');
  return x;
}

describe('LoudnessBuilder', () => {
  it('bins the mean square per 20 ms on the chunk clock and reads dB below full scale', () => {
    const b = new LoudnessBuilder();
    const chunks = chunksOf({ from: 0, to: 2, value: (t) => (t >= 1 && t < 1.2 ? 0.5 : 0) });
    for (const c of chunks) b.add(c);
    expect(chunks.every((c) => c.copies === 2 && c.closes === 0)).toBe(true);
    expect(b.chunks).toBe(200);
    expect(b.bins).toBe(100);
    expect(b.seconds).toBeCloseTo(2, 9);
    const l = need(b.build(identity));
    expect(l.t0).toBe(0);
    expect(l.dt).toBe(BIN_S);
    expect(l.db).toHaveLength(100);
    for (let j = 50; j < 60; j++) expect(l.db[j]).toBeCloseTo(dB(0.5), 4);
    expect(l.db[49]).toBe(FLOOR_DB);
    expect(l.db[60]).toBe(FLOOR_DB);
  });

  it('averages the channels and splits chunks that straddle bins', () => {
    const b = new LoudnessBuilder();
    const n = 1024;
    for (let k = 0; k < 47; k++) {
      b.add(new FakeChunk({ planes: [new Float32Array(n).fill(0.6), new Float32Array(n).fill(0.2)], sampleRate: 48000, timestamp: Math.round((k * n) / 48000 * 1e6) }));
    }
    expect(b.bins).toBe(Math.ceil((47 * n) / 48000 / BIN_S));
    const l = need(b.build(identity));
    for (let j = 0; j < l.db.length; j++) expect(l.db[j]).toBeCloseTo(10 * Math.log10((0.36 + 0.04) / 2), 4);
  });

  it('asks for f32-planar, counts chunks it cannot read, and goes on', () => {
    const b = new LoudnessBuilder();
    const c = chunksOf({ from: 0, to: 0.02, value: () => 0.25 });
    b.add(c[0]);
    b.add(new FakeChunk({ planes: [], sampleRate: 48000, timestamp: 10_000 }));
    c[1].close();
    b.add(c[1]);
    expect(b.chunks).toBe(1);
    expect(b.failed).toBe(2);
    const l = need(b.build(identity));
    expect(l.db).toHaveLength(1);
    expect(l.db[0]).toBeCloseTo(dB(0.25), 4);
  });

  it('grows past its first 1024 bins, stays within maxBins, and drops what lies before its first bin', () => {
    const b = new LoudnessBuilder(BIN_S, 2000);
    const chunks = chunksOf({ from: 0, to: 60, value: () => 0.1, sampleRate: 8000, chunkS: 0.1, channels: 1 });
    for (const c of chunks) b.add(c);
    expect(b.bins).toBe(2000);
    expect(b.seconds).toBeCloseTo(40, 9);
    expect(b.dropped).toBe(8000 * 20);
    expect(b.memoryBytes()).toBeLessThan(2000 * 8 + 8000);
    b.add(new FakeChunk({ planes: [new Float32Array(80).fill(1)], sampleRate: 8000, timestamp: -100_000 }));
    expect(b.dropped).toBe(8000 * 20 + 80);
    const l = need(b.build(identity));
    expect(l.db).toHaveLength(2000);
    expect(l.db[1999]).toBeCloseTo(dB(0.1), 4);
  });

  it('resamples through the mapping: half speed averages two bins, double speed spreads one, holes are NaN', () => {
    const b = new LoudnessBuilder();
    for (const c of chunksOf({ from: 0, to: 1, value: (t) => (Math.floor(t / BIN_S + 1e-6) % 2 === 0 ? 0.5 : 0) })) b.add(c);
    const half = need(b.build((t) => t / 2));
    expect(half.t0).toBe(0);
    expect(half.db).toHaveLength(25);
    for (const v of half.db) expect(v).toBeCloseTo(10 * Math.log10(0.125), 4);
    const twice = need(b.build((t) => 2 * t));
    expect(twice.db).toHaveLength(100);
    for (let j = 0; j < 100; j++) expect(twice.db[j]).toBeCloseTo(j % 4 < 2 ? dB(0.5) : FLOOR_DB, 4);
    const gap = need(b.build((t) => (t >= 0.4 && t < 0.6 ? null : t + 10)));
    expect(gap.t0).toBeCloseTo(10, 9);
    expect(gap.db).toHaveLength(50);
    for (let j = 0; j < 50; j++) expect(Number.isNaN(gap.db[j])).toBe(j >= 19 && j < 30);
    expect(gap.db[18]).toBeCloseTo(dB(0.5), 4);
    expect(gap.db[31]).toBeCloseTo(FLOOR_DB, 4);
    expect(b.build(() => null)).toBeNull();
  });

  it('piles everything onto one bin under a flat mapping', () => {
    const b = new LoudnessBuilder();
    for (const c of chunksOf({ from: 0, to: 0.1, value: () => 0.5 })) b.add(c);
    const l = need(b.build(() => 7));
    expect(l.t0).toBeCloseTo(7, 9);
    expect(l.db).toHaveLength(1);
    expect(l.db[0]).toBeCloseTo(dB(0.5), 4);
  });

  it('is empty until a chunk arrives, and one short chunk makes one bin', () => {
    const b = new LoudnessBuilder();
    expect(b.bins).toBe(0);
    expect(b.seconds).toBe(0);
    expect(b.build(identity)).toBeNull();
    expect(b.memoryBytes()).toBe(2048 * 4);
    b.add(new FakeChunk({ planes: [new Float32Array(96).fill(0.25)], sampleRate: 48000, timestamp: 305_000 }));
    expect(b.bins).toBe(1);
    expect(b.seconds).toBeCloseTo(BIN_S, 9);
    const l = need(b.build(identity));
    expect(l.t0).toBeCloseTo(0.3, 9);
    expect(l.db).toHaveLength(1);
    expect(l.db[0]).toBeCloseTo(dB(0.25), 4);
    b.add(new FakeChunk({ planes: [new Float32Array(96).fill(0.25)], sampleRate: 48000, timestamp: NaN }));
    b.add(new FakeChunk({ planes: [new Float32Array(96).fill(0.25)], sampleRate: 0, timestamp: 0 }));
    expect(b.failed).toBe(2);
    expect(b.chunks).toBe(1);
  });

  it('splits tab-capture sized chunks (2048 frames, 42.7 ms) across the 20 ms bins', () => {
    const b = new LoudnessBuilder();
    const n = 2048;
    const sr = 48000;
    for (let k = 0; k * n < 2 * sr; k++) {
      const plane = new Float32Array(n);
      for (let i = 0; i < n; i++) plane[i] = Math.sin((2 * Math.PI * 1000 * (k * n + i)) / sr);
      b.add(new FakeChunk({ planes: [plane, plane], sampleRate: sr, timestamp: Math.round(((k * n) / sr) * 1e6) }));
    }
    const l = need(b.build(identity));
    expect(l.db).toHaveLength(Math.ceil(Math.ceil((2 * sr) / n) * n / sr / BIN_S));
    for (let j = 0; j < 100; j++) expect(Math.abs(l.db[j] - dB(Math.SQRT1_2))).toBeLessThan(0.01);
  });

  it('builds the same curve twice, leaves the builder and the chunks as they were', () => {
    const b = new LoudnessBuilder();
    const chunks = chunksOf({ from: 0, to: 1, value: (t) => Math.sin(40 * t) * 0.3 });
    const before = chunks.map((c) => Float32Array.from(c.planes[0]));
    for (const c of chunks) b.add(c);
    const map = (t: number) => (t < 0.5 ? t : t * 1.5);
    const a = need(b.build(map));
    const bins = b.bins;
    const seconds = b.seconds;
    const c = need(b.build(map));
    expect(c.t0).toBe(a.t0);
    expect(Array.from(c.db)).toEqual(Array.from(a.db));
    expect(b.bins).toBe(bins);
    expect(b.seconds).toBe(seconds);
    chunks.forEach((ch, i) => expect(Array.from(ch.planes[0])).toEqual(Array.from(before[i])));
  });

  it('handles five minutes of stereo audio and a 9000-frame clock well under a second', () => {
    const n = 2048;
    const sr = 48000;
    const seconds = 300;
    const chunks: FakeChunk[] = [];
    const plane = new Float32Array(n);
    for (let i = 0; i < n; i++) plane[i] = Math.sin((2 * Math.PI * 440 * i) / sr) * 0.5;
    for (let k = 0; k * n < seconds * sr; k++) chunks.push(new FakeChunk({ planes: [plane, plane], sampleRate: sr, timestamp: Math.round(((k * n) / sr) * 1e6) }));
    const clock = new VideoClock();
    for (let i = 0; i < 9000; i++) clock.push(i / 30, i / 30, true);
    const b = new LoudnessBuilder();
    const t0 = performance.now();
    for (const c of chunks) b.add(c);
    const t1 = performance.now();
    const l = need(b.build((t) => clock.toVideo(t)));
    const t2 = performance.now();
    expect(l.t0).toBe(0);
    expect(l.db).toHaveLength(14998);
    let finite = 0;
    for (const v of l.db) if (Number.isFinite(v)) finite++;
    expect(finite).toBe(l.db.length);
    expect(b.memoryBytes()).toBeLessThan(2 * 1024 * 1024);
    expect(t1 - t0).toBeLessThan(1000);
    expect(t2 - t1).toBeLessThan(1000);
  });
});

describe('VideoClock', () => {
  it('is linear between commits and spans still frames the way the session jumps over them', () => {
    const c = new VideoClock();
    const v = [0, 0.1, 0.2, 0.2, 0.2, 0.2, 0.6, 0.7];
    v.forEach((x, i) => c.push(i * 0.1, x, true));
    expect(c.pairs).toBe(5);
    expect(c.toVideo(0)).toBe(0);
    expect(c.toVideo(0.05)).toBeCloseTo(0.05, 9);
    expect(c.toVideo(0.4)).toBeCloseTo(0.4, 9);
    expect(c.toVideo(0.7)).toBeCloseTo(0.7, 9);
    expect(c.toVideo(-0.1)).toBeNull();
    expect(c.toVideo(0.71)).toBeNull();
  });

  it('maps nothing across a pause, an away stretch or into the end', () => {
    const c = new VideoClock();
    const states: [number, number, boolean][] = [
      [0, 0, true],
      [1, 1, true],
      [2, 1, false],
      [3, 1, false],
      [4, 1.5, true],
      [5, 2.5, true],
      [6, 3.5, false],
    ];
    for (const [t, v, p] of states) c.push(t, v, p);
    expect(c.toVideo(0.5)).toBe(0.5);
    expect(c.toVideo(1.5)).toBeNull();
    expect(c.toVideo(3.9)).toBeNull();
    expect(c.toVideo(4.5)).toBeCloseTo(2, 9);
    expect(c.toVideo(5.5)).toBeNull();
    expect(new VideoClock().toVideo(0)).toBeNull();
  });

  it('follows a playback rate and ignores frames whose times do not increase', () => {
    const c = new VideoClock();
    for (let i = 0; i <= 10; i++) c.push(i * 0.1, i * 0.05, true);
    c.push(0.5, 10, true);
    c.push(1.1, 0.4, true);
    c.push(1.0, 0.6, true);
    c.push(NaN, 0.7, true);
    c.push(1.2, NaN, true);
    expect(c.pairs).toBe(11);
    expect(c.toVideo(1)).toBeCloseTo(0.5, 9);
    expect(c.toVideo(0.33)).toBeCloseTo(0.165, 9);
    c.push(1.2, 0.55, false);
    c.push(1.3, 0.6, true);
    c.push(1.4, 0.65, true);
    expect(c.toVideo(1.05)).toBeNull();
    expect(c.toVideo(1.25)).toBeNull();
    expect(c.toVideo(1.35)).toBeCloseTo(0.625, 9);
  });

  it('grows past its first 256 pairs', () => {
    const c = new VideoClock();
    for (let i = 0; i < 1000; i++) c.push(i, i, true);
    expect(c.pairs).toBe(1000);
    expect(c.toVideo(998.5)).toBeCloseTo(998.5, 9);
    expect(c.memoryBytes()).toBeGreaterThan(1000 * 17);
  });

  it('knows which phases play', () => {
    expect(['calibrating', 'learning', 'tracking'].every((p) => playing(p as 'tracking'))).toBe(true);
    expect(['paused', 'away', 'ended'].some((p) => playing(p as 'paused'))).toBe(false);
  });
});
