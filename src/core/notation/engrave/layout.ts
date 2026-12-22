import type { ChordSymbol, QNote, ScoreModel, Spelling } from '../../contracts.ts';
import { TPQ } from '../../contracts.ts';
import { chordName } from '../harmony/templates.ts';
import { assignAccidentals } from './accidentals.ts';
import { assignBeams } from './beams.ts';
import { placeMarks } from './marks.ts';
import {
  MIN_UNIT,
  decompose,
  gcd,
  makeMeter,
  notePoints,
  noteValue,
  restPoints,
  splitPoints,
  typeTicks,
  type Meter,
  type NoteType,
  type NoteValue,
} from './meter.ts';
import type { ClefSign, EngravedEvent, EngravedMeasure, EngravedScore, EngravedStaff, EngravedTempo, EngravedVoice, Head } from './types.ts';

export interface EngraveOptions {
  courtesy?: boolean;
  warnings?: string[];
  // 0 leaves the breaks to the renderer
  systemBars?: number;
}

interface Chord {
  start: number;
  end: number;
  notes: QNote[];
}

interface Bar {
  start: number;
  end: number;
  barStart: number;
  number: number;
  implicit: boolean;
}

interface Window {
  s: number;
  e: number;
  actual: number;
  normal: number;
  normalType: NoteType;
  levels: number[];
}

interface Item {
  c: Chord;
  s: number;
  e: number;
}

const STEP_PC: Record<Spelling['step'], number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const SHARP_NAMES: [Spelling['step'], -1 | 0 | 1][] = [
  ['C', 0], ['C', 1], ['D', 0], ['D', 1], ['E', 0], ['F', 0], ['F', 1], ['G', 0], ['G', 1], ['A', 0], ['A', 1], ['B', 0],
];
const FLAT_NAMES: [Spelling['step'], -1 | 0 | 1][] = [
  ['C', 0], ['D', -1], ['D', 0], ['E', -1], ['E', 0], ['F', 0], ['G', -1], ['G', 0], ['A', -1], ['A', 0], ['B', -1], ['B', 0],
];

function spellingPitch(s: Spelling): number {
  return STEP_PC[s.step] + s.alter + 12 * (s.octave + 1);
}

function defaultSpelling(pitch: number, fifths: number): Spelling {
  const [step, alter] = (fifths < 0 ? FLAT_NAMES : SHARP_NAMES)[((pitch % 12) + 12) % 12];
  return { step, alter, octave: Math.floor((pitch - alter) / 12) - 1 };
}

function cleanNotes(notes: QNote[], first: number, fifths: number): QNote[] {
  const out: QNote[] = [];
  for (const n of notes) {
    const start = Math.max(first, Math.round(n.start));
    const end = Math.round(n.end);
    if (!(end > start) || !Number.isFinite(end) || !Number.isInteger(n.pitch) || n.pitch < 0 || n.pitch > 127) continue;
    const staff = n.staff === 1 || n.staff === 2 ? n.staff : n.pitch >= 60 ? 1 : 2;
    const spelling = n.spelling && spellingPitch(n.spelling) === n.pitch ? n.spelling : defaultSpelling(n.pitch, fifths);
    out.push({ ...n, start, end, staff, voice: n.voice === 2 ? 2 : 1, spelling });
  }
  return out;
}

function toChords(notes: QNote[]): Chord[] {
  const byStart = new Map<number, QNote[]>();
  for (const n of notes) {
    const list = byStart.get(n.start);
    if (list) list.push(n);
    else byStart.set(n.start, [n]);
  }
  const starts = [...byStart.keys()].sort((a, b) => a - b);
  return starts.map((start, i) => {
    const sorted = byStart.get(start)!.sort((a, b) => a.pitch - b.pitch || b.end - a.end);
    const uniq = sorted.filter((n, j) => j === 0 || sorted[j - 1].pitch !== n.pitch);
    let end = Math.max(...uniq.map((n) => n.end));
    if (i + 1 < starts.length) end = Math.min(end, starts[i + 1]);
    return { start, end, notes: uniq };
  });
}

function sliceByBars(chords: Chord[], bars: Bar[]): Chord[][] {
  const out: Chord[][] = [];
  let i = 0;
  for (const b of bars) {
    while (i < chords.length && chords[i].end <= b.start) i++;
    const list: Chord[] = [];
    for (let j = i; j < chords.length && chords[j].start < b.end; j++) list.push(chords[j]);
    out.push(list);
  }
  return out;
}

