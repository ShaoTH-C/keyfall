// Both hands on channel 0 with program 0, so MuseScore merges them into one grand staff
import type { NoteInput, ScoreModel } from '../contracts.ts';
import { TPQ } from '../contracts.ts';
import { keySignature, noteOff, noteOn, program, tempo, timeSignature, trackName, writeSmf, type SmfEvent } from './smf.ts';

export { readMidi, type MidiEvent, type MidiFile, type MidiNote, type MidiTrack } from './read.ts';

export const SCORE_PPQ = 480;
// at 120 bpm one tick is 1 ms
export const RAW_PPQ = 500;
const RAW_BPM = 120;
const RAW_MIN_TICKS = 10;
const DEFAULT_VELOCITY = 80;

const velocityOf = (v: number | null | undefined) => (typeof v === 'number' && Number.isFinite(v) ? v : DEFAULT_VELOCITY);

interface Span {
  pitch: number;
  start: number;
  end: number;
  velocity: number;
  right: boolean;
}

// The hands share a channel: cut a held pitch where it restarts, a tick early if the other hand takes it
function separate(spans: Span[]): Span[] {
  const byPitch = new Map<number, Span[]>();
  for (const s of spans) {
    const list = byPitch.get(s.pitch);
    if (list) list.push({ ...s });
    else byPitch.set(s.pitch, [{ ...s }]);
  }
  const out: Span[] = [];
  for (const list of byPitch.values()) {
    list.sort((a, b) => a.start - b.start || b.end - a.end);
    let held: Span[] = [];
    for (const s of list) {
      if (held.some((h) => h.start === s.start && h.right === s.right)) continue;
      for (const h of held) {
        if (h.start < s.start) h.end = Math.min(h.end, s.start);
        if (h.right !== s.right && h.end === s.start && h.end - 1 > h.start) h.end--;
      }
      held = held.filter((h) => h.end > s.start);
      held.push(s);
      out.push(s);
    }
  }
  return out;
}

function handTracks(spans: Span[]): [SmfEvent[], SmfEvent[]] {
  const rh = [trackName(0, 'Piano RH'), program(0, 0, 0)];
  const lh = [trackName(0, 'Piano LH'), program(0, 0, 0)];
  for (const s of separate(spans)) (s.right ? rh : lh).push(noteOn(s.start, 0, s.pitch, s.velocity), noteOff(s.end, 0, s.pitch));
  return [rh, lh];
}

function partialBar(ticks: number, den: number): [number, number] | null {
  for (let d = den; d <= 64; d *= 2) {
    const n = (ticks * d) / (4 * TPQ);
    if (Number.isInteger(n) && n > 0 && n < 256) return [n, d];
  }
  return null;
}

const playable = (pitch: number) => Number.isInteger(pitch) && pitch >= 0 && pitch <= 127;

const validMetre = ([num, den]: [number, number]) => Number.isInteger(num) && num > 0 && num < 256 && [1, 2, 4, 8, 16, 32, 64, 128].includes(den);

