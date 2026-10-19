// counts the same notes as src/core/import/musicxml.ts: pitched, no grace notes, no cue notes
import type { XmlElement } from '@rgrove/parse-xml';
import type { Articulation, DynamicLevel } from '../../src/core/contracts.ts';
import { noMarks, type Marks } from '../../src/core/import/repeats.ts';
import { child, childrenNamed, elements, numberAttr, numberOf, parseRoot, textOf } from '../../src/core/import/xml.ts';

export const TRUTH_SCHEMA = 1;

export interface TruthNote {
  i: number;
  m: number;
  pos: number;
  dur: number;
  pitch: number;
  // 2 is any lower staff
  staff: 1 | 2;
  voice: string;
  chord: boolean;
  tie: '' | 'start' | 'stop' | 'continue';
  head?: number;
}

export interface TruthMeasure {
  number: string;
  implicit: boolean;
  length: number;
  nominal: number;
  time?: [number, number];
  marks: Marks;
}

export interface TruthPos {
  m: number;
  pos: number;
}

export interface TruthSlur {
  from: number;
  to: number;
  staff: 1 | 2;
}

export interface TruthArticulation {
  note: number;
  kind: Articulation;
  raw: string;
}

export interface TruthDynamic extends TruthPos {
  // clamped to pp..ff, null for sf and fp
  level: DynamicLevel | null;
  raw: string;
  staff: 1 | 2;
}

export interface TruthWedge {
  kind: 'crescendo' | 'diminuendo';
  from: TruthPos;
  to: TruthPos;
  staff: 1 | 2;
}

export interface TruthText extends TruthPos {
  kind: 'crescendo' | 'diminuendo';
  raw: string;
  staff: 1 | 2;
}

export interface Truth {
  schema: number;
  piece: string;
  software: string;
  part: string;
  staves: number;
  time: [number, number] | null;
  pages: number;
  systems: number;
  measures: TruthMeasure[];
  notes: TruthNote[];
  slurs: TruthSlur[];
  articulations: TruthArticulation[];
  arpeggios: number[][];
  dynamics: TruthDynamic[];
  wedges: TruthWedge[];
  texts: TruthText[];
  rehearsal: { m: number; label: string }[];
  doubleBars: number[];
  counts: {
    grace: number;
    slurGrace: number;
    slurDropped: number;
    slurStray: number;
    wedgeStray: number;
    crossStaff: number;
    otherArticulations: number;
  };
  warnings: string[];
}

const EPS = 1e-6;
const STEP: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const PIANO = /piano|pno|klavier|clavier|flügel|keyboard|钢琴/i;
const LEVELS: DynamicLevel[] = ['pp', 'p', 'mp', 'mf', 'f', 'ff'];
const LEVEL_WORDS: Record<string, DynamicLevel> = { pppp: 'pp', ppp: 'pp', pp: 'pp', p: 'p', mp: 'mp', mf: 'mf', f: 'f', ff: 'ff', fff: 'ff', ffff: 'ff' };
const ARTICULATION: Record<string, Articulation> = {
  staccato: 'staccato',
  staccatissimo: 'staccato',
  spiccato: 'staccato',
  accent: 'accent',
  'strong-accent': 'accent',
  tenuto: 'tenuto',
  'detached-legato': 'tenuto',
};

export const levelIndex = (l: DynamicLevel): number => LEVELS.indexOf(l);

export function levelOf(text: string): DynamicLevel | null {
  for (const w of text.toLowerCase().split(/[^a-z]+/)) if (LEVEL_WORDS[w]) return LEVEL_WORDS[w];
  return null;
}

export function hairpinWord(text: string): 'crescendo' | 'diminuendo' | null {
  const t = text.toLowerCase();
  if (/\b(cresc|crescendo)\b/.test(t)) return 'crescendo';
  if (/\b(dim|dimin|diminuendo|decresc|decrescendo)\b/.test(t)) return 'diminuendo';
  return null;
}

interface PartInfo {
  id: string;
  name: string;
  instrument: string;
  sound: string;
  program?: number;
  measures: XmlElement[];
}

