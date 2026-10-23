import { TPQ } from '../contracts.ts';
import type { Hand, ImportedScore, ImportHints, NoteInput, ScoreSource } from '../contracts.ts';
import { readMidi, type MidiFile, type MidiNote } from '../midi/index.ts';
import { checkLength, gridSource, usableMetre, type GridNote } from './grid.ts';
import { handFromName, namedHands, pitchHands, warnUnlabelled } from './hands.ts';

const PERCUSSION = 9;
const SUSTAIN = 64;
export const TRUST_SHARE = 0.95;
export const MIN_PEDAL_S = 0.05;

type Pedal = { on: number; off: number };

interface Part {
  name: string;
  channels: number[];
  notes: MidiNote[];
  program: number;
}

type Clock = (tick: number) => number;

export function importMidi(bytes: Uint8Array): ImportedScore {
  const file = readMidi(bytes);
  if (!(file.ppq > 0)) throw new Error('MIDI file has no ticks per quarter note');
  const warnings: string[] = [];
  const declared = bytes.length >= 12 ? (bytes[10] << 8) | bytes[11] : 0;
  if (file.tracks.length < declared) warnings.push(`the file ends early: ${file.tracks.length} of ${declared} tracks read`);

  const all = partsOf(file, warnings);
  const parts = cleaned(pianoParts(all, warnings), file.ppq, warnings);
  if (!parts.length) throw new Error(file.tracks.some((t) => t.notes.length) ? 'the MIDI file holds only percussion' : 'the MIDI file has no notes');
  const hands = handsOf(parts, warnings);
  const clock = clockOf(file);
  const lastTick = parts.reduce((m, p) => p.notes.reduce((x, n) => Math.max(x, n.end), m), 0);
  const pedal = pedalSpans(file, ignoredChannels(all, parts), clock(lastTick), clock);
  const hints: ImportHints = { hands: hands.some((h) => h) ? 'tracks' : 'none', warnings };
  const title = file.tracks[0]?.name.trim();
  // U+FFFD, a title in Shift-JIS or GBK
  if (title && !title.includes(String.fromCharCode(0xfffd)) && (file.format === 0 || !file.tracks[0].notes.length) && !handFromName(title)) hints.title = title;

  const share = onGridShare(
    parts.flatMap((p) => p.notes.map((n) => n.start)),
    file.ppq,
  );
  const key = keyOf(file);
  const metred = file.timeSignatures.some((s) => usableMetre(s.num, s.den));
  const trusted = share >= TRUST_SHARE && metred;
  if (key && (trusted || key.fifths || key.minor)) {
    hints.keyFifths = key.fifths;
    hints.mode = key.minor ? 'minor' : 'major';
    if (key.changes) warnings.push('key changes are not carried over: the first key is used');
  }

  if (!trusted) {
    checkLength(lastTick / file.ppq);
    warnings.push(
      metred
        ? `${Math.round(share * 100)}% of onsets lie on the file's beat grid: tempo and metre will be estimated`
        : 'no time signature in the file: tempo and metre will be estimated',
    );
    const notes: NoteInput[] = parts.flatMap((p, i) =>
      p.notes.map((n) => ({ pitch: n.pitch, onset: clock(n.start), offset: clock(n.end), velocity: n.velocity, hand: hands[i] })),
    );
    notes.sort((a, b) => a.onset - b.onset || a.pitch - b.pitch);
    const source: ScoreSource = { notes };
    if (pedal.length) source.pedal = pedal;
    return { format: 'midi', source, hints };
  }

  const { ts, pickup } = metre(file, warnings);
  if (!file.tempos.some((t) => t.usPerQuarter > 0)) {
    warnings.push('no tempo in the file: 120 bpm assumed');
    hints.tempoAssumed = true;
  }
  const notes = parts.flatMap((p, i) => gridNotes(p, hands[i], file.ppq, clock));
  warnUnlabelled(notes, warnings);
  const source = gridSource({
    notes,
    timeSignature: ts,
    pickupTicks: Math.round((pickup * TPQ) / file.ppq),
    tempos: tempoPoints(file).map((t) => ({ tick: (t.tick * TPQ) / file.ppq, bpm: 60e6 / t.us })),
  });
  const rhythm = source.rhythm!;
  if (pedal.length) source.pedal = pedal;
  hints.tempoBpm = rhythm.tempos[0].bpm;
  hints.timeSignature = ts;
  hints.pickupQuarters = rhythm.pickupTicks / TPQ;
  return { format: 'midi', source, hints };
}

