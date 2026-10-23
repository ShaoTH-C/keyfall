import type { XmlElement } from '@rgrove/parse-xml';
import { TPQ } from '../contracts.ts';
import type { Hand, ImportedScore, ImportHints, ImportOptions, OmrSuspect } from '../contracts.ts';
import { gridSource, usableMetre, type GridNote, type Tempo } from './grid.ts';
import { namedHands, pitchHands, warnUnlabelled } from './hands.ts';
import { readMxl } from './mxl.ts';
import { disagreeing, OMR_SOFTWARE, omrLengths, writtenBars, type WrittenBar } from './omr.ts';
import { mergeMarks, noMarks, playOrder, type Marks } from './repeats.ts';
import { child, childrenNamed, decodeXml, elements, numberAttr, numberOf, parseRoot, textOf } from './xml.ts';

const EPS = 1e-6;
const STEP: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
// quarters
const UNIT: Record<string, number> = { maxima: 32, long: 16, breve: 8, whole: 4, half: 2, quarter: 1, eighth: 0.5, '16th': 0.25, '32nd': 0.125, '64th': 0.0625, '128th': 0.03125 };
const MINOR_MODES = new Set(['minor', 'aeolian', 'dorian', 'phrygian', 'locrian']);
const PIANO = /piano|pno|klavier|clavier|flügel|keyboard|钢琴/i;
const JUMP_WORDS = /(?:^|[^a-z])(?:d\.\s*[cs]\.|da capo|dal segno)/i;
const DEFAULT_VELOCITY = 80;

interface Measure {
  number: string;
  implicit: boolean;
  children: XmlElement[];
}

interface Part {
  id: string;
  name: string;
  instrument: string;
  sound: string;
  program?: number;
  measures: Measure[];
}

interface RawNote {
  m: number;
  pos: number;
  dur: number;
  pitch: number;
  // semitones, written to sounding
  shift: number;
  staff: number;
  voice: string;
  tieStart: boolean;
  tieStop: boolean;
  velocity: number;
  seq: number;
}

interface At {
  m: number;
  pos: number;
}

const COUNTS = {
  grace: 0,
  unpitched: 0,
  headless: 0,
  clamped: 0,
  noDuration: 0,
  badPitch: 0,
  microtones: 0,
  noDivisions: 0,
  composite: 0,
  senza: 0,
  jumpWords: 0,
};
type Counts = typeof COUNTS;

interface PartRead {
  part: Part;
  staves: number;
  content: number[];
  nominal: number[];
  marks: Marks[];
  notes: RawNote[];
  tempos: (At & { bpm: number })[];
  keys: { fifths: number | null; mode: 'major' | 'minor'; shift: number }[];
  times: (At & { ts: [number, number] | null })[];
  counts: Counts;
}

const velocityOf = (dynamics: number) => Math.max(1, Math.min(127, Math.round(dynamics * 0.9)));