function partsOf(root: XmlElement): PartInfo[] {
  const info = new Map<string, Omit<PartInfo, 'id' | 'measures'>>();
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
  return childrenNamed(root, 'part').map((p) => ({ id: p.attributes.id ?? '', name: '', instrument: '', sound: '', ...info.get(p.attributes.id ?? ''), measures: childrenNamed(p, 'measure') }));
}

const pianoLike = (p: PartInfo) => PIANO.test(p.name) || PIANO.test(p.instrument) || p.sound.startsWith('keyboard.piano') || (p.program !== undefined && p.program >= 1 && p.program <= 8);

const stavesOf = (p: PartInfo) => Math.max(1, ...p.measures.flatMap((m) => childrenNamed(m, 'attributes').map((a) => Math.round(numberOf(a, 'staves') ?? 1))));

function pickPart(root: XmlElement, warnings: string[]): PartInfo {
  const parts = partsOf(root).filter((p) => p.measures.some((m) => childrenNamed(m, 'note').some((n) => child(n, 'pitch'))));
  if (!parts.length) throw new Error('the score has no notes');
  const grand = parts.filter((p) => stavesOf(p) >= 2);
  const pick = grand.find(pianoLike) ?? grand[0];
  if (pick) {
    if (parts.length > 1) warnings.push(`${parts.length - 1} other parts ignored`);
    return pick;
  }
  warnings.push(`no grand-staff part: ${parts[0].id} read alone (keyfall merges ${parts.length} parts)`);
  return parts[0];
}

