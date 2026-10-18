import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PianoSound, velocityGain } from '../../../src/web/player/audio.ts';
import type { PlayNote } from '../../../src/web/player/timeline.ts';

type Ev = { type: 'set' | 'ramp' | 'target' | 'cancel' | 'hold'; t: number; v?: number };

class Param {
  value: number;
  events: Ev[] = [];
  constructor(v: number) {
    this.value = v;
  }
  setValueAtTime(v: number, t: number) {
    this.events.push({ type: 'set', t, v });
    return this;
  }
  linearRampToValueAtTime(v: number, t: number) {
    this.events.push({ type: 'ramp', t, v });
    return this;
  }
  setTargetAtTime(v: number, t: number) {
    this.events.push({ type: 'target', t, v });
    return this;
  }
  cancelScheduledValues(t: number) {
    this.events = this.events.filter((e) => e.t < t);
    this.events.push({ type: 'cancel', t });
    return this;
  }
  cancelAndHoldAtTime(t: number) {
    this.events = this.events.filter((e) => e.t <= t);
    this.events.push({ type: 'hold', t });
    return this;
  }
}

class Node {
  out: unknown[] = [];
  connect<T>(n: T): T {
    this.out.push(n);
    return n;
  }
  disconnect() {
    this.out = [];
  }
}

class Source extends Node {
  buffer: { duration: number } | null = null;
  playbackRate = new Param(1);
  startAt: number | null = null;
  stops: number[] = [];
  onended: (() => void) | null = null;
  start(t: number) {
    this.startAt = t;
  }
  stop(t = 0) {
    this.stops.push(t);
  }
}

class Gain extends Node {
  gain = new Param(1);
}

class Ctx {
  currentTime = 0;
  outputLatency = 0.02;
  baseLatency = 0.005;
  destination = new Node();
  sources: Source[] = [];
  gains: Gain[] = [];
  createBufferSource() {
    const s = new Source();
    this.sources.push(s);
    return s;
  }
  createGain() {
    const g = new Gain();
    this.gains.push(g);
    return g;
  }
  createDynamicsCompressor() {
    return Object.assign(new Node(), { threshold: new Param(0), knee: new Param(0), ratio: new Param(0), attack: new Param(0), release: new Param(0) });
  }
  decodeAudioData() {
    return Promise.resolve({ duration: 3.13 });
  }
  close() {
    return Promise.resolve();
  }
}

const r9 = (x: number) => Math.round(x * 1e9) / 1e9;
const ev = (es: Ev[]) => es.map((e) => (e.v === undefined ? { type: e.type, t: r9(e.t) } : { type: e.type, t: r9(e.t), v: r9(e.v) }));

const note = (pitch: number, velocity = 100): PlayNote => ({ id: pitch, pitch, start: 0, end: 1, velocity, staff: 1 });

let fetched: string[] = [];

