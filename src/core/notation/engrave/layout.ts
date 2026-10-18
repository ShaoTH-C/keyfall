import type { QNote, ScoreModel, Spelling } from '../../contracts.ts';
import { TPQ } from '../../contracts.ts';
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

function printedTempos(tempos: ScoreModel['tempos'], first: number): EngravedTempo[] {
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
  return out;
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

  const ottava: (8 | -8 | 0)[][] = [0, 1].map((s) => {
    const marks = bars.map(() => 0 as 8 | -8 | 0);
    for (const o of model.ottavas) {
      if (o.staff !== s + 1 || !(o.end > o.start)) continue;
      for (let i = barAt(o.start); i <= barAt(o.end - 1); i++) if (!perBar[s][1][i].length) marks[i] = o.shift;
    }
    return marks;
  });

  const tempos = printedTempos(model.tempos, first);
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
      const o = ottava[s][i];
      return {
        staff: (s + 1) as 1 | 2,
        voices,
        clef: clefs[s][i],
        clefChange: i > 0 && clefs[s][i] !== clefs[s][i - 1],
        ottavaStart: o && (i === 0 || ottava[s][i - 1] !== o) ? o : undefined,
        ottavaStop: o && (i === bars.length - 1 || ottava[s][i + 1] !== o) ? o : undefined,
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
  for (const s of [0, 1]) {
    assignAccidentals(
      measures.map((m) => ({ fifths: m.fifths, voices: m.staves[s].voices.map((v) => v.events) })),
      courtesy,
    );
  }
  const warnings = placeMarks(model, measures, barAt);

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