export function importMusicXml(text: string, omr?: ImportOptions['omr']): ImportedScore {
  const root = parseRoot(text, 'MusicXML file');
  const reads = scoreParts(root);
  const pitched = reads.filter((r) => r.notes.length);
  const engine = softwareOf(root).find((s) => OMR_SOFTWARE.test(s));
  const reading = omr !== undefined || engine !== undefined;

  const warnings: string[] = [];
  const grand = pitched.filter((r) => r.staves >= 2);
  let used: PartRead[];
  if (grand.length) {
    const pick = grand.find((r) => pianoLike(r.part)) ?? grand[0];
    used = [pick];
    const rest = pitched.filter((r) => r !== pick);
    if (rest.length) warnings.push(`${rest.length} other parts ignored: ${rest.map(nameOf).join(', ')}`);
  } else {
    used = pitched;
    if (used.length > 1) warnings.push(`${used.length} parts merged into one piano score`);
  }
  const ref = used[0];

  const count = Math.max(...reads.map((r) => r.content.length));
  const marks = Array.from({ length: count }, (_, i) => mergeMarks(reads.flatMap((r) => (r.marks[i] ? [r.marks[i]] : []))));
  if (reads.some((r) => r.counts.jumpWords) && !marks.some((m) => m.dacapo || m.dalsegno !== undefined)) warnings.push('D.C./D.S. written only as text: not followed');
  const play = playOrder(marks, warnings);
  const content = play.map((i) => Math.max(0, ...reads.map((r) => r.content[i] ?? 0)));
  const nominal = play.map((i) => ref.nominal[i] ?? ref.nominal[ref.nominal.length - 1] ?? 4);
  const implicit = play.map((i) => ref.part.measures[i]?.implicit ?? false);
  const written = measureLengths(content, nominal, implicit);
  const { ts, pickup, changed } = metreOf(ref, written.lengths, warnings);
  const bar = (ts[0] * 4) / ts[1];
  const clamp = reading ? omrLengths(content, bar, pickup, implicit) : null;
  const { lengths, padded, inner } = clamp ?? written;
  const starts = [0];
  for (const l of lengths) starts.push(starts[starts.length - 1] + l);
  const played = new Map<number, number[]>();
  play.forEach((m, k) => {
    const list = played.get(m);
    if (list) list.push(k);
    else played.set(m, [k]);
  });
  const at = (m: number, pos: number) => (played.get(m) ?? []).map((k) => (starts[k] + pos) * TPQ);

  const offGrid = (x: number) => Math.abs((x - pickup) / bar - Math.round((x - pickup) / bar)) > EPS;
  const misaligned = play.findIndex((_, k) => k > 0 && !inner[k] && offGrid(starts[k]));
  if (misaligned > 0) warnings.push(`bar lines from measure ${ref.part.measures[play[misaligned]]?.number || play[misaligned] + 1} on follow the time signature, not the file`);
  if (padded) warnings.push(`${padded} measures shorter than their time signature were padded with rests`);

  let parts = used;
  let omrHint: ImportHints['omr'];
  if (clamp) {
    const over = new Set(play.filter((_, k) => clamp.over[k]));
    const fit = cutToBar(used, over, bar);
    parts = fit.parts;
    const number = (m: number) => ref.part.measures[m]?.number || String(m + 1);
    if (over.size) warnings.push(`${over.size} measures cut to the time signature (OMR): ${[...over].sort((a, b) => a - b).map(number).join(', ')}`);
    const check = omr?.check ? checkBars(omr.check, warnings) : null;
    const compared = check && disagreeing(writtenBars(reads), check);
    if (check && !compared) warnings.push(`the check reading could not be compared: ${check.length} measures against the reading's ${count}`);
    const disagree = new Set(compared ?? []);
    if (disagree.size) warnings.push(`${disagree.size} measures read differently by the check reading`);
    const barOf = (k: number) => (starts[k] < pickup - EPS ? 0 : (pickup > EPS ? 1 : 0) + Math.floor((starts[k] - pickup) / bar + EPS));
    const pages = pageNumbers(reads, count);
    const suspect: OmrSuspect[] = [];
    for (let m = 0; m < count; m++) {
      const plays = played.get(m) ?? [];
      const reasons: OmrSuspect['reasons'] = [];
      if (over.has(m)) reasons.push('overfull');
      if (plays.some((k) => clamp.under[k])) reasons.push('underfull');
      if (disagree.has(m)) reasons.push('disagree');
      if (changed.includes(m)) reasons.push('metre');
      if (reasons.length) suspect.push({ measure: number(m), page: pages[m], bars: plays.map(barOf), reasons });
    }
    omrHint = { ...(engine ? { software: engine } : {}), suspect, cut: fit.cut };
  }

  // reference part last, its tempo wins
  const tempos: Tempo[] = [...reads.filter((r) => r !== ref), ref].flatMap((r) => r.tempos.flatMap((t) => at(t.m, t.pos).map((x) => ({ tick: Math.round(x), bpm: t.bpm }))));
  const tempoAssumed = !tempos.length;
  if (tempoAssumed) {
    warnings.push('no tempo marking: 120 bpm assumed');
    tempos.push({ tick: 0, bpm: 120 });
  }

  const notes = tiedNotes(parts, partHands(parts, warnings), at, warnings);
  const labelled = notes.some((n) => n.hand);
  warnUnlabelled(notes, warnings);
  countWarnings(used, warnings);

  const source = gridSource({ notes, timeSignature: ts, pickupTicks: Math.round(pickup * TPQ), tempos, endTick: Math.round(starts[play.length] * TPQ) });
  const rhythm = source.rhythm!;
  const hints: ImportHints = {
    hands: labelled ? 'staves' : 'none',
    warnings,
    tempoBpm: rhythm.tempos[0].bpm,
    timeSignature: ts,
    pickupQuarters: rhythm.pickupTicks / TPQ,
    ...credits(root),
  };
  if (tempoAssumed) hints.tempoAssumed = true;
  if (omrHint) hints.omr = omrHint;
  const keys = ref.keys.map((k) => (used.length > 1 && k.shift && k.fifths !== null ? { ...k, fifths: soundingFifths(k.fifths, k.shift) } : k));
  const key = keys[0];
  if (key && key.fifths === null) warnings.push('non-traditional key signature ignored');
  else if (key && key.fifths !== null) {
    hints.keyFifths = key.fifths;
    hints.mode = key.mode;
    if (keys.some((k) => k.fifths !== key.fifths)) warnings.push('key changes are not carried over: the first key is used');
  }
  return { format: 'musicxml', source, hints };
}