const isPow2 = (n: number) => Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0;

function makeWindow(s: number, size: number, actual: number, normal: number): Window {
  const written = (size * actual) / normal;
  const unit = size / normal;
  const levels = [written];
  if (actual === 6) levels.push(written / 2);
  for (let d = unit; d >= MIN_UNIT && Number.isInteger(d); d /= 2) levels.push(d);
  return { s, e: s + size, actual, normal, normalType: noteValue(unit)!.type, levels };
}

function findTuplets(items: Item[], ms: number, me: number, meter: Meter): Window[] {
  if (meter.compound) return [];
  const set = new Set<number>();
  for (const it of items) set.add(it.s).add(it.e);
  const points = [...set].filter((p) => p > ms && p < me).sort((a, b) => a - b);
  if (points.every((p) => p % MIN_UNIT === 0)) return [];
  const chosen: Window[] = [];
  for (const size of meter.levels) {
    if (size < TPQ / 2 || !isPow2(size / MIN_UNIT)) continue;
    for (let w = Math.ceil(ms / size) * size; w + size <= me; w += size) {
      if (chosen.some((c) => c.s < w + size && c.e > w)) continue;
      const inside = points.filter((p) => p > w && p < w + size);
      const odd = inside.filter((p) => p % MIN_UNIT !== 0);
      if (!odd.length) continue;
      const fits = (n: number) => Number.isInteger(size / n) && inside.every((p) => (p - w) % (size / n) === 0);
      const bothHalves = odd.some((p) => p < w + size / 2) && odd.some((p) => p > w + size / 2);
      if (fits(3)) chosen.push(makeWindow(w, size, 3, 2));
      else if (size <= meter.beat && fits(6) && bothHalves) chosen.push(makeWindow(w, size, 6, 4));
      else if (size <= meter.beat && fits(5)) chosen.push(makeWindow(w, size, 5, 4));
    }
  }
  return chosen;
}

const stray = (p: number, windows: Window[]) => p % MIN_UNIT !== 0 && !windows.some((w) => p > w.s && p < w.e);

function snapStrays(items: Item[], windows: Window[], ms: number, me: number): Item[] {
  const grid = MIN_UNIT * 4;
  const snap = (p: number) => (stray(p, windows) ? Math.min(me, Math.max(ms, Math.round(p / grid) * grid)) : p);
  const out: Item[] = [];
  let prevEnd = ms;
  for (const it of items) {
    const s = Math.max(snap(it.s), prevEnd);
    const e = snap(it.e);
    if (e <= s) continue;
    out.push({ c: it.c, s, e });
    prevEnd = e;
  }
  return out;
}

function valueTicks(v: NoteValue): number {
  return typeTicks(v.type) * (v.dots ? 1.5 : 1);
}

