import type { QNote, TimedNote } from '../../contracts.ts';

export interface Grid {
  beatTicks: number;
  barTicks: number;
  pickupTicks: number;
}

export interface Played {
  onset: number;
  offset: number;
  start: number;
  end: number;
}

export interface Event {
  staff: 1 | 2;
  voice: 1 | 2;
  start: number;
  end: number;
  notes: QNote[];
}

// the pickup bar is -1
export const barIndex = (tick: number, barTicks: number): number => Math.floor(tick / barTicks);

export function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const h = s.length >> 1;
  return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
}

export function lowerBound(xs: number[], x: number): number {
  let lo = 0;
  let hi = xs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function upperBound(xs: number[], x: number): number {
  let lo = 0;
  let hi = xs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] <= x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function events(notes: QNote[]): Event[] {
  const sorted = [...notes].sort((a, b) => a.start - b.start || a.staff - b.staff || a.voice - b.voice || a.pitch - b.pitch || a.id - b.id);
  const out: Event[] = [];
  for (const n of sorted) {
    const last = out[out.length - 1];
    if (last && last.start === n.start && last.staff === n.staff && last.voice === n.voice) {
      last.notes.push(n);
      last.end = Math.max(last.end, n.end);
    } else out.push({ staff: n.staff, voice: n.voice, start: n.start, end: n.end, notes: [n] });
  }
  return out;
}

export class Clock {
  private readonly played = new Map<number, Played>();
  private readonly ticks: number[] = [];
  private readonly onsets: number[] = [];
  private readonly reach: number;

  constructor(notes: QNote[], timed: TimedNote[], beatTicks: number) {
    const byId = new Map(timed.map((t) => [t.id, t]));
    for (const n of notes) {
      const t = byId.get(n.id);
      if (!t || !Number.isFinite(t.srcOnset) || !Number.isFinite(t.srcOffset)) continue;
      this.played.set(n.id, { onset: t.srcOnset, offset: t.srcOffset, start: t.start, end: t.end });
    }
    const at = new Map<number, number[]>();
    for (const t of timed) {
      if (!Number.isFinite(t.srcOnset) || !Number.isFinite(t.start)) continue;
      const l = at.get(t.start);
      if (l) l.push(t.srcOnset);
      else at.set(t.start, [t.srcOnset]);
    }
    for (const tick of [...at.keys()].sort((a, b) => a - b)) {
      this.ticks.push(tick);
      this.onsets.push(median(at.get(tick)!));
    }
    this.reach = 2 * beatTicks;
  }

  of(id: number): Played | undefined {
    return this.played.get(id);
  }

  seconds(from: number, to: number): number {
    const at = (tick: number) => {
      const k = lowerBound(this.ticks, tick);
      return this.ticks[k] === tick ? this.onsets[k] : undefined;
    };
    const a = at(from);
    const b = at(to);
    if (a !== undefined && b !== undefined && b > a) return b - a;
    return (to - from) * (this.secondsPerTick(from) ?? 0);
  }

  secondsPerTick(tick: number): number | undefined {
    const T = this.ticks;
    if (T.length < 2) return undefined;
    let a = Math.max(0, upperBound(T, tick - this.reach) - 1);
    let b = Math.min(T.length - 1, lowerBound(T, tick + this.reach));
    if (b <= a) {
      if (a > 0) a--;
      else b++;
    }
    const dt = T[b] - T[a];
    const ds = this.onsets[b] - this.onsets[a];
    return dt > 0 && ds > 0 ? ds / dt : undefined;
  }
}
