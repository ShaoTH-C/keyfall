export interface PlayPosition {
  bar: number;
  fraction: number;
  playing: boolean;
}

type Listener = (p: PlayPosition | null) => void;

export class PlayLink {
  private listeners = new Set<Listener>();
  private last: PlayPosition | null = null;
  seekBar: ((bar: number) => void) | null = null;

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    fn(this.last);
    return () => this.listeners.delete(fn);
  }

  emit(p: PlayPosition | null): void {
    const l = this.last;
    if (l === p || (l && p && l.bar === p.bar && l.fraction === p.fraction && l.playing === p.playing)) return;
    this.last = p;
    for (const fn of this.listeners) fn(p);
  }
}
