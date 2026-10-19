import { TPQ } from '../../contracts.ts';
import type { QNote, Slur } from '../../contracts.ts';
import { barIndex } from './timing.ts';
import type { Clock, Event } from './timing.ts';

export interface MelodyParams {
  maxGap: number;
  maxGapSec: number;
  maxInterval: number;
  maxRepeat: number;
  minNotes: number;
  maxBars: number;
}

export interface FigureParams {
  minNotes: number;
  maxInterval: number;
  maxSpan: number;
}

export const MELODY_DEFAULTS: MelodyParams = { maxGap: TPQ / 4, maxGapSec: 0.12, maxInterval: 12, maxRepeat: 1, minNotes: 3, maxBars: 4 };
export const FIGURE_DEFAULTS: FigureParams = { minNotes: 4, maxInterval: 12, maxSpan: 19 };

export function barPieces(b0: number, b1: number, maxBars: number): [number, number][] {
  const n = b1 - b0 + 1;
  const k = Math.ceil(n / maxBars);
  const base = Math.floor(n / k);
  let extra = n - base * k;
  const out: [number, number][] = [];
  let b = b0;
  for (let i = 0; i < k; i++) {
    const size = base + (extra > 0 ? 1 : 0);
    if (extra > 0) extra--;
    out.push([b, b + size - 1]);
    b += size;
  }
  return out;
}

function joins(a: QNote, b: QNote, tail: number, clock: Clock, p: MelodyParams): boolean {
  if (b.start - a.end > p.maxGap) return false;
  if (Math.abs(b.pitch - a.pitch) > p.maxInterval) return false;
  if (b.pitch === a.pitch && tail > p.maxRepeat) return false;
  const pa = clock.of(a.id);
  const pb = clock.of(b.id);
  return !pa || !pb || pb.onset - pa.offset <= p.maxGapSec;
}

export function melodySlurs(ev: Event[], clock: Clock, barTicks: number, p: MelodyParams): Slur[] {
  const runs: QNote[][] = [];
  let run: QNote[] = [];
  let tail = 0;
  for (const e of ev) {
    if (e.staff !== 1 || e.voice !== 1) continue;
    const n = e.notes[e.notes.length - 1];
    const last = run[run.length - 1];
    if (last && joins(last, n, tail, clock, p)) {
      run.push(n);
      tail = n.pitch === last.pitch ? tail + 1 : 1;
    } else {
      if (run.length) runs.push(run);
      run = [n];
      tail = 1;
    }
  }
  if (run.length) runs.push(run);
  const out: Slur[] = [];
  for (const r of runs) {
    if (r.length < p.minNotes) continue;
    const b0 = barIndex(r[0].start, barTicks);
    const b1 = barIndex(r[r.length - 1].start, barTicks);
    for (const [from, to] of barPieces(b0, b1, p.maxBars)) {
      const part = r.filter((n) => {
        const b = barIndex(n.start, barTicks);
        return b >= from && b <= to;
      });
      if (part.length >= 2) out.push({ from: part[0].id, to: part[part.length - 1].id });
    }
  }
  return out;
}

function figure(ns: QNote[], p: FigureParams): boolean {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < ns.length; i++) {
    lo = Math.min(lo, ns[i].pitch);
    hi = Math.max(hi, ns[i].pitch);
    if (i === 0) continue;
    const a = ns[i - 1];
    const b = ns[i];
    if (b.start === a.start || b.pitch === a.pitch || Math.abs(b.pitch - a.pitch) > p.maxInterval) return false;
  }
  return hi - lo <= p.maxSpan;
}

export function figureSlurs(notes: QNote[], barTicks: number, p: FigureParams): Slur[] {
  const bars = new Map<number, QNote[]>();
  for (const n of notes) {
    if (n.staff !== 2 || n.voice !== 1) continue;
    const b = barIndex(n.start, barTicks);
    const l = bars.get(b);
    if (l) l.push(n);
    else bars.set(b, [n]);
  }
  const out: Slur[] = [];
  for (const b of [...bars.keys()].sort((x, y) => x - y)) {
    const ns = bars.get(b)!.sort((x, y) => x.start - y.start || x.pitch - y.pitch || x.id - y.id);
    if (ns.length < p.minNotes || !figure(ns, p)) continue;
    out.push({ from: ns[0].id, to: ns[ns.length - 1].id });
  }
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
