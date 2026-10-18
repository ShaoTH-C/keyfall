import { describe, expect, it } from 'vitest';
import { TPQ } from '../../../src/core/contracts.ts';
import { makeGrid, mod } from '../../../src/core/arrange/grid.ts';
import { estimateKey, keyName, keyOf, signatureFifths } from '../../../src/core/arrange/key.ts';
import { anchorOf, bottom, byTime, eventsOf, spanOf, top } from '../../../src/core/arrange/events.ts';
import { barGrid } from '../../../src/core/notation/pitch/index.ts';
import { ctxOf, notesOf } from './fixtures.ts';

describe('grid', () => {
  it('mod is never negative', () => {
    expect(mod(-1, 12)).toBe(11);
    expect(mod(25, 12)).toBe(1);
  });

  it('bars match the pitch stage bar grid, pickups included', () => {
    for (const [time, pickup] of [
      [[4, 4], 0],
      [[4, 4], 480],
      [[4, 4], 3840],
      [[4, 4], 4320],
      [[3, 4], 960],
      [[6, 8], 1440],
    ] as [[number, number], number][]) {
      const g = makeGrid(ctxOf(time, 100, pickup));
      const ref = barGrid({ timeSignature: time, pickupTicks: pickup, measures: 6 }, 5 * g.bar).starts;
      ref.slice(0, -1).forEach((s, b) => {
        expect(g.barStart(b)).toBe(s);
        expect(g.barOf(s)).toBe(b);
        expect(g.barOf(ref[b + 1] - 1)).toBe(b);
      });
      expect(g.barOf(ref[0] - 100)).toBe(0);
    }
  });

  it('metric weights: bar, half bar only in four-beat metres, beat, subdivisions', () => {
    const g = makeGrid(ctxOf([4, 4]));
    expect([0, 2 * TPQ, TPQ, TPQ / 2, TPQ / 3, TPQ / 4, TPQ / 8].map((t) => g.weight(t))).toEqual([1, 0.8, 0.6, 0.4, 0.3, 0.2, 0.1]);
    expect(g.strongUnit).toBe(2 * TPQ);
    const six = makeGrid(ctxOf([6, 8]));
    expect([0, 1.5 * TPQ, TPQ / 2, TPQ / 4].map((t) => six.weight(t))).toEqual([1, 0.6, 0.4, 0.2]);
    expect(six.strongUnit).toBe(six.bar);
    const pick = makeGrid(ctxOf([4, 4], 100, TPQ));
    expect(pick.weight(-TPQ)).toBe(0.6);
    expect(pick.weight(0)).toBe(1);
  });

  it('seconds follow the tempo map, before its first entry too', () => {
    const g = makeGrid({ ...ctxOf([4, 4], 60), tempos: [{ tick: 0, bpm: 60 }, { tick: 4 * TPQ, bpm: 120 }] });
    expect(g.seconds(4 * TPQ)).toBeCloseTo(4);
    expect(g.seconds(8 * TPQ)).toBeCloseTo(6);
    expect(g.seconds(-TPQ)).toBeCloseTo(-1);
    expect(g.bpm(0, 4 * TPQ)).toBe(60);
    expect(g.bpm(0, 16 * TPQ)).toBe(120);
    expect(makeGrid({ ...ctxOf(), tempos: [] }).bpm(0, TPQ)).toBe(120);
  });
});

describe('key', () => {
  it('finds major and minor keys from a pitch-class profile', () => {
    const scale = (tonic: number, steps: number[]) => notesOf(steps.map((s, i) => [tonic + s, i, 1, 1] as [number, number, number, 1]));
    expect(estimateKey(scale(60, [0, 2, 4, 5, 7, 9, 11, 12, 7, 4, 0])).fifths).toBe(0);
    const fs = estimateKey(scale(66, [0, 2, 4, 5, 7, 9, 11, 12, 7, 4, 0]));
    expect([fs.tonic, fs.mode, fs.fifths]).toEqual([6, 'major', 6]);
    const am = estimateKey(scale(57, [0, 2, 3, 5, 7, 8, 10, 12, 7, 3, 0, 0]));
    expect([am.tonic, am.mode, am.fifths]).toEqual([9, 'minor', 0]);
    expect(estimateKey([]).fifths).toBe(0);
  });

  it('names keys and signatures', () => {
    expect(signatureFifths(1, 'major')).toBe(-5);
    expect(signatureFifths(3, 'minor')).toBe(6);
    expect(keyName(keyOf(6, 'major'))).toBe('F♯ 大调');
    expect(keyName(keyOf(2, 'minor'))).toBe('D 小调');
    expect([...keyOf(7, 'major').scale].sort((a, b) => a - b)).toEqual([0, 2, 4, 6, 7, 9, 11]);
  });
});

describe('events', () => {
  it('groups one staff by onset, low to high, with anchors per hand', () => {
    const ns = notesOf([
      [67, 0, 1, 1],
      [60, 0, 1, 1],
      [64, 0, 1, 1],
      [48, 0, 1, 2],
      [72, 1, 1, 1],
    ]);
    const rh = eventsOf(ns, 1);
    expect(rh.map((e) => e.notes.map((n) => n.pitch))).toEqual([[60, 64, 67], [72]]);
    expect([top(rh[0]).pitch, bottom(rh[0]).pitch, spanOf(rh[0]), anchorOf(rh[0]).pitch]).toEqual([67, 60, 7, 67]);
    expect(anchorOf(eventsOf(ns, 2)[0]).pitch).toBe(48);
    expect([...ns].sort(byTime).map((n) => n.pitch)).toEqual([60, 64, 67, 48, 72]);
  });
});