function layoutVoice(chords: Chord[], b: Bar, meter: Meter, primary: boolean): EngravedEvent[] {
  const off = b.barStart;
  const ms = b.start - off;
  const me = b.end - off;
  if (!chords.length) {
    if (!primary) return [];
    if (me - ms === meter.bar) return [{ kind: 'mrest', start: b.start, end: b.end, dots: 0, heads: [], beams: [] }];
  }
  let items: Item[] = chords.map((c) => ({ c, s: Math.max(c.start, b.start) - off, e: Math.min(c.end, b.end) - off }));
  let windows = findTuplets(items, ms, me, meter);
  if (items.some((it) => stray(it.s, windows) || stray(it.e, windows))) {
    items = snapStrays(items, windows, ms, me);
    windows = findTuplets(items, ms, me, meter);
  }

  const out: EngravedEvent[] = [];
  const emit = (kind: 'chord' | 'rest' | 'skip', s: number, e: number, chord?: Chord) => {
    const cuts = new Set([s, e]);
    for (const w of windows) {
      if (w.s > s && w.s < e) cuts.add(w.s);
      if (w.e > s && w.e < e) cuts.add(w.e);
    }
    const bounds = [...cuts].sort((x, y) => x - y);
    const pieces: EngravedEvent[] = [];
    for (let k = 0; k + 1 < bounds.length; k++) {
      const a = bounds[k];
      const z = bounds[k + 1];
      const w = windows.find((x) => a >= x.s && z <= x.e);
      if (kind === 'skip' && !w) {
        pieces.push({ kind: 'skip', start: a + off, end: z + off, dots: 0, heads: [], beams: [] });
        continue;
      }
      const isChord = kind === 'chord';
      let pts: number[];
      if (w) {
        const f = w.actual / w.normal;
        pts = splitPoints((a - w.s) * f, (z - w.s) * f, { levels: w.levels, tolerance: isChord ? 1 : 0 }).map((x) => w.s + x / f);
      } else pts = isChord ? notePoints(a, z, meter) : restPoints(a, z, meter);
      for (let i = 0; i + 1 < pts.length; i++) {
        const f = w ? w.actual / w.normal : 1;
        const written = Math.round((pts[i + 1] - pts[i]) * f);
        const one = noteValue(written);
        const values = one ? [one] : decompose(written);
        let x = pts[i];
        values.forEach((v, j) => {
          const end = j === values.length - 1 ? pts[i + 1] : x + valueTicks(v) / f;
          pieces.push({
            kind: isChord ? 'chord' : 'rest',
            start: x + off,
            end: end + off,
            type: v.type,
            dots: v.dots,
            heads: [],
            beams: [],
            tuplet: w
              ? { actual: w.actual, normal: w.normal, normalType: w.normalType, start: w.s + off, end: w.e + off, first: false, last: false, bracket: true }
              : undefined,
          });
          x = end;
        });
      }
    }
    if (chord) {
      pieces.forEach((p, i) => {
        const tieStop = i > 0 || chord.start < b.start;
        const tieStart = i < pieces.length - 1 || chord.end > b.end;
        p.heads = chord.notes.map((n) => ({ qid: n.id, pitch: n.pitch, spelling: n.spelling, tieStart, tieStop, id: '', ...(n.color ? { color: n.color } : {}) }));
      });
    }
    out.push(...pieces);
  };

  let t = ms;
  for (const it of items) {
    if (it.s > t) emit(primary ? 'rest' : 'skip', t, it.s);
    emit('chord', it.s, it.e, it.c);
    t = it.e;
  }
  // Verovio shortens a bar whose last voice stops early
  if (t < me) emit(primary ? 'rest' : 'skip', t, me);
  return out;
}

function closeTies(measures: EngravedMeasure[]): void {
  const linked = (a: Head, b: Head) => a.qid === b.qid && a.pitch === b.pitch && a.tieStart && b.tieStop;
  for (const s of [0, 1]) {
    for (const voice of [1, 2]) {
      let prev: EngravedEvent | undefined;
      for (const m of measures) {
        for (const e of m.staves[s].voices.find((v) => v.voice === voice)?.events ?? []) {
          const p = prev?.kind === 'chord' && prev.end === e.start ? prev : undefined;
          for (const x of prev?.heads ?? []) if (x.tieStart && !(p && e.heads.some((h) => linked(x, h)))) x.tieStart = false;
          for (const h of e.heads) if (h.tieStop && !(p && p.heads.some((x) => linked(x, h)))) h.tieStop = false;
          prev = e;
        }
      }
      for (const x of prev?.heads ?? []) x.tieStart = false;
    }
  }
}

function markTuplets(events: EngravedEvent[], beamGroups: EngravedEvent[][]): void {
  for (let i = 0; i < events.length; ) {
    const t = events[i].tuplet;
    if (!t) {
      i++;
      continue;
    }
    let j = i;
    while (j < events.length && events[j].tuplet?.start === t.start) j++;
    const members = events.slice(i, j);
    const oneBeam = beamGroups.some((g) => g.length === members.length && g[0] === members[0] && g[g.length - 1] === members[members.length - 1]);
    members.forEach((e, k) => {
      e.tuplet!.first = k === 0;
      e.tuplet!.last = k === members.length - 1;
      e.tuplet!.bracket = !oneBeam;
    });
    i = j;
  }
}

