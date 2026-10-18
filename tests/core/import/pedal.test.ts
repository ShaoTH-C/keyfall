import { describe, expect, it } from 'vitest';
import { importScore } from '../../../src/core/import/index.ts';
import { readMidi } from '../../../src/core/midi/index.ts';
import { noteOff, noteOn, program, tempo, timeSignature, trackName, writeSmf, type SmfEvent } from '../../../src/core/midi/smf.ts';
import { rng } from '../notation/engrave/random.ts';
import { expectConsistent } from './consistent.ts';

// one tick is 1 ms at 120 bpm
const PPQ = 500;
const note = (tick: number, len: number, pitch: number, ch = 0, vel = 80): SmfEvent[] => [noteOn(tick, ch, pitch, vel), noteOff(tick + len, ch, pitch)];
// rank 2: after the note-offs, before the note-ons
const cc64 = (tick: number, value: number, ch = 0): SmfEvent => ({ tick, rank: 2, data: [0xb0 | ch, 64, value] });
const conductor = (...extra: SmfEvent[]) => [trackName(0, 'Song'), timeSignature(0, 4, 4), tempo(0, 120), ...extra];
const load = (tracks: SmfEvent[][], ppq = PPQ) => importScore(writeSmf(ppq, tracks), 'test.mid');
const melody = [...note(0, 1000, 72), ...note(1000, 1000, 74), ...note(2000, 1000, 76)];

describe('sustain pedal from CC64', () => {
  it('reads down/up pairs on a second track as spans in seconds, a re-pedal as two spans', () => {
    const s = load([conductor(), melody, [trackName(0, 'pedal'), cc64(0, 127), cc64(1000, 0), cc64(1000, 127), cc64(2500, 0)]]);
    expect(s.source.rhythm).toBeDefined();
    expect(s.source.pedal).toEqual([
      { on: 0, off: 1 },
      { on: 1, off: 2.5 },
    ]);
  });

  it('finds the controller events in the reader with their tick, channel and track', () => {
    const f = readMidi(writeSmf(PPQ, [conductor(), melody, [cc64(250, 100, 3)]]));
    expect(f.tracks[2].events.filter((e) => (e.status & 0xf0) === 0xb0).map((e) => [e.tick, e.status, ...e.data])).toEqual([[250, 0xb3, 64, 100]]);
    expect(f.tracks[1].events.some((e) => (e.status & 0xf0) === 0xb0)).toBe(false);
  });

  it("follows the notes' clock through the tempo map, on the engine path too", () => {
    const s = load([[tempo(0, 60), tempo(960, 120)], [...note(480, 960, 60), cc64(480, 127), cc64(1440, 0)]], 480);
    expect(s.source.rhythm).toBeUndefined();
    expect(s.source.pedal).toEqual([{ on: 1, off: 2.5 }]);
    expect(s.source.notes[0]).toMatchObject({ onset: 1, offset: 2.5 });
  });

  it('counts seconds from the start of a pickup bar, like the notes', () => {
    const s = load([[timeSignature(0, 1, 4), timeSignature(500, 4, 4), tempo(0, 120)], [...note(0, 500, 67), ...note(500, 2000, 72), cc64(0, 127), cc64(1500, 0)]]);
    expect(s.source.rhythm!.pickupTicks).toBe(960);
    expect(s.source.rhythm!.notes[0]).toMatchObject({ start: -960, srcOnset: 0 });
    expect(s.source.pedal).toEqual([{ on: 0, off: 1.5 }]);
  });

  it("ends a down without an up at the last note's offset and drops a down after it", () => {
    expect(load([conductor(), [...melody, cc64(500, 127)]]).source.pedal).toEqual([{ on: 0.5, off: 3 }]);
    expect(load([conductor(), [...melody, cc64(3000, 127)]]).source.pedal).toBeUndefined();
    expect(load([conductor(), [...melody, cc64(3100, 127), cc64(4000, 0)]]).source.pedal).toBeUndefined();
    expect(load([conductor(), [...melody, cc64(2000, 127), cc64(4000, 0)]]).source.pedal).toEqual([{ on: 2, off: 4 }]);
  });

  it('drops spans under 50 ms', () => {
    const s = load([conductor(), [...melody, cc64(100, 127), cc64(120, 0), cc64(1000, 127), cc64(1049, 0), cc64(2000, 127), cc64(2050, 0)]]);
    expect(s.source.pedal).toEqual([{ on: 2, off: 2.05 }]);
  });

  it('reads 64 as down and 63 as up', () => {
    const s = load([conductor(), [...melody, cc64(0, 64), cc64(500, 63), cc64(1000, 63), cc64(1500, 1), cc64(2000, 64), cc64(2500, 0)]]);
    expect(s.source.pedal).toEqual([
      { on: 0, off: 0.5 },
      { on: 2, off: 2.5 },
    ]);
  });

  it('keeps one state per channel inside a track and ignores repeated downs and ups', () => {
    const events = [cc64(0, 127), cc64(100, 0, 1), cc64(200, 100), cc64(500, 0), cc64(600, 0), cc64(700, 127, 1), cc64(800, 0), cc64(900, 0, 1)];
    expect(load([conductor(), [...melody, ...events]]).source.pedal).toEqual([
      { on: 0, off: 0.5 },
      { on: 0.7, off: 0.9 },
    ]);
  });

  it('joins overlapping spans of several tracks and leaves touching ones apart', () => {
    const s = load([
      conductor(),
      [...melody, cc64(0, 127), cc64(1000, 0), cc64(1500, 127), cc64(2000, 0)],
      [cc64(500, 127), cc64(1500, 0)],
      [cc64(600, 127), cc64(700, 0), cc64(2000, 127), cc64(2600, 0)],
    ]);
    expect(s.source.pedal).toEqual([
      { on: 0, off: 1.5 },
      { on: 1.5, off: 2 },
      { on: 2, off: 2.6 },
    ]);
  });

  it('ignores pedal on percussion and on the channels of dropped non-piano parts', () => {
    const s = load([
      conductor(),
      [trackName(0, 'Drums'), ...note(0, 100, 36, 9), cc64(0, 127, 9), cc64(1000, 0, 9)],
      [trackName(0, 'Strings'), program(0, 2, 48), ...note(0, 1000, 67, 2), cc64(0, 127, 2), cc64(2000, 0, 2)],
      [trackName(0, 'RH'), program(0, 0, 0), ...note(0, 1000, 72), cc64(500, 127), cc64(1000, 0)],
      [trackName(0, 'LH'), ...note(0, 1000, 48, 1)],
    ]);
    expect(s.hints.warnings).toEqual(['1 percussion notes (MIDI channel 10) ignored', '1 non-piano tracks ignored']);
    expect(s.source.pedal).toEqual([{ on: 0.5, off: 1 }]);
  });

  it('leaves pedal out when the file has none, on both paths', () => {
    const grid = load([conductor(), melody]);
    expect(grid.source.rhythm).toBeDefined();
    expect('pedal' in grid.source).toBe(false);
    const engine = load([[tempo(0, 120)], melody]);
    expect(engine.source.rhythm).toBeUndefined();
    expect('pedal' in engine.source).toBe(false);
  });

  it('passes velocities through to NoteInput.velocity on both paths', () => {
    const tracks = (first: SmfEvent[]) => [first, [...note(0, 1000, 60, 0, 1), ...note(1000, 1000, 62, 0, 64), ...note(2000, 1000, 64, 0, 127)]];
    const grid = load(tracks(conductor()));
    expect(grid.source.rhythm).toBeDefined();
    expect(grid.source.notes.map((n) => n.velocity)).toEqual([1, 64, 127]);
    expect(grid.source.rhythm!.notes.map((n) => n.velocity)).toEqual([1, 64, 127]);
    const engine = load(tracks([tempo(0, 120)]));
    expect(engine.source.rhythm).toBeUndefined();
    expect(engine.source.notes.map((n) => n.velocity)).toEqual([1, 64, 127]);
  });
});

