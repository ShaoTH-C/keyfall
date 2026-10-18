import { describe, expect, it } from 'vitest';
import type { QNote, ScoreModel } from '../../../src/core/contracts.ts';
import { TPQ } from '../../../src/core/contracts.ts';
import { due, LOOKAHEAD, toClock, toScore, Transport } from '../../../src/web/player/schedule.ts';
import type { Anchor, Sink } from '../../../src/web/player/schedule.ts';
import { buildTimeline } from '../../../src/web/player/timeline.ts';
import type { PlayNote, Timeline } from '../../../src/web/player/timeline.ts';

const play = (pitch: number, start: number, end: number): PlayNote => ({ id: pitch, pitch, start, end, velocity: 80, staff: 1 });

interface Voice {
  note: PlayNote;
  on: number;
  off: number;
  cut: number | null;
}

class FakeSink implements Sink {
  t = 100;
  latency = 0;
  voices: Voice[] = [];
  silences = 0;
  now(): number {
    return this.t;
  }
  heard(): number {
    return this.t - this.latency;
  }
  noteOn(note: PlayNote, on: number, off: number): void {
    this.voices.push({ note, on, off, cut: null });
  }
  silence(): void {
    this.silences++;
    for (const v of this.voices) if (v.cut === null && v.off > this.t) v.cut = this.t;
  }
  ahead = 0;
  retime(off: (n: PlayNote) => number): number {
    const t = this.t + this.ahead;
    for (const v of this.voices) {
      if (v.cut !== null) continue;
      if (v.on > t) v.cut = this.t;
      else if (v.off > t) v.off = Math.max(t, off(v.note));
    }
    return t;
  }
}

class Manual {
  fn: (() => void) | null = null;
  every = (fn: () => void) => {
    this.fn = fn;
    return () => {
      this.fn = null;
    };
  };
}

function run(sink: FakeSink, timer: Manual, seconds: number, step = 0.05): void {
  for (let i = 0; i < Math.round(seconds / step); i++) {
    sink.t += step;
    timer.fn?.();
  }
}

function grid(count: number, every: number, len: number): Timeline {
  const notes: QNote[] = [];
  for (let i = 0; i < count; i++)
    notes.push({ id: i, pitch: 40 + (i % 40), start: i * every, end: i * every + len, staff: 1, voice: 1, velocity: 80, spelling: { step: 'C', alter: 0, octave: 4 } });
  const m: ScoreModel = {
    title: '',
    timeSignature: [4, 4],
    pickupTicks: 0,
    measures: 1,
    tempos: [{ tick: 0, bpm: 120 }],
    keys: [],
    notes,
    clefs: [],
    ottavas: [],
  };
  return buildTimeline(m);
}

describe('due', () => {
  const notes = [play(60, 0, 0.5), play(62, 0.1, 0.5), play(64, 0.25, 1), play(65, 0.3, 1), play(67, 1, 2)];

  it('takes the notes starting before the look-ahead horizon, at exact clock times', () => {
    const a: Anchor = { clock: 10, score: 0, speed: 1 };
    const r = due(notes, 0, a, 10);
    expect(r.items.map((s) => s.note.pitch)).toEqual([60, 62]);
    expect(r.items.map((s) => s.on)).toEqual([10, 10.1]);
    expect(r.next).toBe(2);
    expect(due(notes, r.next, a, 10.05).items).toEqual([]);
    const r2 = due(notes, r.next, a, 10.06);
    expect(r2.items.map((s) => s.note.pitch)).toEqual([64]);
    expect(r2.items[0].on).toBeCloseTo(10.25, 12);
  });

  it('scales the timeline by speed', () => {
    const slow: Anchor = { clock: 10, score: 0, speed: 0.5 };
    const r = due(notes, 0, slow, 10, LOOKAHEAD);
    expect(r.items.map((s) => s.note.pitch)).toEqual([60]);
    expect(r.items[0].off).toBeCloseTo(11, 12);
    const fast: Anchor = { clock: 10, score: 0, speed: 1.5 };
    const f = due(notes, 0, fast, 10);
    expect(f.items.map((s) => s.note.pitch)).toEqual([60, 62, 64]);
    expect(f.items[2].on).toBeCloseTo(10 + 0.25 / 1.5, 12);
    expect(f.items[2].off).toBeCloseTo(10 + 1 / 1.5, 12);
  });

  it('skips notes a stalled timer is late for instead of bunching them', () => {
    const a: Anchor = { clock: 10, score: 0, speed: 1 };
    const r = due(notes, 0, a, 10.28);
    expect(r.items.map((s) => s.note.pitch)).toEqual([64, 65]);
    expect(r.items[0].on).toBeCloseTo(10.28, 12);
  });

  it('maps both ways', () => {
    const a: Anchor = { clock: 3, score: 7, speed: 0.75 };
    expect(toScore(a, toClock(a, 9.5))).toBeCloseTo(9.5, 12);
  });
});

