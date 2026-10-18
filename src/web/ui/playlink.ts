import { sameIds } from './playhead.ts';

export interface PlayPosition {
  bar: number;
  t: number;
  playing: boolean;
  sounding: number[];
}

export interface LinkTimeline {
  bars: { start: number; end: number }[];
  onset: Map<number, number>;
}

type Listener = (p: PlayPosition | null) => void;

export class PlayLink {
  private listeners = new Set<Listener>();
  private last: PlayPosition | null = null;
  seekBar: ((bar: number) => void) | null = null;
  timeline: LinkTimeline | null = null;
  timelineVersion = 0;

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    fn(this.last);
    return () => this.listeners.delete(fn);
  }

  setTimeline(tl: LinkTimeline | null): void {
    this.timeline = tl;
    this.timelineVersion++;
  }

  emit(p: PlayPosition | null): void {
    const l = this.last;
    if (l === p || (l && p && l.bar === p.bar && l.t === p.t && l.playing === p.playing && sameIds(l.sounding, p.sounding))) return;
    this.last = p;
    for (const fn of this.listeners) fn(p);
  }
}