describe('sustain pedal: edges, properties, size', () => {
  const spans = (s: ReturnType<typeof load>) => s.source.pedal ?? [];

  it('holds over a single note and over a whole two-bar piece', () => {
    expect(load([conductor(), [...note(0, 1000, 60), cc64(0, 127), cc64(1000, 0)]]).source.pedal).toEqual([{ on: 0, off: 1 }]);
    const bars = [...note(0, 2000, 60), ...note(0, 2000, 64), ...note(2000, 2000, 62), ...note(2000, 2000, 65)];
    const s = load([conductor(), [...bars, cc64(0, 127)]]);
    expect(s.source.rhythm!.measures).toBe(2);
    expect(s.source.pedal).toEqual([{ on: 0, off: 4 }]);
  });

  it('shares the clock of the notes through a tempo change on the trusted grid', () => {
    const s = load([[timeSignature(0, 4, 4), tempo(0, 60), tempo(1000, 120)], [...note(0, 500, 60), ...note(1000, 500, 62), ...note(2000, 500, 64), cc64(1000, 127), cc64(2500, 0)]]);
    const r = s.source.rhythm!;
    expectConsistent(r);
    expect(s.source.pedal).toEqual([{ on: r.notes[1].srcOnset, off: r.notes[2].srcOffset }]);
    expect(s.source.pedal).toEqual([{ on: 2, off: 3.5 }]);
  });

  it('ignores an up before any down and the reset to 0 that sequencers write at the start', () => {
    expect(load([conductor(), [...melody, cc64(0, 0), cc64(500, 0), cc64(1000, 127), cc64(2000, 0)]]).source.pedal).toEqual([{ on: 1, off: 2 }]);
  });

  it('closes on an up that shares its tick with a repeated down, as a synth would', () => {
    expect(load([conductor(), [...melody, cc64(0, 127), cc64(1000, 127), cc64(1000, 0)]]).source.pedal).toEqual([{ on: 0, off: 1 }]);
  });

  it('reads a controller ramp as one span, from the first value of 64 to the first below it', () => {
    const ramp: SmfEvent[] = [];
    for (let i = 0; i <= 127; i++) ramp.push(cc64(i * 10, i));
    for (let i = 127; i >= 0; i--) ramp.push(cc64(1280 + (127 - i) * 10, i));
    expect(load([conductor(), [...melody, ...ramp]]).source.pedal).toEqual([{ on: 0.64, off: 1.92 }]);
  });

  it('splits a format-0 file by channel and counts pedal on a channel without notes', () => {
    const bytes = writeSmf(PPQ, [[...conductor(), ...note(0, 2000, 72, 0), ...note(0, 2000, 48, 1), cc64(500, 127, 1), cc64(1000, 0, 1), cc64(1200, 127, 2), cc64(1600, 0, 2), cc64(0, 127, 9), cc64(2000, 0, 9)]]);
    bytes[9] = 0;
    const s = importScore(bytes, 'f0.mid');
    expect(s.source.notes.map((n) => [n.pitch, n.hand])).toEqual([
      [48, 'L'],
      [72, 'R'],
    ]);
    expect(s.source.pedal).toEqual([
      { on: 0.5, off: 1 },
      { on: 1.2, off: 1.6 },
    ]);
  });

  it('does not depend on the order of pedal tracks and leaves the bytes alone', () => {
    const a = [cc64(0, 127), cc64(1500, 0)];
    const b = [cc64(1000, 127, 1), cc64(2600, 0, 1), cc64(2800, 127, 1)];
    const bytes = writeSmf(PPQ, [conductor(), melody, a, b]);
    const copy = bytes.slice();
    const first = importScore(bytes, 'x.mid');
    expect(bytes).toEqual(copy);
    expect(importScore(bytes, 'x.mid')).toEqual(first);
    expect(importScore(writeSmf(PPQ, [conductor(), melody, b, a]), 'x.mid').source.pedal).toEqual(first.source.pedal);
    expect(first.source.pedal).toEqual([
      { on: 0, off: 2.6 },
      { on: 2.8, off: 3 },
    ]);
  });

  it('gives sorted, disjoint spans of 50 ms or more from random pedal on three tracks', () => {
    for (let seed = 1; seed <= 5; seed++) {
      const r = rng(seed);
      const track = () => Array.from({ length: 200 }, () => cc64(Math.floor(r() * 3200), Math.floor(r() * 128), Math.floor(r() * 2)));
      const s = load([conductor(), melody, track(), track(), track()]);
      const p = spans(s);
      expect(p.length).toBeGreaterThan(0);
      for (let i = 0; i < p.length; i++) {
        expect(p[i].on).toBeGreaterThanOrEqual(0);
        expect(p[i].on).toBeLessThan(3);
        expect(p[i].off - p[i].on).toBeGreaterThanOrEqual(0.05 - 1e-9);
        if (i) expect(p[i].on).toBeGreaterThanOrEqual(p[i - 1].off);
      }
    }
  });

  it('gives a score or an error, never a crash or NaN, when the file is cut at any byte', () => {
    const whole = writeSmf(PPQ, [conductor(), melody, [cc64(0, 127), cc64(1000, 0), cc64(1000, 127), cc64(2500, 0)]]);
    let scores = 0;
    let errors = 0;
    for (let k = 0; k <= whole.length; k++) {
      try {
        const s = importScore(whole.subarray(0, k), 'cut.mid');
        scores++;
        for (const x of spans(s)) expect(Number.isFinite(x.on) && Number.isFinite(x.off) && x.off > x.on).toBe(true);
      } catch (e) {
        errors++;
        expect(e).toBeInstanceOf(Error);
        expect((e as Error).message).not.toBe('');
      }
    }
    expect(scores).toBeGreaterThan(0);
    expect(errors).toBeGreaterThan(0);
  });

  it('imports 3000 notes over five minutes with a pedal change on every beat well under a second', () => {
    const notes: SmfEvent[] = [];
    const pedal: SmfEvent[] = [];
    for (let i = 0; i < 3000; i++) notes.push(...note(Math.round((i * 96) / 120) * 120, 90, 48 + (i % 36)));
    for (let b = 0; b < 600; b++) pedal.push(cc64(b * 480, 0), cc64(b * 480, 127));
    const bytes = writeSmf(480, [conductor(), notes, pedal]);
    const t0 = performance.now();
    const s = importScore(bytes, 'big.mid');
    const ms = performance.now() - t0;
    expect(s.source.rhythm).toBeDefined();
    expect(s.source.notes.length).toBe(3000);
    expect(spans(s).length).toBe(600);
    expect(spans(s)[599]).toEqual({ on: 299.5, off: Math.max(...s.source.notes.map((n) => n.offset)) });
    expect(ms).toBeLessThan(1000);
  });
});