function printedTempos(tempos: ScoreModel['tempos'], first: number, closing: number): EngravedTempo[] {
  const sorted = tempos
    .filter((t) => t.bpm > 0 && Number.isFinite(t.bpm))
    .map((t) => ({ tick: Math.max(first, Math.round(t.tick)), bpm: t.bpm }))
    .sort((a, b) => a.tick - b.tick);
  const out: EngravedTempo[] = [];
  for (const t of sorted) {
    const last = out[out.length - 1];
    if (last && last.tick === t.tick) out.pop();
    const ref = out[out.length - 1];
    if (!ref || Math.abs(t.bpm / ref.bpm - 1) >= 0.04) out.push(t);
  }
  let rit = false;
  for (let i = 1; i < out.length; i++) {
    if (out[i].tick < closing) continue;
    if (rit) out[i].hidden = true;
    else if (out[i].bpm < out[i - 1].bpm) {
      out[i].words = 'rit.';
      rit = true;
    }
  }
  return out;
}

type Ottava = ScoreModel['ottavas'][number];

interface Shifted {
  e: EngravedEvent;
  voice: 1 | 2;
  o?: Ottava;
}

// Verovio reads octaves in document order, so a two-voice bar not all under one span stays at pitch
function markOttavas(measures: EngravedMeasure[], ottavas: ScoreModel['ottavas'], onsetOf: Map<number, number>): void {
  ([0, 1] as const).forEach((s) => {
    const spans = ottavas.filter((o) => o.staff === s + 1 && o.end > o.start);
    const spanOf = (e: EngravedEvent) => {
      const t = onsetOf.get(e.heads[0].qid);
      return t === undefined ? undefined : spans.find((o) => t >= o.start && t < o.end);
    };
    const bars = measures.map((m) => {
      const cs = m.staves[s].voices.flatMap((v) => v.events.filter((e) => e.kind === 'chord').map((e): Shifted => ({ e, voice: v.voice, o: spanOf(e) })));
      if (new Set(cs.map((c) => c.voice)).size > 1 && new Set(cs.map((c) => c.o)).size > 1) for (const c of cs) c.o = undefined;
      return cs;
    });
    bars.forEach((cs, i) => {
      const o = cs[0]?.o;
      if (!o || !cs.some((c) => c.voice === 2)) return;
      const next = bars.slice(i + 1).find((x) => x.length);
      if (next && next[0].o === o) return;
      const last = (voice: 1 | 2) => cs.filter((c) => c.voice === voice).pop()?.e.start ?? -Infinity;
      if (last(1) > last(2)) measures[i].staves[s].voice2First = true;
    });
    let on: Ottava | undefined;
    let held: EngravedEvent | undefined;
    bars.forEach((cs, i) => {
      const order = measures[i].staves[s].voice2First ? [...cs.filter((c) => c.voice === 2), ...cs.filter((c) => c.voice === 1)] : cs;
      for (const { e, o } of order) {
        if (o !== on) {
          if (on && held) held.ottavaStop = on.shift;
          if (o) e.ottavaStart = o.shift;
          on = o;
        }
        if (o) held = e;
      }
    });
    if (on && held) held.ottavaStop = on.shift;
  });
}

// staff spaces, from LAYOUT in src/web/render/verovio.ts
const SYSTEM_SPACES = 111.3;
const MIN_FILL = 0.88;

// Verovio's natural bar width in staff spaces, fitted to 7,030 bars
const BAR = {
  base: 1.474, duration: 0.972, gap: 1.648, near: 0.084, last: 1.684, lead: 0.942, leadMore: 0.413,
  dot: 0.566, second: 1.111, clash: 1.007, rest: 0.24, acc: 0.162, accNear: 0.675, accMore: 0.196, arpeggio: 0.657,
  clefNext: 1.349, key: 4.112, cancel: 0.599, chord: 1.941, chordChar: 0.957, chordEnd: 0.076,
};

interface Onset {
  t: number;
  acc: number;
  dot: boolean;
  second: boolean;
  rest: boolean;
  arpeggio: boolean;
  clash: boolean;
  near: boolean;
  accNear: boolean;
}

const step = (h: Head) => h.spelling.octave * 7 + 'CDEFGAB'.indexOf(h.spelling.step);