function scoreParts(root: XmlElement): PartRead[] {
  if (root.name === 'opus') throw new Error('MusicXML opus files (collections of scores) are not supported');
  if (root.name !== 'score-partwise' && root.name !== 'score-timewise') throw new Error(`not a MusicXML score (root element <${root.name}>)`);
  const reads = partsOf(root).map(readPart);
  if (!reads.length) throw new Error('the score has no parts');
  if (!reads.some((r) => r.notes.length)) throw new Error('the score has no notes');
  return reads;
}

function softwareOf(root: XmlElement): string[] {
  const encoding = child(child(root, 'identification'), 'encoding');
  return encoding ? childrenNamed(encoding, 'software').flatMap((s) => textOf(s) ?? []) : [];
}

function cutToBar(parts: PartRead[], over: Set<number>, bar: number): { parts: PartRead[]; cut: number } {
  let cut = 0;
  const fitted = parts.map((r) => ({
    ...r,
    notes: r.notes.flatMap((n) => {
      if (!over.has(n.m)) return [n];
      if (n.pos > bar - EPS) {
        cut++;
        return [];
      }
      return n.pos + n.dur > bar + EPS ? [{ ...n, dur: bar - n.pos }] : [n];
    }),
  }));
  return { parts: fitted, cut };
}

function checkBars(bytes: Uint8Array, warnings: string[]): WrittenBar[] | null {
  try {
    const zipped = bytes[0] === 0x50 && bytes[1] === 0x4b;
    return writtenBars(scoreParts(parseRoot(decodeXml(zipped ? readMxl(bytes, []) : bytes), 'MusicXML file')));
  } catch (e) {
    warnings.push(`the check reading could not be read: ${(e as Error).message}`);
    return null;
  }
}

function pageNumbers(reads: PartRead[], count: number): number[] {
  const pages: number[] = [];
  for (let m = 0, page = 1; m < count; m++) {
    const prints = reads.flatMap((r) => r.part.measures[m]?.children.filter((c) => c.name === 'print') ?? []);
    const numbered = prints.map((p) => Number(p.attributes['page-number'])).find((x) => Number.isInteger(x) && x > 0);
    if (numbered) page = numbered;
    else if (m > 0 && prints.some((p) => p.attributes['new-page'] === 'yes')) page++;
    pages.push(page);
  }
  return pages;
}

const nameOf = (r: PartRead) => r.part.name || r.part.instrument || r.part.id;

const pianoLike = (p: Part) =>
  PIANO.test(p.name) || PIANO.test(p.instrument) || p.sound.startsWith('keyboard.piano') || (p.program !== undefined && p.program >= 1 && p.program <= 8);

