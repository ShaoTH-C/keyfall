import { TPQ } from '../contracts.ts';
import type { Hand, NoteInput, RhythmResult, ScoreSource, TimedNote } from '../contracts.ts';

export interface GridNote {
  pitch: number;
  // ticks from the start of the first bar, pickup included
  start: number;
  end: number;
  hand: Hand | null;
  velocity: number;
  onset?: number;
  offset?: number;
}

export interface Tempo {
  tick: number;
  bpm: number;
}

export interface GridScore {
  notes: GridNote[];
  timeSignature: [number, number];
  pickupTicks: number;
  tempos: Tempo[];
  endTick?: number;
}

const isCompound = (ts: [number, number]) => ts[1] === 8 && ts[0] % 3 === 0 && ts[0] > 3;
const beatTicksOf = (ts: [number, number]) => (isCompound(ts) ? 1.5 * TPQ : (4 / ts[1]) * TPQ);
const barTicksOf = (ts: [number, number]) => Math.round((ts[0] * 4 * TPQ) / ts[1]);

export const usableMetre = (num: number, den: number) =>
  Number.isInteger(num) && num >= 1 && num <= 128 && Number.isInteger(den) && den >= 1 && den <= 64 && (den & (den - 1)) === 0;

export const MAX_QUARTERS = 40000;

export function checkLength(quarters: number): void {
  if (!(quarters <= MAX_QUARTERS)) throw new Error(`the music is too long (over ${MAX_QUARTERS} quarter notes)`);
}

function tempoChanges(tempos: Tempo[], origin: number): Tempo[] {
  const sorted = tempos
    .map((t, i) => ({ tick: Math.max(origin, Math.round(t.tick)), bpm: Math.round(t.bpm * 1000) / 1000, i }))
    .filter((t) => Number.isFinite(t.tick) && Number.isFinite(t.bpm) && t.bpm > 0)
    .sort((a, b) => a.tick - b.tick || a.i - b.i);
  const out: Tempo[] = [];
  for (const t of sorted) {
    const last = out[out.length - 1];
    if (last && last.tick === t.tick) {
      last.bpm = t.bpm;
      if (out.length > 1 && out[out.length - 2].bpm === t.bpm) out.pop();
    } else if (!last || last.bpm !== t.bpm) out.push({ tick: t.tick, bpm: t.bpm });
  }
  if (!out.length) out.push({ tick: origin, bpm: 120 });
  out[0].tick = origin;
  return out;
}

function secondsAt(tempos: Tempo[]): (tick: number) => number {
  const acc = [0];
  for (let i = 1; i < tempos.length; i++) acc.push(acc[i - 1] + ((tempos[i].tick - tempos[i - 1].tick) * 60) / (tempos[i - 1].bpm * TPQ));
  return (tick) => {
    let lo = 0;
    let hi = tempos.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (tempos[mid].tick <= tick) lo = mid;
      else hi = mid - 1;
    }
    return acc[lo] + ((tick - tempos[lo].tick) * 60) / (tempos[lo].bpm * TPQ);
  };
}

const handRank = (h: Hand | null) => (h === 'R' ? 0 : h === 'L' ? 1 : 2);

export function gridSource(g: GridScore): ScoreSource {
  const pickup = Math.max(0, Math.round(g.pickupTicks));
  const first = pickup ? -pickup : 0;
  const tempos = tempoChanges(
    g.tempos.map((t) => ({ tick: t.tick - pickup, bpm: t.bpm })),
    first,
  );
  const at = secondsAt(tempos);
  const zero = at(first);
  const sec = (tick: number) => at(tick) - zero;
  const order = [...g.notes].sort((a, b) => a.start - b.start || a.pitch - b.pitch || handRank(a.hand) - handRank(b.hand));
  const notes: TimedNote[] = order.map((n, id) => {
    const start = n.start - pickup || 0;
    const end = n.end - pickup;
    return { id, pitch: n.pitch, start, end, hand: n.hand, velocity: n.velocity, srcOnset: n.onset ?? sec(start), srcOffset: n.offset ?? sec(end) };
  });
  const inputs: NoteInput[] = notes.map((n) => ({ pitch: n.pitch, onset: n.srcOnset, offset: n.srcOffset, velocity: n.velocity, hand: n.hand }));

  const bt = beatTicksOf(g.timeSignature);
  const bar = barTicksOf(g.timeSignature);
  const maxEnd = notes.reduce((m, n) => Math.max(m, n.end), 0);
  const last = Math.max(maxEnd, (g.endTick ?? 0) - pickup);
  checkLength((last + pickup) / TPQ);
  const beats: number[] = [];
  for (let k = Math.floor(-pickup / bt); k * bt <= maxEnd; k++) beats.push(sec(k * bt));
  const rhythm: RhythmResult = {
    regime: 'quantised',
    beats,
    beatTicks: bt,
    timeSignature: g.timeSignature,
    pickupTicks: pickup,
    tempos,
    notes,
    quantizeErrorMs: 0,
    measures: (pickup > 0 ? 1 : 0) + Math.max(1, Math.ceil(last / bar - 1e-9)),
    alternatives: [],
    warnings: [],
  };
  return { notes: inputs, rhythm };
}