function barOnsets(m: EngravedMeasure): Onset[] {
  const at = new Map<number, Onset>();
  const upper = new Map<string, number[]>();
  const heads = [new Map<number, number[]>(), new Map<number, number[]>()];
  const signs = [new Map<number, number[]>(), new Map<number, number[]>()];
  for (const st of m.staves) {
    for (const v of st.voices) {
      for (const e of v.events) {
        if (e.kind === 'skip') continue;
        let o = at.get(e.start);
        if (!o) at.set(e.start, (o = { t: e.start, acc: 0, dot: false, second: false, rest: false, arpeggio: false, clash: false, near: false, accNear: false }));
        if (e.dots) o.dot = true;
        if (e.kind !== 'chord') {
          o.rest = true;
          continue;
        }
        const ps = e.heads.map(step).sort((a, b) => a - b);
        const signed = e.heads.filter((h) => h.accidental);
        o.acc = Math.max(o.acc, signed.length);
        if (ps.some((p, i) => i > 0 && p - ps[i - 1] === 1)) o.second = true;
        if (e.heads.some((h) => h.arpeggiate)) o.arpeggio = true;
        const key = `${st.staff} ${e.start}`;
        if (v.voice === 1) upper.set(key, ps);
        else if (upper.get(key)?.some((q) => ps.some((p) => Math.abs(p - q) <= 1))) o.clash = true;
        const s = st.staff - 1;
        heads[s].set(e.start, [...(heads[s].get(e.start) ?? []), ...ps]);
        signs[s].set(e.start, [...(signs[s].get(e.start) ?? []), ...signed.map(step)]);
      }
    }
  }
  heads.forEach((byTick, s) => {
    const ticks = [...byTick.keys()].sort((a, b) => a - b);
    for (let j = 1; j < ticks.length; j++) {
      const before = byTick.get(ticks[j - 1])!;
      const o = at.get(ticks[j])!;
      if (byTick.get(ticks[j])!.some((p) => before.some((q) => Math.abs(p - q) <= 1))) o.near = true;
      if (signs[s].get(ticks[j])?.some((p) => before.some((q) => Math.abs(p - q) <= 4))) o.accNear = true;
    }
  });
  return [...at.values()].sort((a, b) => a.t - b.t);
}

function barSpaces(m: EngravedMeasure, clefNext: boolean, chords: [number, number][]): number {
  const os = barOnsets(m);
  let x = BAR.base + (clefNext ? BAR.clefNext : 0) + (m.keyChange && m.index > 0 ? BAR.key + BAR.cancel * Math.abs(m.cancel ?? 0) : 0);
  const left = (o: Onset) => (o.near ? BAR.near : 0) + (o.acc ? BAR.acc + (o.accNear ? BAR.accNear : 0) + BAR.accMore * (o.acc - 1) : 0) + (o.arpeggio ? BAR.arpeggio : 0);
  if (os.length) x += (os[0].acc ? BAR.lead + BAR.leadMore * (os[0].acc - 1) : 0) + (os[0].arpeggio ? BAR.arpeggio : 0);
  const pos: number[] = [];
  os.forEach((o, i) => {
    pos.push(x);
    const right = (o.dot ? BAR.dot : 0) + (o.second ? BAR.second : 0) + (o.clash ? BAR.clash : 0) + (o.rest ? BAR.rest : 0);
    const glyphs = i + 1 < os.length ? BAR.gap + right + left(os[i + 1]) : BAR.last + right;
    const d = (i + 1 < os.length ? os[i + 1].t : m.end) - o.t;
    x += Math.max((BAR.duration * (d * (256 / TPQ)) ** 0.6) / 7.2, glyphs);
  });
  if (!os.length) return x;
  let extra = 0;
  let prev: [number, number] | undefined;
  for (const [t, chars] of chords) {
    const k = os.findIndex((o) => o.t >= t);
    let at = (k < 0 ? x : pos[k]) + extra;
    if (prev && at - prev[0] < BAR.chord + BAR.chordChar * prev[1]) {
      extra += BAR.chord + BAR.chordChar * prev[1] - (at - prev[0]);
      at = prev[0] + BAR.chord + BAR.chordChar * prev[1];
    }
    prev = [at, chars];
  }
  if (prev) extra += Math.max(0, BAR.chordEnd + BAR.chordChar * prev[1] - (x + extra - prev[0]));
  return x + extra;
}