function ignoredChannels(all: Part[], kept: Part[]): Set<number> {
  const keep = new Set(kept.flatMap((p) => p.channels));
  const out = new Set(all.flatMap((p) => p.channels).filter((c) => !keep.has(c)));
  out.add(PERCUSSION);
  return out;
}

// Up and down on one tick is a re-pedal
function pedalSpans(file: MidiFile, ignored: Set<number>, lastOff: number, clock: Clock): Pedal[] {
  const spans: Pedal[] = [];
  for (const t of file.tracks) {
    const open = new Map<number, number>();
    for (const e of t.events) {
      if ((e.status & 0xf0) !== 0xb0 || e.data[0] !== SUSTAIN) continue;
      const ch = e.status & 0x0f;
      if (ignored.has(ch)) continue;
      const at = open.get(ch);
      if (e.data[1] >= 64) {
        if (at === undefined) open.set(ch, e.tick);
      } else if (at !== undefined) {
        spans.push({ on: clock(at), off: clock(e.tick) });
        open.delete(ch);
      }
    }
    for (const tick of open.values()) spans.push({ on: clock(tick), off: lastOff });
  }
  const kept = spans.filter((s) => s.on < lastOff && s.off - s.on >= MIN_PEDAL_S - 1e-9).sort((a, b) => a.on - b.on || a.off - b.off);
  const out: Pedal[] = [];
  for (const s of kept) {
    const last = out[out.length - 1];
    if (last && s.on < last.off) last.off = Math.max(last.off, s.off);
    else out.push(s);
  }
  return out;
}

export function onGridShare(onsets: number[], ppq: number): number {
  if (!onsets.length) return 0;
  const tol = Math.max(1, ppq / 480);
  return onsets.filter((t) => gridTick(t, ppq, tol) !== null).length / onsets.length;
}

function gridTick(t: number, ppq: number, tol: number): number | null {
  let best: number | null = null;
  let dist = Infinity;
  for (const div of [16, 12]) {
    const k = Math.round((t * div) / ppq);
    const d = Math.abs(t - (k * ppq) / div);
    if (d <= tol && d < dist) {
      dist = d;
      best = (k * TPQ) / div;
    }
  }
  return best;
}

function partsOf(file: MidiFile, warnings: string[]): Part[] {
  let drums = 0;
  let range = 0;
  const tracks = file.tracks
    .map((t) => {
      const notes = t.notes.filter((n) => n.channel !== PERCUSSION);
      const keys = notes.filter((n) => n.pitch < 128);
      drums += t.notes.length - notes.length;
      range += notes.length - keys.length;
      return { name: t.name, notes: keys.map((n) => (n.velocity > 127 ? { ...n, velocity: 127 } : n)) };
    })
    .filter((t) => t.notes.length);
  if (drums) warnings.push(`${drums} percussion notes (MIDI channel 10) ignored`);
  if (range) warnings.push(`${range} notes outside the MIDI range skipped`);
  const programs = programChanges(file);
  const part = (name: string, notes: MidiNote[]): Part => ({
    name,
    channels: [...new Set(notes.map((n) => n.channel))].sort((a, b) => a - b),
    notes,
    program: programAt(programs, notes[0]),
  });
  if (tracks.length === 1) {
    const [t] = tracks;
    const channels = [...new Set(t.notes.map((n) => n.channel))].sort((a, b) => a - b);
    if (channels.length > 1) return channels.map((c) => part(t.name, t.notes.filter((n) => n.channel === c)));
  }
  return tracks.map((t) => part(t.name, t.notes));
}

function programChanges(file: MidiFile): Map<number, { tick: number; program: number }[]> {
  const out = new Map<number, { tick: number; program: number }[]>();
  for (const t of file.tracks) {
    for (const e of t.events) {
      if ((e.status & 0xf0) !== 0xc0) continue;
      const list = out.get(e.status & 0x0f) ?? [];
      list.push({ tick: e.tick, program: e.data[0] });
      out.set(e.status & 0x0f, list);
    }
  }
  for (const list of out.values()) list.sort((a, b) => a.tick - b.tick);
  return out;
}

