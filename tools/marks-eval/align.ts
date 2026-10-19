import type { NoteInput, TimedNote } from '../../src/core/contracts.ts';
import type { Timeline } from './timeline.ts';
import type { Truth } from './truth.ts';

export interface Alignment {
  ids: number[][];
  truthOf: Map<number, number>;
  expected: number;
  matched: number;
}

export function alignNotes(truth: Truth, tl: Timeline, timed: TimedNote[]): Alignment {
  const free = new Map<string, number[]>();
  const key = (start: number, pitch: number, hand: string) => `${start}:${pitch}:${hand}`;
  for (const n of timed) {
    const k = key(n.start, n.pitch, n.hand ?? '-');
    free.set(k, [...(free.get(k) ?? []), n.id]);
  }
  const ids: number[][] = [];
  const truthOf = new Map<number, number>();
  let expected = 0;
  let matched = 0;
  for (const n of truth.notes) {
    if (n.head !== undefined) {
      ids.push(ids[n.head]);
      continue;
    }
    const hand = n.staff === 1 ? 'R' : 'L';
    const mine = tl.ticks(n.m, n.pos).map((tick) => {
      expected++;
      const list = free.get(key(tick, n.pitch, hand));
      const id = list?.shift();
      if (id === undefined) return -1;
      matched++;
      truthOf.set(id, n.i);
      return id;
    });
    ids.push(mine);
  }
  return { ids, truthOf, expected, matched };
}

export interface MidiPair {
  onset: number;
  offset: number;
  velocity: number;
}

export interface MidiPairing {
  pairs: (MidiPair | null)[];
  matched: number;
  tolerance: number;
}

function pair(score: NoteInput[], midi: NoteInput[], tol: number): { pairs: (MidiPair | null)[]; matched: number } {
  const byPitch = new Map<number, (MidiPair & { used: boolean })[]>();
  for (const n of midi) {
    const list = byPitch.get(n.pitch) ?? [];
    list.push({ onset: n.onset, offset: n.offset, velocity: n.velocity ?? 80, used: false });
    byPitch.set(n.pitch, list);
  }
  for (const list of byPitch.values()) list.sort((a, b) => a.onset - b.onset);
  let matched = 0;
  const pairs = score.map((n): MidiPair | null => {
    const list = byPitch.get(n.pitch) ?? [];
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid].onset < n.onset - tol) lo = mid + 1;
      else hi = mid;
    }
    let best: (typeof list)[number] | null = null;
    for (let i = lo; i < list.length && list[i].onset <= n.onset + tol; i++) {
      if (list[i].used) continue;
      if (!best || Math.abs(list[i].onset - n.onset) < Math.abs(best.onset - n.onset)) best = list[i];
    }
    if (!best) return null;
    best.used = true;
    matched++;
    return { onset: best.onset, offset: best.offset, velocity: best.velocity };
  });
  return { pairs, matched };
}

export function pairMidi(score: NoteInput[], midi: NoteInput[], tolerances = [0.03, 0.12]): MidiPairing {
  let out: MidiPairing = { pairs: score.map(() => null), matched: 0, tolerance: 0 };
  for (const tol of tolerances) {
    const r = pair(score, midi, tol);
    if (r.matched > out.matched) out = { ...r, tolerance: tol };
    if (score.length && out.matched / score.length >= 0.9) break;
  }
  return out;
}