function planSystems(measures: EngravedMeasure[], systemBars: number, barTicks: number, harmony: ChordSymbol[]): void {
  let metrePer = systemBars;
  while (metrePer * barTicks < 3 * systemBars * TPQ) metrePer *= 2;
  const chords = measures.map((): [number, number][] => []);
  let at = 0;
  for (const h of [...harmony].filter((h) => Number.isFinite(h.tick)).sort((a, b) => a.tick - b.tick)) {
    const tick = Math.max(measures[0].start, Math.round(h.tick));
    while (at < measures.length && measures[at].end <= tick) at++;
    if (at === measures.length) break;
    const list = chords[at];
    if (list[list.length - 1]?.[0] !== tick) list.push([tick, chordName(h).length]);
  }
  const widths = measures.map((m, i) => barSpaces(m, !!measures[i + 1]?.staves.some((s) => s.clefChange), chords[i]));
  const cuts = [0];
  measures.forEach((m, i) => {
    if (m.rehearsal && m.start - measures[cuts[cuts.length - 1]].start >= 2 * barTicks) cuts.push(i);
  });
  cuts.push(measures.length);
  const room = (a: number) => SYSTEM_SPACES - 3.9 - 1.1 * Math.abs(measures[a].fifths) - (a === 0 ? 2.8 : 0);
  const cost = (a: number, b: number, origin: number, per: number): number => {
    let width = 0;
    let bars = 0;
    for (let i = a; i <= b; i++) {
      width += widths[i];
      bars += (measures[i].end - measures[i].start) / barTicks;
    }
    const fill = room(a) / width;
    if (fill < MIN_FILL && b > a) return Infinity;
    let c = Math.abs(bars - per) + (b === a ? 4 : 0);
    if (fill < 1) c += 10 * (1 - fill) ** 2;
    if (fill > 1.5 && b < measures.length - 1) c += 8 * (fill - 1.5) ** 2;
    if (Math.round((measures[a].start - origin) / barTicks) % per) c += 2;
    return c;
  };
  for (let k = 0; k + 1 < cuts.length; k++) {
    const a0 = cuts[k];
    const n = cuts[k + 1] - a0;
    const median = widths.slice(a0, a0 + n).sort((x, y) => x - y)[n >> 1];
    let per = metrePer;
    while (per < 4 * systemBars && per * median < room(a0) / 2) per *= 2;
    const origin = a0 === 0 && measures[0].implicit && measures.length > 1 ? measures[1].start : measures[a0].start;
    const best = new Float64Array(n + 1).fill(Infinity);
    const from = new Int32Array(n + 1);
    best[0] = 0;
    for (let j = 1; j <= n; j++) {
      for (let i = Math.max(0, j - 2 * per); i < j; i++) {
        const c = best[i] + cost(a0 + i, a0 + j - 1, origin, per);
        if (c < best[j]) {
          best[j] = c;
          from[j] = i;
        }
      }
    }
    for (let j = n; j > 0; j = from[j]) if (a0 + from[j] > 0) measures[a0 + from[j]].newSystem = true;
  }
}

