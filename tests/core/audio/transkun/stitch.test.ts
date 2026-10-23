import { describe, expect, it } from 'vitest';
import {
  ATTR_DIM,
  CTX_DIM,
  finishEvents,
  gatherAttr,
  mergeSegment,
  ofValue,
  segmentAudio,
  segmentCount,
  segmentEvents,
  segments,
  type TkEvent,
} from '../../../../src/core/audio/transkun/stitch.ts';
import { fixtureTables } from './fixtures.ts';

const seg = segments(fixtureTables().params);
const ev = (pitch: number, start: number, end: number, hasOnset = true, hasOffset = true, velocity = 64): TkEvent => ({ pitch, start, end, hasOnset, hasOffset, velocity });

describe('transkun segments', () => {
  it('has the reference geometry: 8 s pads, 16 s segments every 345 frames', () => {
    expect(seg).toMatchObject({ padSamples: 352800, startFrame: 344, stepSamples: 353280, stepFrames: 345, segSamples: 705600, lastFrame: 689 });
    expect(segmentCount(961380, seg)).toBe(5);
    expect(segmentCount(0, seg)).toBe(2);
  });

  it('cuts segments out of the padded audio', () => {
    const audio = Float32Array.from({ length: 400000 }, (_, i) => i + 1);
    const s0 = segmentAudio(audio, 0, seg);
    expect(s0[352799]).toBe(0);
    expect(s0[352800]).toBe(1);
    expect(s0[705599]).toBe(352800);
    const s1 = segmentAudio(audio, 1, seg);
    expect(s1[0]).toBe(353280 - 352800 + 1);
    expect(s1[400000 - 480 - 1]).toBe(400000);
    expect(s1[400000 - 480]).toBe(0);
  });
});

describe('transkun heads', () => {
  it('gathers [begin, end, begin * end] rows in track order', () => {
    const T = 3;
    const ctx = Float32Array.from({ length: 2 * T * CTX_DIM }, (_, i) => i % 7);
    const { attr, rows } = gatherAttr([[[0, 2]], [[1, 1]]], ctx, T);
    expect(rows).toBe(2);
    const a = ctx[0 * CTX_DIM + 5];
    const b = ctx[2 * CTX_DIM + 5];
    expect([attr[5], attr[CTX_DIM + 5], attr[2 * CTX_DIM + 5]]).toEqual([a, b, a * b]);
    const c = ctx[(T + 1) * CTX_DIM + 3];
    expect([attr[ATTR_DIM + 3], attr[ATTR_DIM + 2 * CTX_DIM + 3]]).toEqual([c, c * c]);
  });

  it('turns offset logits into sub-frame shifts in [-0.5, 0.5], continuous where the closed form takes over', () => {
    expect(ofValue(0)).toBe(0);
    const edge = Math.log(0.501 / 0.499);
    expect(Math.abs(ofValue(edge - 1e-6) - ofValue(edge + 1e-6))).toBeLessThan(1e-6);
    expect(ofValue(40)).toBeCloseTo(0.5, 1);
    expect(ofValue(-40)).toBeCloseTo(-0.5, 1);
    expect(ofValue(3)).toBeCloseTo(-ofValue(-3), 12);
    expect(ofValue(3)).toBeGreaterThan(0.1);
  });

  it('builds events with the head velocity, presence rules and the resume frame', () => {
    const symbols = Int32Array.from([-64, 60]);
    const vel = new Float32Array(3 * 128);
    vel[0 * 128 + 0] = 9;
    vel[1 * 128 + 80] = 9;
    vel[2 * 128 + 127] = 9;
    const of = Float32Array.from([0, 0, -1, -1, 0, 0, -1, -1, 0, 0, 1, 1]);
    const startPos = new Int32Array(2);
    const out = segmentEvents([[[400, 689]], [[0, 10], [500, 600]]], symbols, vel, of, 100, seg, startPos);
    expect(out.map((e) => [e.pitch, e.velocity, e.hasOnset, e.hasOffset])).toEqual([
      [60, 80, false, true],
      [-64, 1, true, false],
      [60, 127, true, true],
    ]);
    expect(out[0].start).toBeCloseTo(100, 9);
    expect(out[2].end).toBeCloseTo(100 + (600 * 1024) / 44100, 9);
    expect(Array.from(startPos)).toEqual([0, 600 - 345]);
  });
});

describe('transkun seams', () => {
  it('replaces on a new onset, extends a continuation, drops an orphan continuation', () => {
    const by = new Map<number, TkEvent[]>();
    mergeSegment([ev(60, 1, 3, true, false), ev(62, 1, 2)], by);
    mergeSegment([ev(60, 2, 5, false, true), ev(62, 1.5, 2.5, true, true), ev(64, 4, 5, false, true)], by);
    expect(by.get(60)).toEqual([ev(60, 1, 5, true, true)]);
    expect(by.get(62)).toEqual([ev(62, 1.5, 2.5)]);
    expect(by.get(64)).toEqual([]);
  });

  it('closes the last event at the end, drops open ones and cuts overlaps', () => {
    const by = new Map<number, TkEvent[]>([
      [60, [ev(60, 0, 2), ev(60, 1, 3, true, false), ev(60, 4, 6, true, false)]],
      [61, [ev(61, 0, 1)]],
    ]);
    expect(finishEvents(by)).toEqual([ev(61, 0, 1), ev(60, 0, 2), ev(60, 4, 6)]);
    const cut = finishEvents(new Map([[60, [ev(60, 0, 2), ev(60, 1, 3)]]]));
    expect(cut.map((e) => [e.start, e.end])).toEqual([
      [0, 1],
      [1, 3],
    ]);
  });
});