function programAt(programs: Map<number, { tick: number; program: number }[]>, n: MidiNote): number {
  const list = programs.get(n.channel);
  if (!list) return 0;
  let p = list[0].program;
  for (const c of list) if (c.tick <= n.start) p = c.program;
  return p;
}

// GM pianos are programs 0-7, no program change reads as 0
function pianoParts(parts: Part[], warnings: string[]): Part[] {
  if (parts.length <= 2) return parts;
  const piano = parts.filter((p) => p.program <= 7);
  const kept = piano.length ? piano : parts;
  if (kept.length < parts.length) warnings.push(`${parts.length - kept.length} non-piano tracks ignored`);
  if (kept.length > 2) warnings.push(`${kept.length} tracks merged into one piano score`);
  return kept;
}

function cleaned(parts: Part[], ppq: number, warnings: string[]): Part[] {
  let dropped = 0;
  let lengthened = 0;
  const out = parts.map((p) => {
    const byKey = new Map<number, MidiNote[]>();
    for (const n of p.notes) {
      const k = n.channel * 128 + n.pitch;
      const list = byKey.get(k) ?? [];
      list.push({ ...n });
      byKey.set(k, list);
    }
    const notes: MidiNote[] = [];
    for (const list of byKey.values()) {
      list.sort((a, b) => a.start - b.start || b.end - a.end);
      const kept: MidiNote[] = [];
      for (const n of list) {
        const prev = kept[kept.length - 1];
        if (prev && prev.start === n.start) {
          dropped++;
          continue;
        }
        if (prev && prev.end > n.start) prev.end = n.start;
        kept.push(n);
      }
      kept.forEach((n, i) => {
        if (n.end > n.start) return;
        n.end = Math.min(n.start + Math.max(1, Math.round(ppq / 4)), kept[i + 1]?.start ?? Infinity);
        lengthened++;
      });
      notes.push(...kept);
    }
    notes.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
    return { ...p, notes };
  });
  if (dropped) warnings.push(`${dropped} duplicate notes dropped`);
  if (lengthened) warnings.push(`${lengthened} notes without a length were given a sixteenth`);
  return out;
}

const meanPitch = (p: Part) => p.notes.reduce((s, n) => s + n.pitch, 0) / p.notes.length;

function handsOf(parts: Part[], warnings: string[]): (Hand | null)[] {
  const groups = parts.map((p) => ({ name: p.name, pitches: p.notes.map((n) => n.pitch) }));
  const named = namedHands(groups, warnings);
  if (named) return named;
  if (parts.length !== 2) return parts.map(() => null);
  const [a, b] = parts;
  // channels 0 and 1 are RH and LH by convention
  if (a.channels.length === 1 && b.channels.length === 1 && a.channels[0] + b.channels[0] === 1) {
    const [r, l] = a.channels[0] === 0 ? [a, b] : [b, a];
    if (meanPitch(r) >= meanPitch(l) - 2) return r === a ? ['R', 'L'] : ['L', 'R'];
  }
  return pitchHands(groups[0], groups[1]) ?? [null, null];
}

function tempoPoints(file: MidiFile): { tick: number; us: number }[] {
  const sorted = file.tempos.filter((t) => t.usPerQuarter > 0).map((t, i) => ({ t, i }));
  sorted.sort((x, y) => x.t.tick - y.t.tick || x.i - y.i);
  const out: { tick: number; us: number }[] = [];
  for (const { t } of sorted) {
    const last = out[out.length - 1];
    if (last && last.tick === t.tick) last.us = t.usPerQuarter;
    else out.push({ tick: t.tick, us: t.usPerQuarter });
  }
  if (!out.length || out[0].tick > 0) out.unshift({ tick: 0, us: 500000 });
  return out;
}

function clockOf(file: MidiFile): Clock {
  const points = tempoPoints(file);
  const acc = [0];
  for (let i = 1; i < points.length; i++) acc.push(acc[i - 1] + ((points[i].tick - points[i - 1].tick) * points[i - 1].us) / (1e6 * file.ppq));
  const ticks = points.map((p) => p.tick);
  return (tick) => {
    const i = Math.max(0, upto(ticks, tick));
    return acc[i] + ((tick - points[i].tick) * points[i].us) / (1e6 * file.ppq);
  };
}