function partsOf(root: XmlElement): Part[] {
  const info = new Map<string, Omit<Part, 'id' | 'measures'>>();
  const list = child(root, 'part-list');
  for (const sp of list ? childrenNamed(list, 'score-part') : []) {
    const inst = child(sp, 'score-instrument');
    info.set(sp.attributes.id ?? '', {
      name: textOf(sp, 'part-name') ?? textOf(sp, 'part-abbreviation') ?? '',
      instrument: textOf(inst, 'instrument-name') ?? '',
      sound: textOf(inst, 'instrument-sound') ?? '',
      program: numberOf(child(sp, 'midi-instrument'), 'midi-program'),
    });
  }
  const part = (id: string, measures: Measure[]): Part => ({ id, name: '', instrument: '', sound: '', ...info.get(id), measures });
  const measure = (m: XmlElement, body: XmlElement): Measure => ({ number: m.attributes.number ?? '', implicit: m.attributes.implicit === 'yes', children: elements(body) });
  if (root.name === 'score-partwise') return childrenNamed(root, 'part').map((p) => part(p.attributes.id ?? '', childrenNamed(p, 'measure').map((m) => measure(m, m))));

  const byId = new Map<string, Measure[]>();
  childrenNamed(root, 'measure').forEach((m, i) => {
    for (const p of childrenNamed(m, 'part')) {
      const id = p.attributes.id ?? '';
      const ms = byId.get(id) ?? [];
      while (ms.length < i) ms.push({ number: '', implicit: false, children: [] });
      ms.push(measure(m, p));
      byId.set(id, ms);
    }
  });
  return [...byId].map(([id, ms]) => part(id, ms));
}

