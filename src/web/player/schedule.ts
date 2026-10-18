import type { PlayNote, Timeline } from './timeline.ts';
import { lowerBound, upperBound } from './timeline.ts';

export const LOOKAHEAD = 0.2;
const INTERVAL_MS = 50;
const LEAD = 0.05;
const LATE = 0.05;

const SPEED_MIN = 0.25;
const SPEED_MAX = 4;

export interface Anchor {
  clock: number;
  score: number;
  speed: number;
}

export const toScore = (a: Anchor, clock: number) => a.score + (clock - a.clock) * a.speed;
export const toClock = (a: Anchor, score: number) => a.clock + (score - a.score) / a.speed;

export interface Sink {
  now(): number;
  heard(): number;
  noteOn(note: PlayNote, on: number, off: number): void;
  silence(): void;
  // returns the clock time the change takes effect, voices starting later are dropped
  retime(off: (note: PlayNote) => number): number;
}

export interface Scheduled {
  note: PlayNote;
  on: number;
  off: number;
}

export function due(notes: PlayNote[], next: number, anchor: Anchor, now: number, lookAhead = LOOKAHEAD): { items: Scheduled[]; next: number } {
  const horizon = toScore(anchor, now + lookAhead);
  const items: Scheduled[] = [];
  let i = next;
  for (; i < notes.length && notes[i].start < horizon; i++) {
    const n = notes[i];
    const on = toClock(anchor, n.start);
    if (on < now - LATE) continue;
    items.push({ note: n, on: Math.max(on, now), off: toClock(anchor, n.end) });
  }
  return { items, next: i };
}

export class ClockSink implements Sink {
  now(): number {
    return performance.now() / 1000;
  }
  heard(): number {
    return this.now();
  }
  noteOn(): void {}
  silence(): void {}
  retime(): number {
    return this.now();
  }
}

export type Every = (fn: () => void, ms: number) => () => void;

const interval: Every = (fn, ms) => {
  const id = setInterval(fn, ms);
  return () => clearInterval(id);
};

function sameNotes(a: PlayNote[], b: PlayNote[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (x.pitch !== y.pitch || x.start !== y.start || x.end !== y.end || x.velocity !== y.velocity) return false;
  }
  return true;
}

export class Transport {
  private tl: Timeline;
  private sink: Sink;
  private readonly every: Every;
  private anchor: Anchor | null = null;
  private prev: Anchor | null = null;
  private pos = 0;
  private next = 0;
  private first = 0;
  private keptTo = -Infinity;
  private rate = 1;
  private cancel: (() => void) | null = null;
  onState: ((playing: boolean) => void) | null = null;

  constructor(sink: Sink, tl: Timeline, every: Every = interval) {
    this.sink = sink;
    this.tl = tl;
    this.every = every;
  }

  get playing(): boolean {
    return this.anchor !== null;
  }

  position(): number {
    return this.at(this.sink.now());
  }

  heardPosition(): number {
    return this.at(this.sink.heard());
  }

  private at(clock: number): number {
    const a = this.anchor;
    if (!a) return this.pos;
    const p = this.prev && clock < a.clock ? this.prev : a;
    return Math.min(this.tl.duration, Math.max(p.score, toScore(p, clock)));
  }

  setSink(sink: Sink): void {
    if (this.anchor) throw new Error('setSink while playing');
    this.sink = sink;
  }

  play(): void {
    if (this.anchor) return;
    if (this.pos >= this.tl.duration - 1e-3) this.pos = 0;
    this.start(this.pos);
    this.cancel = this.every(() => this.tick(), INTERVAL_MS);
    this.onState?.(true);
  }

  private start(score: number): void {
    this.prev = null;
    this.keptTo = -Infinity;
    this.anchor = { clock: this.sink.now() + LEAD, score, speed: this.rate };
    this.first = this.next = lowerBound(this.tl.notes, score);
    this.tick();
  }

  pause(): void {
    if (!this.anchor) return;
    this.pos = this.position();
    this.halt(true);
  }

  stop(): void {
    if (this.anchor) this.halt(true);
    this.pos = 0;
  }

  private halt(silence: boolean): void {
    this.anchor = null;
    this.cancel?.();
    this.cancel = null;
    if (silence) this.sink.silence();
    this.onState?.(false);
  }

  seek(t: number): void {
    const x = Math.min(this.tl.duration, Math.max(0, Number.isFinite(t) ? t : 0));
    if (!this.anchor) {
      this.pos = x;
      return;
    }
    this.sink.silence();
    this.start(x);
  }

  setSpeed(x: number): void {
    const r = Math.min(SPEED_MAX, Math.max(SPEED_MIN, x));
    if (!Number.isFinite(r) || r === this.rate) return;
    this.rate = r;
    const old = this.anchor;
    if (!old) return;
    const now = this.sink.now();
    const clock = Math.max(now, old.clock);
    const a = { clock, score: toScore(old, clock), speed: r };
    this.prev = old;
    this.anchor = a;
    const kept = this.sink.retime((n) => toClock(a, n.end));
    this.keptTo = Math.max(this.keptTo, toScore(old, kept));
    this.next = Math.min(this.next, Math.max(this.first, upperBound(this.tl.notes, this.keptTo)));
    this.tick();
  }

  setTimeline(tl: Timeline): void {
    const old = this.tl;
    if (!this.anchor) {
      this.tl = tl;
      this.pos = Math.min(this.pos, tl.duration);
      return;
    }
    const p = this.position();
    this.tl = tl;
    if (sameNotes(old.notes, tl.notes)) return;
    this.sink.silence();
    if (p >= tl.duration) {
      this.pos = tl.duration;
      this.halt(false);
      return;
    }
    this.start(p);
  }

  tick(): void {
    const a = this.anchor;
    if (!a) return;
    const now = this.sink.now();
    const { items, next } = due(this.tl.notes, this.next, a, now);
    this.next = next;
    for (const s of items) this.sink.noteOn(s.note, s.on, s.off);
    if (toScore(a, now) >= this.tl.duration) {
      this.pos = this.tl.duration;
      this.halt(false);
    }
  }

  dispose(): void {
    if (this.anchor) this.halt(true);
    this.onState = null;
  }
}
