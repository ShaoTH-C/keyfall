import type { TranskunParams } from './tables.ts';
import type { Interval } from './viterbi.ts';

export const CTX_DIM = 256;
export const ATTR_DIM = 3 * CTX_DIM;
export const VELOCITY_CLASSES = 128;

export interface Segments {
  fs: number;
  padSeconds: number;
  padSamples: number;
  segSamples: number;
  stepSamples: number;
  stepFrames: number;
  startFrame: number;
  lastFrame: number;
  frameDur: number;
}

export interface TkEvent {
  // MIDI pitch, -64 sustain pedal, -67 soft pedal
  pitch: number;
  start: number;
  end: number;
  hasOnset: boolean;
  hasOffset: boolean;
  velocity: number;
}

export function segments(p: TranskunParams): Segments {
  const padSeconds = p.segmentSizeSeconds - p.segmentHopSeconds;
  const stepFrames = Math.ceil((p.segmentHopSeconds * p.fs) / p.hopSize);
  const segSamples = Math.ceil(p.segmentSizeSeconds * p.fs);
  return {
    fs: p.fs,
    padSeconds,
    padSamples: Math.ceil(padSeconds * p.fs),
    segSamples,
    stepSamples: stepFrames * p.hopSize,
    stepFrames,
    startFrame: Math.floor((padSeconds * p.fs) / p.hopSize),
    lastFrame: Math.round(segSamples / p.hopSize),
    frameDur: p.hopSize / p.fs,
  };
}

export function segmentCount(samples: number, s: Segments): number {
  return Math.ceil((samples + 2 * s.padSamples) / s.stepSamples);
}

export function segmentAudio(audio: Float32Array, i: number, s: Segments, out = new Float32Array(s.segSamples)): Float32Array {
  out.fill(0);
  const from = i * s.stepSamples - s.padSamples;
  const a = Math.max(from, 0);
  const b = Math.min(from + s.segSamples, audio.length);
  if (b > a) out.set(audio.subarray(a, b), a - from);
  return out;
}

export function gatherAttr(intervals: Interval[][], ctx: Float32Array, T: number): { attr: Float32Array; rows: number } {
  let rows = 0;
  for (const iv of intervals) rows += iv.length;
  const attr = new Float32Array(rows * ATTR_DIM);
  let r = 0;
  for (let k = 0; k < intervals.length; k++) {
    for (const [b, e] of intervals[k]) {
      const ca = (k * T + b) * CTX_DIM;
      const cb = (k * T + e) * CTX_DIM;
      const o = r * ATTR_DIM;
      for (let d = 0; d < CTX_DIM; d++) {
        const x = ctx[ca + d];
        const y = ctx[cb + d];
        attr[o + d] = x;
        attr[o + CTX_DIM + d] = y;
        attr[o + 2 * CTX_DIM + d] = x * y;
      }
      r++;
    }
  }
  return { attr, rows };
}

// mean of a ContinuousBernoulli(logit) recentred, Taylor near p = 0.5 as torch does
export function ofValue(logit: number): number {
  const p = 1 / (1 + Math.exp(-logit));
  let mean: number;
  if (p < 0.499 || p > 0.501) {
    mean = p / (2 * p - 1) + 1 / (Math.log(1 - p) - Math.log(p));
  } else {
    const x = p - 0.5;
    mean = 0.5 + (1 / 3 + (16 / 45) * x * x) * x;
  }
  return Math.min(0.5, Math.max(-0.5, (mean - 0.5) / 0.99));
}

export function segmentEvents(
  intervals: Interval[][],
  symbols: Int32Array,
  vel: Float32Array,
  of: Float32Array,
  beginTime: number,
  s: Segments,
  startPos: Int32Array,
): TkEvent[] {
  const events: TkEvent[] = [];
  let c = 0;
  for (let k = 0; k < intervals.length; k++) {
    let lastEnd = 0;
    let lastClosed = 0;
    for (const [b, e] of intervals[k]) {
      let v = 0;
      for (let i = 1, o = c * VELOCITY_CLASSES; i < VELOCITY_CLASSES; i++) if (vel[o + i] > vel[o + v]) v = i;
      const of0 = ofValue(of[c * 4]);
      const of1 = ofValue(of[c * 4 + 1]);
      const hasOnset = b > 0 || of[c * 4 + 2] > 0;
      const hasOffset = e < s.lastFrame || of[c * 4 + 3] > 0;
      c++;
      const start = Math.max((b + of0) * s.frameDur, lastEnd);
      const end = Math.max((e + of1) * s.frameDur, start + 1e-8);
      lastEnd = end;
      if (hasOffset) lastClosed = e;
      const at = Math.max(start + beginTime, 0);
      events.push({ pitch: symbols[k], start: at, end: Math.max(end + beginTime, at), hasOnset, hasOffset, velocity: Math.min(127, Math.max(1, v)) });
    }
    startPos[k] = Math.max(lastClosed - s.stepFrames, 0);
  }
  return events.sort(byTime);
}

export function mergeSegment(events: TkEvent[], bySymbol: Map<number, TkEvent[]>): void {
  for (const e of events) {
    let list = bySymbol.get(e.pitch);
    if (!list) bySymbol.set(e.pitch, (list = []));
    const prev = list[list.length - 1];
    if (prev && e.start < prev.end) {
      if (e.hasOnset) {
        list[list.length - 1] = e;
      } else {
        prev.end = Math.max(e.end, prev.end);
        prev.hasOffset = e.hasOffset;
      }
      continue;
    }
    if (e.hasOnset) list.push(e);
  }
}

export function finishEvents(bySymbol: Map<number, TkEvent[]>): TkEvent[] {
  const all: TkEvent[] = [];
  for (const list of bySymbol.values()) {
    if (list.length) list[list.length - 1].hasOffset = true;
    for (const e of list) if (e.hasOffset) all.push(e);
  }
  all.sort(byTime);
  const last = new Map<number, TkEvent>();
  for (const e of all) {
    const prev = last.get(e.pitch);
    if (prev && e.start < prev.end) prev.end = e.start;
    last.set(e.pitch, e);
  }
  return all.filter((e) => e.start < e.end);
}

function byTime(a: TkEvent, b: TkEvent): number {
  return a.start - b.start || a.end - b.end || a.pitch - b.pitch;
}