export function extractTruth(text: string, piece = ''): Truth {
  const root = parseRoot(text, 'MusicXML file');
  if (root.name !== 'score-partwise') throw new Error(`marks truth reads score-partwise only (root <${root.name}>)`);
  const warnings: string[] = [];
  const part = pickPart(root, warnings);
  const t: Truth = {
    schema: TRUTH_SCHEMA,
    piece,
    software: textOf(child(child(root, 'identification'), 'encoding'), 'software') ?? '',
    part: part.id,
    staves: stavesOf(part),
    time: null,
    pages: 0,
    systems: 0,
    measures: [],
    notes: [],
    slurs: [],
    articulations: [],
    arpeggios: [],
    dynamics: [],
    wedges: [],
    texts: [],
    rehearsal: [],
    doubleBars: [],
    counts: { grace: 0, slurGrace: 0, slurDropped: 0, slurStray: 0, wedgeStray: 0, crossStaff: 0, otherArticulations: 0 },
    warnings,
  };
  const c = t.counts;
  const staffOf = (el: XmlElement | undefined): 1 | 2 => ((numberOf(el, 'staff') ?? 1) <= 1 ? 1 : 2);
  let divisions = 0;
  let ts: [number, number] | null = null;
  let prints = 0;
  let newPages = 0;
  let newSystems = 0;
  // slur number -> start note, -1 while it waits on a grace note
  const openSlurs = new Map<string, number[]>();
  let graceSlurs: { type: string; number: string }[] = [];
  const openWedges = new Map<string, { kind: 'crescendo' | 'diminuendo'; from: TruthPos; staff: 1 | 2 }[]>();
  const openTies = new Map<number, number[]>();
  let chord: number[] = [];
  let chordRolled = false;
  const closeChord = () => {
    if (chordRolled && chord.length) t.arpeggios.push(chord);
    chord = [];
    chordRolled = false;
  };

  const applySlur = (type: string, number: string, i: number) => {
    const stack = openSlurs.get(number) ?? [];
    if (type === 'start') {
      stack.push(i);
      openSlurs.set(number, stack);
    } else if (type === 'stop') {
      const from = stack.pop();
      if (from === undefined) c.slurStray++;
      else if (from === i) c.slurDropped++;
      else {
        const a = t.notes[from];
        const b = t.notes[i];
        if (a.staff !== b.staff) c.crossStaff++;
        t.slurs.push({ from, to: i, staff: a.staff });
      }
    }
  };

  part.measures.forEach((measure, m) => {
    let cursor = 0;
    let max = 0;
    let head: { pos: number; voice: string } | null = null;
    const mk = noMarks();
    let time: [number, number] | undefined;
    const quarters = (el: XmlElement | undefined, name = 'duration'): number | undefined => {
      const d = numberOf(el, name);
      if (d === undefined) return undefined;
      if (!divisions) divisions = 1;
      return d / divisions;
    };
    const sound = (s: XmlElement) => {
      const a = s.attributes;
      if (a.dacapo === 'yes') mk.dacapo = true;
      mk.dalsegno ??= a.dalsegno;
      mk.segno ??= a.segno;
      mk.coda ??= a.coda;
      mk.toCoda ??= a.tocoda;
      if (a.fine !== undefined) mk.fine = true;
    };
    for (const el of elements(measure)) {
      switch (el.name) {
        case 'print':
          prints++;
          if (el.attributes['new-page'] === 'yes') newPages++;
          if (el.attributes['new-system'] === 'yes') newSystems++;
          break;
        case 'attributes': {
          const d = numberOf(el, 'divisions');
          if (d !== undefined && d > 0) divisions = d;
          const tm = child(el, 'time');
          if (tm) {
            const beats = childrenNamed(tm, 'beats').map((b) => b.text.trim());
            const types = childrenNamed(tm, 'beat-type').map((b) => Number(b.text.trim()));
            if (beats.length && types.length && Number.isFinite(types[0]) && types[0] > 0) {
              ts = [beats[0].split('+').reduce((s, x) => s + Number(x), 0), types[0]];
              time = ts;
              t.time ??= ts;
            }
          }
          break;
        }
        case 'note': {
          const notations = childrenNamed(el, 'notations');
          const slurs = notations.flatMap((n) => childrenNamed(n, 'slur')).map((s) => ({ type: s.attributes.type ?? '', number: s.attributes.number ?? '1' }));
          if (child(el, 'grace')) {
            c.grace++;
            if (slurs.length) {
              c.slurGrace += slurs.length;
              graceSlurs.push(...slurs);
            }
            break;
          }
          const dur = quarters(el);
          const voice = textOf(el, 'voice') ?? '1';
          const isChord = !!child(el, 'chord') && head !== null;
          let pos: number;
          let v = voice;
          if (isChord && head) {
            pos = head.pos;
            v = head.voice;
          } else {
            closeChord();
            pos = cursor;
            head = { pos, voice };
            cursor += Math.max(0, dur ?? 0);
            max = Math.max(max, cursor);
          }
          const p = child(el, 'pitch');
          if (!p || child(el, 'cue') || !(dur !== undefined && dur > EPS)) break;
          const step = STEP[textOf(p, 'step')?.toUpperCase() ?? ''];
          const octave = numberOf(p, 'octave');
          if (step === undefined || octave === undefined || !Number.isInteger(octave)) break;
          const alter = numberOf(p, 'alter') ?? 0;
          const pitch = 12 * (octave + 1) + step + Math.round(alter);
          const ties = childrenNamed(el, 'tie').map((x) => x.attributes.type);
          const tied = ties.length ? ties : notations.flatMap((n) => childrenNamed(n, 'tied').map((x) => x.attributes.type));
          const tieStart = tied.includes('start') || tied.includes('continue');
          const tieStop = tied.includes('stop') || tied.includes('continue');
          const i = t.notes.length;
          const note: TruthNote = { i, m, pos, dur, pitch, staff: staffOf(el), voice: v, chord: isChord, tie: tieStart && tieStop ? 'continue' : tieStart ? 'start' : tieStop ? 'stop' : '' };
          if (tieStop) {
            const open = openTies.get(pitch) ?? [];
            const at = open.findIndex((h) => t.notes[h].staff === note.staff);
            const h = at >= 0 ? open.splice(at, 1)[0] : open.pop();
            if (h !== undefined) note.head = t.notes[h].head ?? h;
          }
          if (tieStart) openTies.set(pitch, [...(openTies.get(pitch) ?? []), note.head ?? i]);
          t.notes.push(note);
          chord.push(i);
          for (const n of notations) {
            if (child(n, 'arpeggiate')) chordRolled = true;
            for (const a of childrenNamed(n, 'articulations')) {
              for (const e of elements(a)) {
                const kind = ARTICULATION[e.name];
                if (!kind) {
                  c.otherArticulations++;
                  continue;
                }
                if (!t.articulations.some((x) => x.note === i && x.kind === kind)) t.articulations.push({ note: i, kind, raw: e.name });
              }
            }
          }
          for (const s of [...graceSlurs, ...slurs]) applySlur(s.type, s.number, i);
          graceSlurs = [];
          break;
        }
        case 'backup':
          cursor = Math.max(0, cursor - Math.max(0, quarters(el) ?? 0));
          head = null;
          closeChord();
          break;
        case 'forward':
          cursor += Math.max(0, quarters(el) ?? 0);
          max = Math.max(max, cursor);
          head = null;
          closeChord();
          break;
        case 'direction': {
          const at: TruthPos = { m, pos: cursor + (quarters(el, 'offset') ?? 0) };
          const staff = staffOf(el);
          const s = child(el, 'sound');
          if (s) sound(s);
          for (const dt of childrenNamed(el, 'direction-type')) {
            if (child(dt, 'segno')) mk.segno ??= '';
            if (child(dt, 'coda')) mk.coda ??= '';
            for (const d of childrenNamed(dt, 'dynamics')) {
              for (const e of elements(d)) {
                const raw = e.name === 'other-dynamics' ? (textOf(e) ?? '') : e.name;
                const hp = e.name === 'other-dynamics' ? hairpinWord(raw) : null;
                if (hp) t.texts.push({ ...at, kind: hp, raw, staff });
                else t.dynamics.push({ ...at, level: levelOf(raw), raw, staff });
              }
            }
            for (const w of childrenNamed(dt, 'wedge')) {
              const number = w.attributes.number ?? '1';
              const type = w.attributes.type;
              const open = openWedges.get(number) ?? [];
              if (type === 'crescendo' || type === 'diminuendo') {
                open.push({ kind: type, from: at, staff });
                openWedges.set(number, open);
              } else if (type === 'stop') {
                const o = open.pop();
                if (o) t.wedges.push({ kind: o.kind, from: o.from, to: at, staff: o.staff });
                else c.wedgeStray++;
              }
            }
            for (const w of childrenNamed(dt, 'words')) {
              const raw = textOf(w) ?? '';
              const hp = hairpinWord(raw);
              if (hp) t.texts.push({ ...at, kind: hp, raw, staff });
              else if (LEVEL_WORDS[raw.toLowerCase().trim()]) t.dynamics.push({ ...at, level: levelOf(raw), raw, staff });
            }
            for (const r of childrenNamed(dt, 'rehearsal')) t.rehearsal.push({ m, label: textOf(r) ?? '' });
          }
          break;
        }
        case 'sound':
          sound(el);
          break;
        case 'barline': {
          const repeat = child(el, 'repeat');
          if (repeat?.attributes.direction === 'forward') mk.forward = true;
          if (repeat?.attributes.direction === 'backward') mk.backward = Math.max(2, Math.min(16, Math.round(numberAttr(repeat, 'times') ?? 2)));
          const ending = child(el, 'ending');
          if (ending?.attributes.type === 'start') mk.ending = (ending.attributes.number ?? '').match(/\d+/g)?.map(Number) ?? [];
          if (ending && ending.attributes.type !== 'start') mk.endingStop = true;
          if (textOf(el, 'bar-style') === 'light-light') {
            const at = el.attributes.location === 'left' ? m : m + 1;
            if (at < part.measures.length && !t.doubleBars.includes(at)) t.doubleBars.push(at);
          }
          break;
        }
      }
    }
    closeChord();
    const measureOut: TruthMeasure = { number: measure.attributes.number ?? '', implicit: measure.attributes.implicit === 'yes', length: max, nominal: ts ? (ts[0] * 4) / ts[1] : 4, marks: mk };
    if (time) measureOut.time = time;
    t.measures.push(measureOut);
  });
  c.slurStray += [...openSlurs.values()].reduce((s, l) => s + l.length, 0) + graceSlurs.length;
  c.wedgeStray += [...openWedges.values()].reduce((s, l) => s + l.length, 0);
  t.pages = prints ? newPages + 1 : 0;
  t.systems = prints ? newPages + newSystems + 1 : 0;
  if (c.slurStray) warnings.push(`${c.slurStray} slur ends without a partner`);
  if (c.wedgeStray) warnings.push(`${c.wedgeStray} hairpin ends without a partner`);
  return t;
}