beforeEach(() => {
  fetched = [];
  vi.stubGlobal('fetch', async (url: string) => {
    fetched.push(url);
    if (url.includes('Gb')) return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) };
    return { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(25_585) };
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function piano(pitches: number[]) {
  const ctx = new Ctx();
  const p = new PianoSound(ctx as unknown as AudioContext, 'http://localhost/', 0.8);
  const r = await p.load(pitches);
  // gains[0] is the master
  return { ctx, p, r, voiceGain: (i: number) => ctx.gains[i + 1].gain };
}

describe('PianoSound', () => {
  it('loads each needed sample once and counts failures', async () => {
    const { p, r } = await piano([60, 64, 60, 66]);
    expect(fetched).toHaveLength(3);
    expect(r).toEqual({ loaded: 2, failed: 1, error: 'HTTP 404' });
    expect(p.stats).toEqual({ bytes: 2 * 25_585, files: 2 });
    await p.load([60, 64]);
    expect(fetched).toHaveLength(3);
  });

  it('starts a note at its time with its velocity and releases it over ~80 ms', async () => {
    const { ctx, p, voiceGain } = await piano([60]);
    p.noteOn(note(60, 64), 1, 2);
    const src = ctx.sources[0];
    expect(src.startAt).toBe(1);
    expect(src.stops.map(r9)).toEqual([2.12]);
    expect(voiceGain(0).value).toBe(0);
    expect(ev(voiceGain(0).events)).toEqual([
      { type: 'set', t: 1, v: r9(velocityGain(64)) },
      { type: 'set', t: 2, v: r9(velocityGain(64)) },
      { type: 'target', t: 2, v: 0 },
    ]);
  });

  it('fades a held note out before its 3.13 s sample ends', async () => {
    const { ctx, p } = await piano([60]);
    p.noteOn(note(60), 0, 10);
    expect(ctx.sources[0].stops[0]).toBeCloseTo(3.13 - 0.15 + 0.12, 9);
  });

  it('borrows a loaded sample up to 6 semitones away, transposed, while the right one is missing', async () => {
    const { ctx, p } = await piano([60]);
    p.noteOn(note(63), 0, 1);
    expect(ctx.sources[0].playbackRate.value).toBeCloseTo(Math.pow(2, 3 / 12), 12);
    p.noteOn(note(70), 0, 1);
    expect(ctx.sources).toHaveLength(1);
  });

  it('steals the oldest voice past 64, with a 20 ms fade at the new note', async () => {
    const { ctx, p, voiceGain } = await piano([60]);
    for (let i = 0; i < 64; i++) p.noteOn(note(60), i * 0.01, 5);
    p.noteOn(note(60), 1, 5);
    const g = voiceGain(0);
    expect(ev(g.events.slice(-3))).toEqual([
      { type: 'cancel', t: 1 },
      { type: 'set', t: 1, v: r9(velocityGain(100)) },
      { type: 'ramp', t: 1.02, v: 0 },
    ]);
    expect(ctx.sources[0].stops.at(-1)).toBeCloseTo(1.025, 9);
    expect(voiceGain(1).events.some((e) => e.type === 'ramp')).toBe(false);
  });

  it('silences with a 20 ms ramp from the held value, 15 ms ahead of the clock, and drops voices not started by then', async () => {
    const { ctx, p, voiceGain } = await piano([60]);
    p.noteOn(note(60), 0.1, 2);
    p.noteOn(note(62), 0.6, 2);
    p.noteOn(note(64), 0.51, 2);
    ctx.currentTime = 0.5;
    p.silence();
    const L = r9(velocityGain(100));
    expect(ev(voiceGain(0).events)).toEqual([
      { type: 'set', t: 0.1, v: L },
      { type: 'cancel', t: 0.515 },
      { type: 'set', t: 0.515, v: L },
      { type: 'ramp', t: 0.535, v: 0 },
    ]);
    expect(ctx.sources[0].stops.at(-1)).toBeCloseTo(0.54, 9);
    expect(ctx.sources[1].stops.at(-1)).toBe(0);
    expect(ev(voiceGain(2).events.slice(-2))).toEqual([
      { type: 'set', t: 0.515, v: L },
      { type: 'ramp', t: 0.535, v: 0 },
    ]);
  });

  it('starts the fade of a releasing note from its decayed level, and never uses cancelAndHoldAtTime', async () => {
    const { ctx, p, voiceGain } = await piano([60]);
    p.noteOn(note(60), 0, 0.4);
    ctx.currentTime = 0.43;
    p.silence();
    const set = voiceGain(0).events.at(-2);
    expect(set?.type).toBe('set');
    expect(set?.t).toBeCloseTo(0.445, 12);
    expect(set?.v).toBeCloseTo(velocityGain(100) * Math.exp(-0.045 / 0.025), 12);
    expect(voiceGain(0).events.some((e) => e.type === 'hold')).toBe(false);
  });

  it('steals one voice per new note when a chord arrives at the cap', async () => {
    const { ctx, p } = await piano([60]);
    for (let i = 0; i < 64; i++) p.noteOn(note(60), i * 0.01, 5);
    for (let k = 0; k < 6; k++) p.noteOn(note(60), 1, 5);
    const cut = ctx.sources.slice(0, 64).flatMap((s, i) => ((s.stops.at(-1) ?? 99) < 1.03 ? [i] : []));
    expect(cut).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('pulls a pending steal fade forward when a silence comes first', async () => {
    const { ctx, p, voiceGain } = await piano([60]);
    for (let i = 0; i < 64; i++) p.noteOn(note(60), 0, 5);
    p.noteOn(note(60), 0.15, 5);
    expect(ev(voiceGain(0).events.slice(-1))).toEqual([{ type: 'ramp', t: 0.17, v: 0 }]);
    ctx.currentTime = 0.05;
    p.silence();
    expect(ev(voiceGain(0).events.slice(-1))).toEqual([{ type: 'ramp', t: 0.085, v: 0 }]);
  });

  it('keeps the margin at 1.5 x baseLatency when that is larger', async () => {
    const { ctx, p, voiceGain } = await piano([60]);
    ctx.baseLatency = 0.04;
    p.noteOn(note(60), 0, 2);
    ctx.currentTime = 0.5;
    p.silence();
    expect(ev(voiceGain(0).events.slice(-1))).toEqual([{ type: 'ramp', t: 0.58, v: 0 }]);
    expect(ev(voiceGain(0).events.slice(-2, -1))).toEqual([{ type: 'set', t: 0.56, v: r9(velocityGain(100)) }]);
  });

  it('retimes sounding notes, drops unstarted ones and leaves faded ones alone', async () => {
    const { ctx, p, voiceGain } = await piano([60]);
    p.noteOn(note(60), 0, 2);
    p.noteOn(note(61), 0, 0.2);
    p.noteOn(note(62), 1.5, 2);
    ctx.currentTime = 1;
    expect(p.retime(() => 4)).toBeCloseTo(1.015, 12);
    const g = voiceGain(0);
    const L = r9(velocityGain(100));
    expect(ev(g.events)).toEqual([
      { type: 'set', t: 0, v: L },
      { type: 'cancel', t: 1.015 },
      { type: 'set', t: 1.015, v: L },
      { type: 'set', t: 2.98, v: L },
      { type: 'target', t: 2.98, v: 0 },
    ]);
    expect(ctx.sources[0].stops.at(-1)).toBeCloseTo(3.1, 9);
    expect(ctx.sources[1].stops.map(r9)).toEqual([0.32]);
    expect(ctx.sources[2].stops.at(-1)).toBe(0);

    ctx.currentTime = 1.2;
    p.silence();
    const before = g.events.length;
    ctx.currentTime = 1.21;
    p.retime(() => 6);
    expect(g.events).toHaveLength(before);
  });

  it('fades what still sounds before it disconnects the voices and closes the context', async () => {
    const { ctx, p, voiceGain } = await piano([60]);
    let closed = 0;
    ctx.close = () => {
      closed++;
      return Promise.resolve();
    };
    p.noteOn(note(60), 0, 2);
    ctx.currentTime = 0.5;
    vi.useFakeTimers();
    try {
      p.close();
      expect(ev(voiceGain(0).events.slice(-1))).toEqual([{ type: 'ramp', t: 0.535, v: 0 }]);
      expect(ctx.gains[1].out).toHaveLength(1);
      expect(closed).toBe(0);
      vi.advanceTimersByTime(100);
      expect(ctx.gains[1].out).toHaveLength(0);
      expect(closed).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('closes at once when nothing sounds', async () => {
    const { ctx, p } = await piano([60]);
    let closed = 0;
    ctx.close = () => {
      closed++;
      return Promise.resolve();
    };
    p.noteOn(note(60), 0, 0.2);
    ctx.currentTime = 1;
    p.close();
    expect(closed).toBe(1);
  });

  it('reports the heard time behind the clock by the output latency', async () => {
    const { ctx, p } = await piano([]);
    ctx.currentTime = 3;
    expect(p.now()).toBe(3);
    expect(p.heard()).toBeCloseTo(2.98, 12);
  });
});
