import type { ArrangeNote, EditReason } from '../contracts.ts';
import type { Roles } from './analysis.ts';
import { byTime } from './events.ts';
import type { Grid } from './grid.ts';

interface Mark<T> {
  value: T;
  reason: EditReason;
  seq: number;
}

export interface NoteState {
  src: ArrangeNote;
  pitch: number;
  staff: 1 | 2;
  start: number;
  end: number;
  omit: Mark<true> | null;
  octave: Mark<number> | null;
  extend: Mark<number> | null;
  retime: Mark<number> | null;
}

export class Work {
  readonly states = new Map<number, NoteState>();
  private seq = 0;
  private readonly at = new Map<string, number[]>();
  private readonly inBar = new Map<number, number[]>();
  private order: NoteState[] = [];
  private readonly extended = new Set<NoteState>();
  private onsets: [number[], number[]] | null = null;

  readonly grid: Grid;
  readonly roles: Roles;

  constructor(notes: ArrangeNote[], grid: Grid, roles: Roles) {
    this.grid = grid;
    this.roles = roles;
    for (const n of notes) this.states.set(n.id, { src: n, pitch: n.pitch, staff: n.staff, start: n.start, end: n.end, omit: null, octave: null, extend: null, retime: null });
    this.reindex();
  }

  reindex(): void {
    this.at.clear();
    this.inBar.clear();
    for (const s of this.states.values()) {
      const k = `${s.src.staff}:${s.start}`;
      const here = this.at.get(k);
      if (here) here.push(s.src.id);
      else this.at.set(k, [s.src.id]);
      const b = this.grid.barOf(s.start);
      const bar = this.inBar.get(b);
      if (bar) bar.push(s.src.id);
      else this.inBar.set(b, [s.src.id]);
    }
    this.order = [...this.states.values()].sort((a, b) => a.start - b.start);
    this.onsets = null;
  }

  save(): () => void {
    const old = [...this.states.values()].map((s) => ({ ...s }));
    return () => {
      for (const s of old) Object.assign(this.states.get(s.src.id)!, s);
      this.reindex();
      this.resolve();
    };
  }

  isKept(id: number): boolean {
    const s = this.states.get(id);
    return !!s && !s.omit;
  }

  view(s: NoteState): ArrangeNote {
    return { ...s.src, pitch: s.pitch, start: s.start, end: s.end, staff: s.staff };
  }

  kept(): ArrangeNote[] {
    const out: ArrangeNote[] = [];
    for (const s of this.states.values()) if (!s.omit) out.push(this.view(s));
    return out.sort(byTime);
  }

  omit(ids: Iterable<number>, reason: EditReason): number[] {
    const batch = new Set<number>();
    for (const id of ids) if (this.isKept(id) && (reason === 'passing' || !this.roles.melody.has(id))) batch.add(id);
    const groups = new Map<string, number[]>();
    for (const id of batch) {
      const s = this.states.get(id)!;
      if (this.grid.weight(s.start) < 0.8) continue;
      const k = `${s.src.staff}:${s.start}`;
      groups.set(k, [...(groups.get(k) ?? []), id]);
    }
    for (const [k, g] of groups) {
      const live = (this.at.get(k) ?? []).filter((id) => this.isKept(id));
      if (live.some((id) => !batch.has(id))) continue;
      const staff = this.states.get(g[0])!.staff;
      const anchor = live.reduce((a, b) => {
        const pa = this.states.get(a)!.pitch;
        const pb = this.states.get(b)!.pitch;
        return staff === 1 ? (pb > pa ? b : a) : pb < pa ? b : a;
      });
      batch.delete(anchor);
    }
    const bars = new Set([...batch].map((id) => this.grid.barOf(this.states.get(id)!.start)));
    for (const b of bars) {
      const live = (this.inBar.get(b) ?? []).filter((id) => this.isKept(id));
      if (live.some((id) => !batch.has(id))) continue;
      const best = live.reduce((a, c) => ((this.roles.importance.get(c) ?? 0) > (this.roles.importance.get(a) ?? 0) ? c : a));
      batch.delete(best);
    }
    for (const id of batch) this.states.get(id)!.omit = { value: true, reason, seq: this.seq++ };
    if (batch.size) this.resolve();
    return [...batch];
  }

  shift(id: number, semitones: number, reason: EditReason): void {
    const s = this.states.get(id);
    if (!s || s.omit || !semitones) return;
    s.pitch += semitones;
    const net = s.pitch - s.src.pitch;
    s.octave = net ? { value: net, reason, seq: this.seq++ } : null;
  }

  moveTo(starts: Map<number, number>, reason: EditReason): void {
    for (const [id, to] of starts) {
      const s = this.states.get(id)!;
      s.start = to;
      s.retime = { value: to, reason, seq: this.seq++ };
    }
    this.reindex();
    this.resolve();
  }

  extendTo(id: number, to: number, reason: EditReason): void {
    const s = this.states.get(id);
    if (!s) return;
    const sync = this.grid.syncEnd(s.start);
    if (s.src.end <= sync) to = Math.min(to, sync);
    if (s.omit || to <= s.src.end || (s.extend && s.extend.value >= to)) return;
    s.extend = { value: to, reason, seq: s.extend?.seq ?? this.seq++ };
    this.extended.add(s);
    this.settle(s);
  }

  cutTo(id: number, to: number, reason: EditReason): void {
    const s = this.states.get(id);
    if (!s || s.omit || to >= s.end) return;
    s.extend = { value: to, reason, seq: this.seq++ };
    this.extended.add(s);
    this.settle(s);
  }

  // call after changing omit or staff directly
  resolve(): void {
    this.onsets = null;
    for (const s of this.extended) this.settle(s);
  }

  private settle(s: NoteState): void {
    if (!s.extend) {
      s.end = s.src.end;
      return;
    }
    if (s.extend.value < s.src.end) {
      s.end = s.extend.value;
      return;
    }
    if (!this.onsets) {
      this.onsets = [[], []];
      for (const x of this.order) if (!x.omit) this.onsets[x.staff - 1].push(x.start);
    }
    const o = this.onsets[s.staff - 1];
    let lo = 0;
    let hi = o.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (o[m] <= s.start) lo = m + 1;
      else hi = m;
    }
    const next = lo < o.length ? o[lo] : Infinity;
    s.end = Math.max(s.src.end, Math.min(s.extend.value, next));
  }
}