function readPart(part: Part): PartRead {
  const r: PartRead = { part, staves: 1, content: [], nominal: [], marks: [], notes: [], tempos: [], keys: [], times: [], counts: { ...COUNTS } };
  const c = r.counts;
  let divisions = 0;
  let ts: [number, number] | null = null;
  let shift = 0;
  let velocity = DEFAULT_VELOCITY;
  let seq = 0;
  part.measures.forEach((measure, m) => {
    let cursor = 0;
    let max = 0;
    let head: { pos: number; voice: string } | null = null;
    const mk = noMarks();
    const quarters = (el: XmlElement | undefined, name = 'duration'): number | undefined => {
      const d = numberOf(el, name);
      if (d === undefined) return undefined;
      if (!divisions) {
        c.noDivisions++;
        divisions = 1;
      }
      return d / divisions;
    };
    const sound = (s: XmlElement) => {
      const a = s.attributes;
      const dyn = numberAttr(s, 'dynamics');
      if (dyn !== undefined) velocity = velocityOf(dyn);
      if (a.dacapo === 'yes') mk.dacapo = true;
      mk.dalsegno ??= a.dalsegno;
      mk.segno ??= a.segno;
      mk.coda ??= a.coda;
      mk.toCoda ??= a.tocoda;
      if (a.fine !== undefined) mk.fine = true;
    };
    for (const el of measure.children) {
      switch (el.name) {
        case 'attributes': {
          const d = numberOf(el, 'divisions');
          if (d !== undefined && d > 0) divisions = d;
          const staves = numberOf(el, 'staves');
          if (staves) r.staves = Math.max(r.staves, Math.round(staves));
          const tr = child(el, 'transpose');
          if (tr) shift = Math.round((numberOf(tr, 'chromatic') ?? 0) + 12 * (numberOf(tr, 'octave-change') ?? 0));
          const key = child(el, 'key');
          if (key) r.keys.push({ ...keyOf(key), shift });
          const time = child(el, 'time');
          if (time) {
            ts = timeOf(time, c);
            r.times.push({ m, pos: cursor, ts });
          }
          break;
        }
        case 'note': {
          if (child(el, 'grace')) {
            c.grace++;
            break;
          }
          const dur = quarters(el);
          const voice = textOf(el, 'voice') ?? '1';
          const chord = !!child(el, 'chord');
          let pos: number;
          let v = voice;
          if (chord && head) {
            pos = head.pos;
            v = head.voice;
          } else {
            if (chord) c.headless++;
            pos = cursor;
            head = { pos, voice };
            cursor += Math.max(0, dur ?? 0);
            max = Math.max(max, cursor);
          }
          const p = child(el, 'pitch');
          if (!p) {
            if (child(el, 'unpitched')) c.unpitched++;
            break;
          }
          if (child(el, 'cue')) break;
          if (!(dur !== undefined && dur > EPS)) {
            c.noDuration++;
            break;
          }
          const step = STEP[textOf(p, 'step')?.toUpperCase() ?? ''];
          const octave = numberOf(p, 'octave');
          if (step === undefined || octave === undefined || !Number.isInteger(octave)) {
            c.badPitch++;
            break;
          }
          const alter = numberOf(p, 'alter') ?? 0;
          if (alter !== Math.round(alter)) c.microtones++;
          const ties = childrenNamed(el, 'tie').map((t) => t.attributes.type);
          const tied = ties.length ? ties : childrenNamed(el, 'notations').flatMap((n) => childrenNamed(n, 'tied').map((t) => t.attributes.type));
          const dyn = numberAttr(el, 'dynamics');
          r.notes.push({
            m,
            pos,
            dur,
            pitch: 12 * (octave + 1) + step + Math.round(alter),
            shift,
            staff: Math.max(1, Math.round(numberOf(el, 'staff') ?? 1)),
            voice: v,
            tieStart: tied.includes('start') || tied.includes('continue'),
            tieStop: tied.includes('stop') || tied.includes('continue'),
            velocity: dyn !== undefined ? velocityOf(dyn) : velocity,
            seq: seq++,
          });
          break;
        }
        case 'backup':
          cursor -= Math.max(0, quarters(el) ?? 0);
          if (cursor < -EPS) {
            c.clamped++;
            cursor = 0;
          }
          head = null;
          break;
        case 'forward':
          cursor += Math.max(0, quarters(el) ?? 0);
          max = Math.max(max, cursor);
          head = null;
          break;
        case 'direction': {
          // our own writer places tempo changes with an offset and no sound="yes"
          const at = cursor + (quarters(el, 'offset') ?? 0);
          const s = child(el, 'sound');
          const bpm = numberAttr(s, 'tempo') ?? metronomeBpm(el);
          if (bpm !== undefined && bpm > 0) r.tempos.push({ m, pos: at, bpm });
          if (s) sound(s);
          for (const dt of childrenNamed(el, 'direction-type')) {
            if (child(dt, 'segno')) mk.segno ??= '';
            if (child(dt, 'coda')) mk.coda ??= '';
            if (childrenNamed(dt, 'words').some((w) => JUMP_WORDS.test(w.text))) c.jumpWords++;
          }
          break;
        }
        case 'sound': {
          const bpm = numberAttr(el, 'tempo');
          if (bpm !== undefined && bpm > 0) r.tempos.push({ m, pos: cursor, bpm });
          sound(el);
          break;
        }
        case 'barline': {
          const repeat = child(el, 'repeat');
          if (repeat?.attributes.direction === 'forward') mk.forward = true;
          if (repeat?.attributes.direction === 'backward') mk.backward = Math.max(2, Math.min(16, Math.round(numberAttr(repeat, 'times') ?? 2)));
          const ending = child(el, 'ending');
          if (ending?.attributes.type === 'start') mk.ending = (ending.attributes.number ?? '').match(/\d+/g)?.map(Number) ?? [];
          if (ending && ending.attributes.type !== 'start') mk.endingStop = true;
          break;
        }
      }
    }
    r.content.push(max);
    r.nominal.push(ts ? (ts[0] * 4) / ts[1] : 4);
    r.marks.push(mk);
  });
  return r;
}

function keyOf(key: XmlElement): { fifths: number | null; mode: 'major' | 'minor' } {
  const fifths = numberOf(key, 'fifths');
  const mode = textOf(key, 'mode')?.toLowerCase() ?? 'major';
  return { fifths: fifths === undefined ? null : Math.max(-7, Math.min(7, Math.round(fifths))), mode: MINOR_MODES.has(mode) ? 'minor' : 'major' };
}

const soundingFifths = (fifths: number, semitones: number) => ((((fifths + 7 * semitones) % 12) + 18) % 12) - 6;

function timeOf(time: XmlElement, c: Counts): [number, number] | null {
  if (child(time, 'senza-misura')) {
    c.senza++;
    return null;
  }
  const beats = childrenNamed(time, 'beats').map((b) => b.text.trim());
  const types = childrenNamed(time, 'beat-type').map((b) => Number(b.text.trim()));
  if (!beats.length || !types.length) return null;
  if (beats.length > 1 || beats[0].includes('+')) c.composite++;
  const num = beats[0].split('+').reduce((s, x) => s + Number(x), 0);
  const den = types[0];
  return usableMetre(num, den) ? [num, den] : null;
}