function keyOf(file: MidiFile): { fifths: number; minor: boolean; changes: boolean } | null {
  const keys = [...file.keySignatures].sort((a, b) => a.tick - b.tick);
  if (!keys.length) return null;
  const first = keys[0];
  return { fifths: Math.max(-7, Math.min(7, first.fifths)), minor: first.minor, changes: keys.some((k) => k.fifths !== first.fifths) };
}

function metre(file: MidiFile, warnings: string[]): { ts: [number, number]; pickup: number } {
  const sigs: { tick: number; num: number; den: number }[] = [];
  for (const s of file.timeSignatures.filter((x) => usableMetre(x.num, x.den)).sort((a, b) => a.tick - b.tick)) {
    const last = sigs[sigs.length - 1];
    if (last && last.tick === s.tick) sigs[sigs.length - 1] = s;
    else if (!last || last.num !== s.num || last.den !== s.den) sigs.push(s);
  }
  if (!sigs.length) return { ts: [4, 4], pickup: 0 };
  const bar = (s: { num: number; den: number }) => (s.num * 4 * file.ppq) / s.den;
  let i = 0;
  if (sigs.length > 1 && sigs[1].tick > 0 && sigs[1].tick <= bar(sigs[0]) && sigs[1].tick < bar(sigs[1])) i = 1;
  const ts: [number, number] = [sigs[i].num, sigs[i].den];
  if (sigs.slice(i + 1).some((s) => s.num !== ts[0] || s.den !== ts[1])) warnings.push(`time signature changes are not supported: ${ts[0]}/${ts[1]} is used throughout`);
  return { ts, pickup: i ? sigs[1].tick : 0 };
}

function upto(sorted: number[], x: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] > x) hi = mid;
    else lo = mid + 1;
  }
  return lo - 1;
}

function after(sorted: number[], x: number): number {
  const i = upto(sorted, x) + 1;
  return i < sorted.length ? sorted[i] : Infinity;
}

// An end just short of the next onset (a gate under 100 %) becomes that onset
function gridNotes(p: Part, hand: Hand | null, ppq: number, clock: Clock): GridNote[] {
  const tol = Math.max(1, ppq / 480);
  const snapped = p.notes.map((n) => gridTick(n.start, ppq, tol));
  const starts = p.notes.map((n, i) => snapped[i] ?? Math.round((n.start * TPQ) / ppq));
  const onsets = [...new Set(starts)].sort((a, b) => a - b);
  const byPitch = new Map<number, number[]>();
  p.notes.forEach((n, i) => {
    const list = byPitch.get(n.pitch);
    if (list) list.push(starts[i]);
    else byPitch.set(n.pitch, [starts[i]]);
  });
  for (const list of byPitch.values()) list.sort((a, b) => a - b);
  return p.notes.map((n, i) => {
    const start = starts[i];
    const raw = (n.end * TPQ) / ppq;
    const next = after(onsets, start);
    const ioi = next - start;
    const gap = next - raw;
    const onEnd = gridTick(n.end, ppq, tol);
    let end: number;
    if (gap >= (-tol * TPQ) / ppq && (gap < Math.min(TPQ / 4, ioi / 4) || (ioi <= TPQ / 2 && gap <= ioi / 4))) end = next;
    else if (onEnd !== null && onEnd > start) end = onEnd;
    else if (snapped[i] === null) end = Math.round(raw);
    else end = roundUp(start, raw);
    end = Math.max(start + 1, Math.min(end, after(byPitch.get(n.pitch)!, start)));
    return { pitch: n.pitch, start, end, hand, velocity: n.velocity, onset: clock(n.start), offset: clock(n.end) };
  });
}

function roundUp(start: number, raw: number): number {
  const d = Math.max(1, raw - start);
  let best = Infinity;
  for (const base of [TPQ / 16, TPQ / 12]) {
    let step = base;
    while (step * 4 <= d) step *= 2;
    best = Math.min(best, Math.ceil(d / step - 1e-9) * step);
  }
  return start + best;
}