// A fermata slows its bar, the notes stay on the grid
export function playbackTempos(model: Pick<ScoreModel, 'tempos' | 'notes' | 'timeSignature'>): ScoreModel['tempos'] {
  const tempos = model.tempos.filter((t) => t.bpm > 0).sort((a, b) => a.tick - b.tick);
  const held = model.notes.filter((n) => n.fermata && Number.isFinite(n.start) && Number.isFinite(n.end));
  if (!held.length || !tempos.length) return tempos;
  const [num, den] = validMetre(model.timeSignature) ? model.timeSignature : [4, 4];
  const bar = (num * 4 * TPQ) / den;
  const end = Math.max(...held.map((n) => n.end));
  const from = (Math.ceil(end / bar) - 1) * bar;
  const before = (tick: number) => tempos.filter((t) => t.tick <= tick).pop() ?? tempos[0];
  const sec = (tick: number) => {
    let s = 0;
    let at = tempos[0].tick;
    let bpm = tempos[0].bpm;
    for (const t of tempos) {
      if (t.tick >= tick) break;
      s += ((t.tick - at) * 60) / (TPQ * bpm);
      at = t.tick;
      bpm = t.bpm;
    }
    return s + ((tick - at) * 60) / (TPQ * bpm);
  };
  const releases = held.map((n) => sec(n.start) + n.fermata!.seconds).sort((a, b) => a - b);
  const span = releases[Math.floor(releases.length / 2)] - sec(from);
  if (!(span > sec(end) - sec(from))) return tempos;
  const out = [...tempos.filter((t) => t.tick < from), { tick: from, bpm: ((end - from) * 60) / (TPQ * span) }];
  const rest = tempos.filter((t) => t.tick >= end);
  if (rest[0]?.tick !== end && model.notes.some((n) => n.start >= end)) out.push({ tick: end, bpm: before(end).bpm });
  return [...out, ...rest];
}

export function toScoreMidi(model: ScoreModel): Uint8Array {
  const [num, den] = validMetre(model.timeSignature) ? model.timeSignature : [4, 4];
  const bar = (num * 4 * TPQ) / den;
  const unit = (4 * TPQ) / den;
  let pickup = Math.max(0, Math.round(model.pickupTicks || 0));
  if (pickup % bar && !partialBar(pickup % bar, den)) pickup = Math.ceil(pickup / unit) * unit;
  const at = (tick: number) => Math.max(0, Math.round(((tick + pickup) * SCORE_PPQ) / TPQ));

  const conductor: SmfEvent[] = [];
  if (model.title) conductor.push(trackName(0, model.title));
  const part = pickup % bar;
  const partial = part ? partialBar(part, den) : null;
  if (partial) conductor.push(timeSignature(0, partial[0], partial[1]), timeSignature(at(part - pickup), num, den));
  else conductor.push(timeSignature(0, num, den));
  [...model.keys]
    .sort((a, b) => a.tick - b.tick)
    .forEach((k, i) => conductor.push(keySignature(i ? at(k.tick) : 0, k.fifths, k.mode === 'minor')));
  const tempos = playbackTempos(model);
  if (!tempos.length) conductor.push(tempo(0, 120));
  tempos.forEach((t, i) => conductor.push(tempo(i ? at(t.tick) : 0, t.bpm)));

  const spans = model.notes
    .filter((n) => playable(n.pitch) && Number.isFinite(n.start) && Number.isFinite(n.end))
    .map((n) => {
      const start = at(n.start);
      return { pitch: n.pitch, start, end: Math.max(start + 1, at(n.end)), velocity: velocityOf(n.velocity), right: n.staff === 1 };
    });
  const end = spans.reduce((m, s) => Math.max(m, s.end), 0);
  return writeSmf(SCORE_PPQ, [conductor, ...handTracks(spans)], end);
}

export function toRawMidi(notes: NoteInput[], title: string): Uint8Array {
  const ms = (s: number) => Math.round(Math.max(0, s) * 1000);
  const spans = notes
    .filter((n) => playable(n.pitch) && Number.isFinite(n.onset) && Number.isFinite(n.offset))
    .map((n) => {
      const start = ms(n.onset);
      const end = ms(n.offset);
      return {
        pitch: n.pitch,
        start,
        end: end > start ? end : start + RAW_MIN_TICKS,
        velocity: velocityOf(n.velocity),
        right: n.hand ? n.hand === 'R' : n.pitch >= 60,
      };
    });
  const conductor: SmfEvent[] = [tempo(0, RAW_BPM)];
  if (title) conductor.unshift(trackName(0, title));
  const end = spans.reduce((m, s) => Math.max(m, s.end), 0);
  return writeSmf(RAW_PPQ, [conductor, ...handTracks(spans)], end);
}