describe('Transport', () => {
  it('schedules every note once, on time, through to the end', () => {
    const sink = new FakeSink();
    const timer = new Manual();
    const tl = grid(30, TPQ / 4, TPQ / 8);
    const tr = new Transport(sink, tl, timer.every);
    const states: boolean[] = [];
    tr.onState = (p) => states.push(p);
    tr.play();
    const t0 = sink.t + 0.05;
    run(sink, timer, tl.duration + 0.5);
    expect(sink.voices).toHaveLength(30);
    sink.voices.forEach((v, i) => expect(v.on).toBeCloseTo(t0 + tl.notes[i].start, 9));
    expect(states).toEqual([true, false]);
    expect(tr.playing).toBe(false);
    expect(tr.position()).toBe(tl.duration);
  });

  it('plays at half speed with the pitch untouched: only the clock times stretch', () => {
    const sink = new FakeSink();
    const timer = new Manual();
    const tl = grid(8, TPQ, TPQ / 2);
    const tr = new Transport(sink, tl, timer.every);
    tr.setSpeed(0.5);
    tr.play();
    const t0 = sink.t + 0.05;
    run(sink, timer, 2 * tl.duration + 0.5);
    expect(sink.voices).toHaveLength(8);
    sink.voices.forEach((v, i) => {
      expect(v.on).toBeCloseTo(t0 + 2 * tl.notes[i].start, 9);
      expect(v.off - v.on).toBeCloseTo(2 * (tl.notes[i].end - tl.notes[i].start), 9);
    });
  });

  it('seeks while playing: silences, then continues from the new position', () => {
    const sink = new FakeSink();
    const timer = new Manual();
    const tl = grid(40, TPQ / 2, TPQ / 4);
    const tr = new Transport(sink, tl, timer.every);
    tr.play();
    run(sink, timer, 1);
    const before = sink.voices.length;
    tr.seek(5);
    expect(sink.silences).toBe(1);
    expect(tr.position()).toBe(5);
    run(sink, timer, 0.6);
    const after = sink.voices.slice(before);
    expect(after[0].note.start).toBe(tl.notes.find((n) => n.start >= 5)?.start);
    expect(after.every((v) => v.note.start >= 5)).toBe(true);
  });

  it('changes speed mid-note without restarting the notes that already sound', () => {
    const sink = new FakeSink();
    const timer = new Manual();
    const tl = grid(20, TPQ / 2, TPQ);
    const tr = new Transport(sink, tl, timer.every);
    tr.play();
    run(sink, timer, 1.02);
    const pos = tr.position();
    tr.setSpeed(0.5);
    expect(tr.position()).toBeCloseTo(pos, 9);
    run(sink, timer, 30);
    const kept = sink.voices.filter((v) => v.cut === null);
    const ids = kept.map((v) => v.note.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(tl.notes.map((n) => n.id));
    const late = kept.filter((v) => v.note.start > pos + 0.01);
    for (let i = 1; i < late.length; i++) expect(late[i].on - late[i - 1].on).toBeCloseTo(2 * (late[i].note.start - late[i - 1].note.start), 9);
  });

  it('neither repeats nor loses the notes the sink keeps just past now on a speed change', () => {
    const sink = new FakeSink();
    sink.ahead = 0.02;
    const timer = new Manual();
    const tl = grid(200, TPQ / 16, TPQ / 16);
    const tr = new Transport(sink, tl, timer.every);
    tr.play();
    run(sink, timer, 1.01);
    tr.setSpeed(1.5);
    run(sink, timer, 1);
    tr.setSpeed(0.75);
    run(sink, timer, 20);
    const kept = sink.voices.filter((v) => v.cut === null).map((v) => v.note.id);
    expect(new Set(kept).size).toBe(kept.length);
    expect(kept).toEqual(tl.notes.map((n) => n.id));
  });

  it('plays nothing from before the start position when the speed changes during the start lead', () => {
    const sink = new FakeSink();
    sink.ahead = 0.015;
    const timer = new Manual();
    const tl = grid(200, TPQ / 16, TPQ / 16);
    const tr = new Transport(sink, tl, timer.every);
    tr.seek(1);
    tr.play();
    tr.setSpeed(1.5);
    run(sink, timer, 10);
    const kept = sink.voices.filter((v) => v.cut === null).map((v) => v.note);
    expect(kept.filter((n) => n.start < 1)).toEqual([]);
    expect(kept.map((n) => n.id)).toEqual(tl.notes.filter((n) => n.start >= 1).map((n) => n.id));
  });

  it('plays nothing twice when a second speed change comes before the first one cutoff', () => {
    const sink = new FakeSink();
    sink.ahead = 0.02;
    const timer = new Manual();
    const tl = grid(200, TPQ / 16, TPQ / 16);
    const tr = new Transport(sink, tl, timer.every);
    tr.setSpeed(1.5);
    tr.play();
    run(sink, timer, 1.01);
    tr.setSpeed(0.5);
    sink.t += 0.002;
    tr.setSpeed(1);
    run(sink, timer, 20);
    const kept = sink.voices.filter((v) => v.cut === null).map((v) => v.note.id);
    expect(new Set(kept).size).toBe(kept.length);
    expect(kept).toEqual(tl.notes.map((n) => n.id));
  });

  it('does not skip notes a stalled timer never handed over when the speed changes', () => {
    const sink = new FakeSink();
    sink.ahead = 0.02;
    const timer = new Manual();
    const tl = grid(300, TPQ / 32, TPQ / 32);
    const tr = new Transport(sink, tl, timer.every);
    tr.play();
    run(sink, timer, 1);
    sink.t += 0.21;
    tr.setSpeed(1.25);
    run(sink, timer, 20);
    const kept = sink.voices.filter((v) => v.cut === null).map((v) => v.note.id);
    expect(new Set(kept).size).toBe(kept.length);
    expect(kept).toEqual(tl.notes.map((n) => n.id));
  });

  it('keeps the position in seconds when the score changes while playing', () => {
    const sink = new FakeSink();
    const timer = new Manual();
    const a = grid(40, TPQ / 2, TPQ / 4);
    const tr = new Transport(sink, a, timer.every);
    tr.play();
    run(sink, timer, 2);
    const pos = tr.position();
    tr.setTimeline(grid(40, TPQ / 2, TPQ / 4));
    expect(sink.silences).toBe(0);
    const b = grid(30, TPQ / 3, TPQ / 4);
    const n = sink.voices.length;
    tr.setTimeline(b);
    expect(sink.silences).toBe(1);
    expect(tr.playing).toBe(true);
    expect(tr.position()).toBeCloseTo(pos, 9);
    run(sink, timer, 0.5);
    expect(sink.voices[n].note.start).toBeGreaterThanOrEqual(pos);
  });

  it('stops at the end of a shorter new score', () => {
    const sink = new FakeSink();
    const timer = new Manual();
    const tr = new Transport(sink, grid(40, TPQ, TPQ / 2), timer.every);
    tr.play();
    run(sink, timer, 5);
    const short = grid(2, TPQ / 4, TPQ / 4);
    tr.setTimeline(short);
    expect(tr.playing).toBe(false);
    expect(tr.position()).toBe(short.duration);
    tr.play();
    expect(tr.position()).toBe(0);
  });

  it('pauses, resumes where it was, and stops back to 0', () => {
    const sink = new FakeSink();
    const timer = new Manual();
    const tl = grid(40, TPQ / 2, TPQ / 4);
    const tr = new Transport(sink, tl, timer.every);
    tr.play();
    run(sink, timer, 1.5);
    tr.pause();
    const p = tr.position();
    expect(p).toBeCloseTo(1.45, 9);
    expect(timer.fn).toBeNull();
    run(sink, timer, 3);
    expect(tr.position()).toBe(p);
    tr.play();
    run(sink, timer, 0.3);
    expect(tr.position()).toBeCloseTo(p + 0.25, 9);
    tr.stop();
    expect(tr.position()).toBe(0);
    expect(tr.playing).toBe(false);
  });

  it('reports the heard position behind the scheduling clock by the output latency', () => {
    const sink = new FakeSink();
    sink.latency = 0.04;
    const timer = new Manual();
    const tr = new Transport(sink, grid(40, TPQ / 2, TPQ / 4), timer.every);
    tr.play();
    run(sink, timer, 1);
    expect(tr.position() - tr.heardPosition()).toBeCloseTo(0.04, 9);
  });

  it('keeps the drawn position continuous across a speed change (audio already queued keeps the old speed)', () => {
    const sink = new FakeSink();
    sink.latency = 0.04;
    const timer = new Manual();
    const tr = new Transport(sink, grid(40, TPQ / 2, TPQ / 4), timer.every);
    tr.play();
    run(sink, timer, 1);
    const h0 = tr.heardPosition();
    tr.setSpeed(2);
    expect(tr.heardPosition()).toBeCloseTo(h0, 9);
    sink.t += 0.02;
    expect(tr.heardPosition()).toBeCloseTo(h0 + 0.02, 9);
    sink.t += 0.08;
    expect(tr.heardPosition()).toBeCloseTo(h0 + 0.04 + 0.06 * 2, 9);
  });

  it('refuses a new sink while playing', () => {
    const tr = new Transport(new FakeSink(), grid(4, TPQ, TPQ), new Manual().every);
    tr.play();
    expect(() => tr.setSink(new FakeSink())).toThrow();
  });
});