function metronomeBpm(direction: XmlElement): number | undefined {
  for (const dt of childrenNamed(direction, 'direction-type')) {
    const m = child(dt, 'metronome');
    const unit = UNIT[textOf(m, 'beat-unit') ?? ''];
    const perMinute = numberOf(m, 'per-minute');
    if (m && unit && perMinute) return perMinute * unit * (2 - 0.5 ** childrenNamed(m, 'beat-unit-dot').length);
  }
  return undefined;
}

// two short neighbours that add up to a bar are one bar split at a repeat sign
function measureLengths(content: number[], nominal: number[], implicit: boolean[]): { lengths: number[]; padded: number; inner: boolean[] } {
  const n = content.length;
  const eq = (a: number, b: number) => Math.abs(a - b) < EPS;
  const short = (i: number) => i > 0 && i < n - 1 && content[i] > EPS && content[i] < nominal[i] - EPS;
  const second = (i: number) => short(i - 1) && eq(content[i - 1] + content[i], nominal[i - 1]);
  let padded = 0;
  const lengths = content.map((c, i) => {
    if (!(c > EPS)) return nominal[i];
    if (!short(i) || implicit[i] || second(i) || (short(i + 1) && eq(c + content[i + 1], nominal[i]))) return c;
    padded++;
    return nominal[i];
  });
  const inner = content.map((_, i) => short(i) && (implicit[i] || second(i)));
  return { lengths, padded, inner };
}

function metreOf(ref: PartRead, lengths: number[], warnings: string[]): { ts: [number, number]; pickup: number; changed: number[] } {
  const sigs = ref.times.flatMap((t) => (t.ts ? [{ m: t.m, ts: t.ts }] : []));
  if (ref.counts.senza) warnings.push('unmetered (senza-misura) music is barred by the first time signature');
  if (!sigs.length) warnings.push('no time signature: 4/4 assumed');
  const same = (a: [number, number], b: [number, number]) => a[0] === b[0] && a[1] === b[1];
  const quarters = (ts: [number, number]) => (ts[0] * 4) / ts[1];
  let i = 0;
  const [first, second] = sigs;
  if (second && first.m === 0 && second.m === 1 && !same(first.ts, second.ts) && lengths[0] < quarters(second.ts) - EPS) i = 1;
  const ts: [number, number] = sigs[i]?.ts ?? [4, 4];
  const changed = sigs.slice(i + 1).flatMap((s) => (same(s.ts, ts) ? [] : [s.m]));
  if (changed.length) warnings.push(`time signature changes are not supported: ${ts[0]}/${ts[1]} is used throughout`);
  return { ts, pickup: lengths.length > 1 && lengths[0] < quarters(ts) - EPS ? lengths[0] : 0, changed };
}

function partHands(used: PartRead[], warnings: string[]): ((staff: number) => Hand | null)[] {
  if (used.length === 1 && used[0].staves >= 2) return [(staff) => (staff === 1 ? 'R' : 'L')];
  const groups = used.map((r) => ({ name: r.part.name, pitches: r.notes.map((n) => n.pitch) }));
  const hands = namedHands(groups, warnings) ?? (used.length === 2 ? pitchHands(groups[0], groups[1]) : null) ?? used.map(() => null);
  return hands.map((h) => () => h);
}