export function engrave(model: ScoreModel, opts: EngraveOptions = {}): EngravedScore {
  const meter = makeMeter(model.timeSignature[0], model.timeSignature[1]);
  const bar = meter.bar;
  let pickup = Math.max(0, Math.round(model.pickupTicks || 0));
  if (pickup % MIN_UNIT) pickup = Math.ceil(pickup / meter.beat) * meter.beat;
  const part = pickup % bar;
  const first = -pickup;
  const keys = [...model.keys].sort((a, b) => a.tick - b.tick);
  const notes = cleanNotes(model.notes, first, keys[0]?.fifths ?? 0);
  const lastEnd = notes.reduce((m, n) => Math.max(m, n.end), 0);
  const fullBars = Math.max(1, Math.ceil(lastEnd / bar), Math.floor(model.measures) - (part ? 1 : 0) - (pickup - part) / bar);

  const bars: Bar[] = [];
  if (part) bars.push({ start: first, end: first + part, barStart: first + part - bar, number: 0, implicit: true });
  for (let t = first + part, k = 1; t < fullBars * bar; t += bar, k++) bars.push({ start: t, end: t + bar, barStart: t, number: k, implicit: false });
  const barAt = (tick: number) => {
    if (tick < first + part) return 0;
    return Math.min(bars.length - 1, (part ? 1 : 0) + Math.floor((tick - first - part) / bar));
  };

  const chords: Chord[][][] = [1, 2].map((staff) =>
    [1, 2].map((voice) => toChords(notes.filter((n) => n.staff === staff && n.voice === voice))),
  );
  const perBar = chords.map((voices) => voices.map((cs) => sliceByBars(cs, bars)));

  const clefs: ClefSign[][] = [1, 2].map((staff) => {
    const at = new Map<number, ClefSign>();
    for (const c of [...model.clefs].filter((c) => c.staff === staff).sort((a, b) => a.tick - b.tick)) at.set(barAt(c.tick), c.sign);
    let cur: ClefSign = staff === 1 ? 'G' : 'F';
    return bars.map((_, i) => (cur = at.get(i) ?? cur));
  });

  const keyAt = new Map<number, ScoreModel['keys'][number]>();
  for (const k of keys) keyAt.set(barAt(k.tick), k);

  const onsets = [...new Set(notes.map((n) => n.start))].sort((a, b) => a - b);
  const final = onsets.length ? onsets[onsets.length - 1] : Infinity;
  const closing = Math.min(bars[Math.max(0, bars.length - 2)].start, final - bar, onsets.length > 1 ? onsets[onsets.length - 2] + 1 : Infinity);
  const tempos = printedTempos(model.tempos, first, closing);
  const courtesy = opts.courtesy ?? true;
  const measures: EngravedMeasure[] = [];
  let fifths = keys[0]?.fifths ?? 0;
  let mode: 'major' | 'minor' = keys[0]?.mode ?? 'major';
  bars.forEach((b, i) => {
    const k = keyAt.get(i);
    let keyChange = i === 0;
    let cancel: number | undefined;
    // D major to B minor keeps the signature, Verovio would repeat it
    if (k && i > 0 && k.fifths !== fifths) {
      keyChange = true;
      if (fifths !== 0) cancel = fifths;
    }
    if (k) {
      fifths = k.fifths;
      mode = k.mode;
    }
    const staves = [0, 1].map((s): EngravedStaff => {
      const voices: EngravedVoice[] = [{ voice: 1, events: layoutVoice(perBar[s][0][i], b, meter, true) }];
      if (perBar[s][1][i].length) voices.push({ voice: 2, events: layoutVoice(perBar[s][1][i], b, meter, false) });
      if (voices.length === 2) {
        for (const e of voices[0].events) if (e.kind === 'chord') e.stem = 'up';
        for (const e of voices[1].events) if (e.kind === 'chord') e.stem = 'down';
      }
      for (const v of voices) markTuplets(v.events, assignBeams(v.events, meter, b.barStart));
      return {
        staff: (s + 1) as 1 | 2,
        voices,
        clef: clefs[s][i],
        clefChange: i > 0 && clefs[s][i] !== clefs[s][i - 1],
        directions: [],
      };
    }) as [EngravedStaff, EngravedStaff];
    measures.push({
      index: i,
      number: b.number,
      implicit: b.implicit,
      start: b.start,
      end: b.end,
      barStart: b.barStart,
      fifths,
      mode,
      keyChange,
      cancel,
      tempos: tempos.filter((t) => barAt(t.tick) === i),
      staves,
    });
  });

  closeTies(measures);
  markOttavas(measures, model.ottavas, new Map(notes.map((n) => [n.id, n.start])));
  for (const s of [0, 1]) {
    assignAccidentals(
      measures.map((m) => ({ fifths: m.fifths, voices: m.staves[s].voices.map((v) => v.events) })),
      courtesy,
    );
  }
  const warnings = placeMarks(model, measures, barAt);
  const per = opts.systemBars ?? 4;
  if (per > 0) planSystems(measures, per, bar, model.harmony ?? []);

  const pieces = new Map<number, number>();
  const used = new Set<string>();
  const unique = (id: string) => {
    let out = id;
    for (let n = 2; used.has(out); n++) out = `${id}x${n}`;
    used.add(out);
    return out;
  };
  let rests = 0;
  let g = TPQ;
  for (const m of measures) {
    for (const t of m.tempos) g = gcd(g, t.tick - m.start);
    for (const st of m.staves) {
      for (const d of st.directions) g = gcd(g, d.tick - m.start);
      for (const v of st.voices) {
        for (const e of v.events) {
          g = gcd(gcd(g, e.end - e.start), e.start - m.start);
          if (e.kind === 'rest' || e.kind === 'mrest') e.id = unique(`r${++rests}`);
          for (const h of e.heads) {
            const n = (pieces.get(h.qid) ?? 0) + 1;
            pieces.set(h.qid, n);
            h.id = unique(n === 1 ? `n${h.qid}` : `n${h.qid}-${n}`);
          }
        }
      }
    }
  }
  opts.warnings?.push(...warnings);
  return { meter, divisions: TPQ / g, measures, warnings };
}
