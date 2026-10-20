import { TPQ } from '../../contracts.ts';
import type { QNote, Slur } from '../../contracts.ts';
import { events } from './timing.ts';
import type { Clock, Event } from './timing.ts';

export interface MelodyParams {
  maxGap: number;
  maxGapSec: number;
  detached: number;
  maxInterval: number;
  longNote: number;
  maxRepeatShare: number;
  minNotes: number;
  maxBars: number;
  counterpointSteps: number;
  counterpointVoice2: number;
  counterpointPace: number;
}

export interface FigureParams {
  minNotes: number;
  maxInterval: number;
  minSpan: number;
  maxBars: number;
  // onset to onset, ticks
  maxIoi: number;
}

export const MELODY_DEFAULTS: MelodyParams = {
  maxGap: TPQ / 4,
  maxGapSec: 0.12,
  detached: 0.5,
  maxInterval: 12,
  longNote: 3,
  maxRepeatShare: 1 / 3,
  minNotes: 2,
  maxBars: 3,
  counterpointSteps: 0.5,
  counterpointVoice2: 0.15,
  counterpointPace: 0.6,
};
export const FIGURE_DEFAULTS: FigureParams = { minNotes: 4, maxInterval: 12, minSpan: 12, maxBars: 2, maxIoi: TPQ / 2 };

function boundary(prev: QNote | undefined, a: QNote, b: QNote, clock: Clock, p: MelodyParams): 'end' | 'leap' | undefined {
  if (b.start - a.end > p.maxGap) return 'end';
  const pa = clock.of(a.id);
  const pb = clock.of(b.id);
  if (pa && pb && (pb.onset - pa.offset > p.maxGapSec || pa.offset - pa.onset < p.detached * (pb.onset - pa.onset))) return 'end';
  const ioi = b.start - a.start;
  if (prev && ioi >= TPQ && ioi >= p.longNote * (a.start - prev.start)) return 'end';
  if (Math.abs(b.pitch - a.pitch) > p.maxInterval) return 'leap';
  return undefined;
}

function slurred(ns: QNote[], barTicks: number, p: MelodyParams): boolean {
  if (ns.length < p.minNotes || ns[ns.length - 1].start - ns[0].start >= p.maxBars * barTicks) return false;
  let repeats = 0;
  for (let i = 1; i < ns.length; i++) if (ns[i].pitch === ns[i - 1].pitch) repeats++;
  return repeats <= p.maxRepeatShare * (ns.length - 1);
}

function stepShare(line: QNote[]): number {
  let steps = 0;
  for (let i = 1; i < line.length; i++) {
    const d = Math.abs(line[i].pitch - line[i - 1].pitch);
    if (d === 1 || d === 2) steps++;
  }
  return line.length > 1 ? steps / (line.length - 1) : 0;
}

const tops = (ev: Event[], staff: 1 | 2) => ev.filter((e) => e.staff === staff && e.voice === 1).map((e) => e.notes[e.notes.length - 1]);

function counterpoint(ev: Event[], p: MelodyParams): boolean {
  const upper = ev.filter((e) => e.staff === 1);
  const high = tops(ev, 1);
  const low = tops(ev, 2);
  return (
    stepShare(high) >= p.counterpointSteps &&
    stepShare(low) >= p.counterpointSteps &&
    low.length >= p.counterpointPace * high.length &&
    upper.filter((e) => e.voice === 2).length >= p.counterpointVoice2 * upper.length
  );
}

export function melodySlurs(ev: Event[], clock: Clock, barTicks: number, p: MelodyParams): Slur[] {
  if (counterpoint(ev, p)) return [];
  const mel = tops(ev, 1);
  const out: Slur[] = [];
  let first = 0;
  let open = true;
  for (let i = 1; i <= mel.length; i++) {
    const end = i < mel.length ? boundary(mel[i - 2], mel[i - 1], mel[i], clock, p) : 'end';
    if (!end) continue;
    if (open && end === 'end' && slurred(mel.slice(first, i), barTicks, p)) out.push({ from: mel[first].id, to: mel[i - 1].id });
    first = i;
    open = end === 'end';
  }
  return out;
}

function sweeps(run: QNote[], barTicks: number, p: FigureParams): boolean {
  if (run.length < p.minNotes || run[run.length - 1].start - run[0].start >= p.maxBars * barTicks) return false;
  let from = 0;
  for (let i = 1; i < run.length; i++) {
    if (i - from >= 2 && Math.sign(run[i].pitch - run[i - 1].pitch) !== Math.sign(run[from + 1].pitch - run[from].pitch)) from = i - 1;
    if (i - from + 1 >= p.minNotes && Math.abs(run[i].pitch - run[from].pitch) >= p.minSpan) return true;
  }
  return false;
}

export function figureSlurs(notes: QNote[], barTicks: number, p: FigureParams): Slur[] {
  const out: Slur[] = [];
  let run: QNote[] = [];
  const close = () => {
    if (sweeps(run, barTicks, p)) out.push({ from: run[0].id, to: run[run.length - 1].id });
    run = [];
  };
  for (const e of events(notes)) {
    if (e.staff !== 2 || e.voice !== 1) continue;
    const n = e.notes[0];
    const last = run[run.length - 1];
    if (e.notes.length > 1 || (last && (n.start > last.end || n.start - last.start > p.maxIoi || n.pitch === last.pitch || Math.abs(n.pitch - last.pitch) > p.maxInterval))) close();
    if (e.notes.length === 1) run.push(n);
  }
  close();
  return out;
}

export function disjointSlurs(slurs: Slur[], byId: Map<number, QNote>): { slurs: Slur[]; dropped: number } {
  const spans = slurs.flatMap((s) => {
    const a = byId.get(s.from);
    const b = byId.get(s.to);
    return a && b && a.staff === b.staff && a.voice === b.voice && a.start < b.start ? [{ s, staff: a.staff, from: a.start, to: b.start }] : [];
  });
  spans.sort((x, y) => x.staff - y.staff || x.from - y.from || y.to - x.to);
  const out: Slur[] = [];
  let staff = 0;
  let to = -Infinity;
  for (const x of spans) {
    if (x.staff !== staff) {
      staff = x.staff;
      to = -Infinity;
    }
    if (x.from <= to) continue;
    out.push(x.s);
    to = x.to;
  }
  return { slurs: out, dropped: slurs.length - out.length };
}
