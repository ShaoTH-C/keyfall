import type { QNote, ScoreModel } from '../../core/contracts.ts';
import { TPQ } from '../../core/contracts.ts';
import { playbackTempos } from '../../core/midi/index.ts';

export const OMITTED_COLOR = '#9aa0a6';

const DEFAULT_BPM = 120;
const DEFAULT_VELOCITY = 80;
const MIN_NOTE = 0.03;
const MAX_BARS = 20000;

export interface TempoPoint {
  tick: number;
  sec: number;
  spt: number;
}

export interface PlayNote {
  id: number;
  pitch: number;
  start: number;
  end: number;
  velocity: number;
  staff: 1 | 2;
}

export interface BarLine {
  number: number;
  tick: number;
  sec: number;
}

export interface Timeline {
  tempo: TempoPoint[];
  // tick at time 0, the start of the pickup
  origin: number;
  notes: PlayNote[];
  ghosts: PlayNote[];
  bars: BarLine[];
  duration: number;
  longest: number;
  range: [number, number] | null;
}

const validMetre = ([n, d]: [number, number]) => Number.isInteger(n) && n > 0 && n < 256 && [1, 2, 4, 8, 16, 32, 64, 128].includes(d);

export function barTicks(ts: [number, number]): number {
  const [n, d] = validMetre(ts) ? ts : [4, 4];
  return (n * 4 * TPQ) / d;
}

export function tempoMap(tempos: { tick: number; bpm: number }[], origin: number): TempoPoint[] {
  const valid = tempos.filter((t) => Number.isFinite(t.tick) && Number.isFinite(t.bpm) && t.bpm > 0).sort((a, b) => a.tick - b.tick);
  const spt = (bpm: number) => 60 / (bpm * TPQ);
  const out: TempoPoint[] = [{ tick: origin, sec: 0, spt: spt(valid[0]?.bpm ?? DEFAULT_BPM) }];
  for (const t of valid) {
    const last = out[out.length - 1];
    if (t.tick <= last.tick) last.spt = spt(t.bpm);
    else out.push({ tick: t.tick, sec: last.sec + (t.tick - last.tick) * last.spt, spt: spt(t.bpm) });
  }
  return out;
}

export function tickToSec(map: TempoPoint[], tick: number): number {
  let lo = 0;
  let hi = map.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (map[mid].tick <= tick) lo = mid;
    else hi = mid - 1;
  }
  const p = map[lo];
  return p.sec + (tick - p.tick) * p.spt;
}

const playable = (n: QNote) => Number.isInteger(n.pitch) && n.pitch >= 0 && n.pitch <= 127 && Number.isFinite(n.start) && Number.isFinite(n.end);

const velocityOf = (v: number) => (Number.isFinite(v) ? Math.min(127, Math.max(1, Math.round(v))) : DEFAULT_VELOCITY);

const byStart = (a: PlayNote, b: PlayNote) => a.start - b.start || a.pitch - b.pitch;

function toPlay(n: QNote, map: TempoPoint[]): PlayNote {
  const start = tickToSec(map, n.start);
  return {
    id: n.id,
    pitch: n.pitch,
    start,
    end: Math.max(tickToSec(map, n.end), start + MIN_NOTE),
    velocity: velocityOf(n.velocity),
    staff: n.staff === 2 ? 2 : 1,
  };
}

export function separate(notes: PlayNote[]): PlayNote[] {
  const byPitch = new Map<number, PlayNote[]>();
  for (const n of notes) {
    const list = byPitch.get(n.pitch);
    if (list) list.push({ ...n });
    else byPitch.set(n.pitch, [{ ...n }]);
  }
  const out: PlayNote[] = [];
  for (const list of byPitch.values()) {
    list.sort((a, b) => a.start - b.start || b.end - a.end);
    let held: PlayNote | null = null;
    for (const n of list) {
      if (held && n.start - held.start < 1e-3) {
        held.velocity = Math.max(held.velocity, n.velocity);
        continue;
      }
      if (held && held.end > n.start) held.end = n.start;
      out.push(n);
      held = n;
    }
  }
  return out.sort(byStart);
}

export const isOmitted = (n: QNote) => n.color?.toLowerCase() === OMITTED_COLOR;

export function omittedNotes(simplified: ScoreModel, original: ScoreModel): QNote[] {
  const kept = new Set(simplified.notes.map((n) => n.id));
  return original.notes.filter((n) => isOmitted(n) || !kept.has(n.id));
}

export function buildTimeline(model: ScoreModel, ghosts: QNote[] = []): Timeline {
  const pickup = Math.max(0, Math.round(Number.isFinite(model.pickupTicks) ? model.pickupTicks : 0));
  const origin = -pickup;
  const tempo = tempoMap(playbackTempos(model), origin);
  const src = model.notes.filter(playable);
  const ghostSrc = ghosts.filter(playable);
  const notes = separate(src.map((n) => toPlay(n, tempo)));
  const ghostNotes = ghostSrc.map((n) => toPlay(n, tempo)).sort(byStart);

  const bar = barTicks(model.timeSignature);
  const part = pickup % bar;
  const lastTick = [...src, ...ghostSrc].reduce((m, n) => Math.max(m, n.end), 0);
  const measures = Number.isFinite(model.measures) ? Math.floor(model.measures) : 0;
  const full = Math.min(MAX_BARS, Math.max(1, Math.ceil(lastTick / bar), measures - (part ? 1 : 0) - (pickup - part) / bar));
  const bars: BarLine[] = [];
  if (part) bars.push({ number: 0, tick: origin, sec: 0 });
  for (let t = origin + part, k = 1; t < full * bar && bars.length < MAX_BARS; t += bar, k++) bars.push({ number: k, tick: t, sec: tickToSec(tempo, t) });

  let longest = 0;
  let lo = Infinity;
  let hi = -Infinity;
  let lastEnd = 0;
  for (const n of [...notes, ...ghostNotes]) {
    longest = Math.max(longest, n.end - n.start);
    lo = Math.min(lo, n.pitch);
    hi = Math.max(hi, n.pitch);
    lastEnd = Math.max(lastEnd, n.end);
  }
  return {
    tempo,
    origin,
    notes,
    ghosts: ghostNotes,
    bars,
    duration: Math.max(lastEnd, tickToSec(tempo, full * bar)),
    longest,
    range: lo <= hi ? [lo, hi] : null,
  };
}

export function lowerBound(notes: PlayNote[], t: number): number {
  let lo = 0;
  let hi = notes.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (notes[mid].start < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function upperBound(notes: PlayNote[], t: number): number {
  let lo = 0;
  let hi = notes.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (notes[mid].start <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// a range to scan, the caller still checks each note
export function visibleRange(notes: PlayNote[], longest: number, t0: number, t1: number): [number, number] {
  return [lowerBound(notes, t0 - longest - 1e-6), lowerBound(notes, t1)];
}

export function barAt(tl: Timeline, t: number): BarLine | null {
  const bars = tl.bars;
  if (!bars.length) return null;
  let lo = 0;
  let hi = bars.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (bars[mid].sec <= t) lo = mid;
    else hi = mid - 1;
  }
  return bars[lo];
}

export function barStart(tl: Timeline, number: number): number | null {
  const bars = tl.bars;
  if (!bars.length) return null;
  const first = bars[0].number;
  const k = Math.round(number);
  if (!Number.isFinite(k)) return null;
  const i = Math.min(bars.length - 1, Math.max(0, k - first));
  return bars[i].sec;
}