function tiedNotes(used: PartRead[], hands: ((staff: number) => Hand | null)[], at: (m: number, pos: number) => number[], warnings: string[]): GridNote[] {
  const merged = used.length > 1;
  let rounded = 0;
  const tick = (x: number) => {
    const t = Math.round(x);
    if (Math.abs(x - t) > 0.01) rounded++;
    return t;
  };
  const all = used.flatMap((r, pi) =>
    r.notes.flatMap((n) => {
      const ends = at(n.m, n.pos + n.dur);
      return at(n.m, n.pos).map((x, k) => {
        const start = tick(x);
        return { n, pi, pitch: n.pitch + (merged ? n.shift : 0), start, end: Math.max(start + 1, tick(ends[k])) };
      });
    }),
  );
  if (rounded) warnings.push(`${rounded} note positions rounded to 1/${TPQ} of a quarter`);
  all.sort((a, b) => a.start - b.start || a.pi - b.pi || a.n.seq - b.n.seq);
  const open = new Map<string, { note: GridNote; staff: number; voice: string }[]>();
  const out: GridNote[] = [];
  let loose = 0;
  let range = 0;
  for (const x of all) {
    if (x.pitch < 0 || x.pitch > 127) {
      range++;
      continue;
    }
    const key = `${x.pi}:${x.pitch}`;
    const list = open.get(key) ?? [];
    if (x.n.tieStop) {
      const fits = list.filter((o) => Math.abs(o.note.end - x.start) <= 1);
      const o = fits.find((f) => f.staff === x.n.staff && f.voice === x.n.voice) ?? fits.find((f) => f.staff === x.n.staff) ?? fits[0];
      if (o) {
        o.note.end = Math.max(o.note.end, x.end);
        if (x.n.tieStart) o.voice = x.n.voice;
        else list.splice(list.indexOf(o), 1);
        continue;
      }
      loose++;
    }
    const note: GridNote = { pitch: x.pitch, start: x.start, end: x.end, hand: hands[x.pi](x.n.staff), velocity: x.n.velocity };
    out.push(note);
    if (x.n.tieStart) {
      list.push({ note, staff: x.n.staff, voice: x.n.voice });
      open.set(key, list);
    }
  }
  loose += [...open.values()].reduce((s, l) => s + l.length, 0);
  if (loose) warnings.push(`${loose} ties without a matching note ignored`);
  if (range) warnings.push(`${range} notes outside the MIDI range skipped`);
  return out;
}

function countWarnings(used: PartRead[], warnings: string[]): void {
  const c = { ...COUNTS };
  for (const r of used) for (const k of Object.keys(c) as (keyof Counts)[]) c[k] += r.counts[k];
  if (c.grace) warnings.push(`${c.grace} grace notes skipped`);
  if (c.unpitched) warnings.push(`${c.unpitched} unpitched (percussion) notes skipped`);
  if (c.noDuration) warnings.push(`${c.noDuration} notes without a duration skipped`);
  if (c.badPitch) warnings.push(`${c.badPitch} notes without a readable pitch skipped`);
  if (c.headless) warnings.push(`${c.headless} chord notes without a main note read as separate notes`);
  if (c.clamped) warnings.push(`${c.clamped} backups past the start of their measure clamped`);
  if (c.microtones) warnings.push(`${c.microtones} microtonal alterations rounded to semitones`);
  if (c.noDivisions) warnings.push('durations before the first <divisions> read as quarters');
  if (c.composite) warnings.push('composite time signatures are read as their sum; only the first of several is used');
}

function credits(root: XmlElement): Pick<ImportHints, 'title' | 'subtitle' | 'composer' | 'arranger'> {
  const credit = (type: string) => {
    for (const cr of childrenNamed(root, 'credit')) {
      if (!childrenNamed(cr, 'credit-type').some((t) => textOf(t) === type)) continue;
      const words = childrenNamed(cr, 'credit-words')
        .map((w) => textOf(w))
        .filter((w) => w)
        .join(' ');
      if (words) return words;
    }
    return undefined;
  };
  const id = child(root, 'identification');
  const creator = (type: string) => (id ? childrenNamed(id, 'creator') : []).find((c) => c.attributes.type === type && textOf(c));
  const work = child(root, 'work');
  const movement = textOf(root, 'movement-title');
  const title = textOf(work, 'work-title') ?? movement ?? credit('title');
  const out: Pick<ImportHints, 'title' | 'subtitle' | 'composer' | 'arranger'> = {};
  const subtitle = credit('subtitle') ?? textOf(work, 'work-number') ?? textOf(root, 'movement-number') ?? (movement !== title ? movement : undefined);
  const composer = textOf(creator('composer')) ?? credit('composer');
  const arranger = textOf(creator('arranger')) ?? credit('arranger');
  if (title) out.title = title;
  if (subtitle) out.subtitle = subtitle;
  if (composer) out.composer = composer;
  if (arranger) out.arranger = arranger;
  return out;
}
