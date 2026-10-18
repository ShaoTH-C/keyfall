import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { TPQ, type QNote, type ScoreModel, type Spelling } from '../../../../src/core/contracts.ts';

const PC: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const ALTER: Record<string, -2 | -1 | 0 | 1 | 2> = { bb: -2, b: -1, '': 0, '#': 1, '##': 2 };

export function spell(name: string): { pitch: number; spelling: Spelling } {
  const m = /^([A-G])(bb|b|##|#)?(-?\d+)$/.exec(name);
  if (!m) throw new Error(`bad note name ${name}`);
  const step = m[1] as Spelling['step'];
  const alter = ALTER[m[2] ?? ''];
  const octave = Number(m[3]);
  return { pitch: PC[step] + alter + 12 * (octave + 1), spelling: { step, alter, octave } };
}

export function n(name: string, start: number, dur: number, o: { staff?: 1 | 2; voice?: 1 | 2 } = {}): QNote {
  const { pitch, spelling } = spell(name);
  return {
    id: 0,
    pitch,
    start: Math.round(start * TPQ),
    end: Math.round((start + dur) * TPQ),
    staff: o.staff ?? (pitch >= 60 ? 1 : 2),
    voice: o.voice ?? 1,
    velocity: 80,
    spelling,
  };
}

export function ch(names: string, start: number, dur: number, o: { staff?: 1 | 2; voice?: 1 | 2 } = {}): QNote[] {
  return names.split(' ').map((name) => n(name, start, dur, o));
}

export function model(m: Partial<ScoreModel> & { notes: QNote[] }): ScoreModel {
  const ts = m.timeSignature ?? [4, 4];
  const bar = (ts[0] * 4 * TPQ) / ts[1];
  const pickup = m.pickupTicks ?? 0;
  const end = Math.max(0, ...m.notes.map((x) => x.end));
  return {
    title: m.title ?? 'test',
    subtitle: m.subtitle,
    composer: m.composer,
    arranger: m.arranger,
    timeSignature: ts,
    pickupTicks: pickup,
    measures: m.measures ?? Math.max(1, Math.ceil(end / bar)) + (pickup ? 1 : 0),
    tempos: m.tempos ?? [{ tick: -pickup, bpm: 96 }],
    keys: m.keys ?? [{ tick: -pickup, fifths: 0, mode: 'major' }],
    notes: m.notes.map((x, i) => ({ ...x, id: i })),
    clefs: m.clefs ?? [
      { staff: 1, tick: -pickup, sign: 'G' },
      { staff: 2, tick: -pickup, sign: 'F' },
    ],
    ottavas: m.ottavas ?? [],
    ...(m.harmony ? { harmony: m.harmony } : {}),
    ...(m.dynamics ? { dynamics: m.dynamics } : {}),
    ...(m.wedges ? { wedges: m.wedges } : {}),
    ...(m.slurs ? { slurs: m.slurs } : {}),
    ...(m.articulations ? { articulations: m.articulations } : {}),
    ...(m.arpeggios ? { arpeggios: m.arpeggios } : {}),
    ...(m.sections ? { sections: m.sections } : {}),
    ...(m.pedals ? { pedals: m.pedals } : {}),
  };
}

const q = (x: number) => x * TPQ;

export const EDGE: Record<string, () => ScoreModel> = {
  'ties-over-barlines': () =>
    model({
      notes: [
        n('C5', 0, 1), n('D5', 1, 1), n('E5', 2, 1), n('G5', 3, 2), n('F5', 5, 1), n('E5', 6, 2.5), n('D5', 8.5, 0.5),
        n('C5', 9, 3), n('B4', 12, 4),
        ...ch('C3 G3', 0, 4), ...ch('B2 G3', 4, 4), ...ch('A2 E3', 8, 6), n('G2', 14, 2),
      ],
    }),
  syncopation: () =>
    model({
      notes: [
        n('E5', 0, 0.5), n('F5', 0.5, 1), n('G5', 1.5, 0.5), n('A5', 2, 1), n('G5', 3, 1),
        n('E5', 4, 1), n('F5', 5, 2), n('E5', 7, 1),
        n('C5', 8.5, 1), n('D5', 9.5, 1), n('E5', 10.5, 1.5),
        n('C5', 12.25, 0.5), n('D5', 12.75, 0.25), n('E5', 13, 1), n('F5', 14, 2),
        ...ch('C3 E3 G3', 0, 2), ...ch('C3 E3 G3', 2, 2), ...ch('F2 A2 C3', 4, 4), n('G2', 8, 4), n('C3', 12, 4),
      ],
    }),
  dotted: () =>
    model({
      notes: [
        n('G4', 0, 1.5), n('A4', 1.5, 0.5), n('B4', 2, 0.75), n('C5', 2.75, 0.25), n('D5', 3, 0.25), n('E5', 3.25, 0.75),
        n('F5', 4, 0.75), n('E5', 4.75, 0.25), n('D5', 5, 0.75), n('C5', 5.75, 0.25), n('B4', 6, 3 / 4), n('A4', 6.75, 1 / 8),
        n('B4', 6.875, 1 / 8), n('C5', 7, 1),
        n('G2', 0, 3), n('D3', 3, 1), n('G2', 4, 2), n('B2', 6, 1), n('D3', 7, 1),
      ],
    }),
  triplets: () =>
    model({
      notes: [
        n('C5', 0, 1 / 3), n('D5', 1 / 3, 1 / 3), n('E5', 2 / 3, 1 / 3), n('F5', 1, 1), n('G5', 2, 2 / 3), n('A5', 8 / 3, 1 / 3),
        n('G5', 3, 1 / 6), n('F5', 3 + 1 / 6, 1 / 6), n('E5', 3 + 2 / 6, 1 / 6), n('D5', 3.5, 1 / 6), n('C5', 3 + 4 / 6, 1 / 6), n('B4', 3 + 5 / 6, 1 / 6),
        n('C5', 4 + 1 / 3, 1 / 3), n('E5', 4 + 2 / 3, 1 / 3), n('G5', 5, 4 / 3), n('E5', 6 + 1 / 3, 1 / 3), n('C5', 6 + 2 / 3, 4 / 3),
        n('C3', 0, 0.5), n('G3', 0.5, 0.5), n('E3', 1, 0.5), n('G3', 1.5, 0.5), n('C3', 2, 2), n('C3', 4, 2 / 3), n('E3', 4 + 2 / 3, 2 / 3), n('G3', 4 + 4 / 3, 2 / 3), n('C4', 6, 2, { staff: 2 }),
      ],
    }),
  'two-voices': () =>
    model({
      notes: [
        n('E5', 0, 2, { voice: 1 }), n('D5', 2, 2, { voice: 1 }),
        n('C5', 0, 0.5, { voice: 2 }), n('G4', 0.5, 0.5, { voice: 2 }), n('A4', 1, 0.5, { voice: 2 }), n('G4', 1.5, 0.5, { voice: 2 }),
        n('B4', 2, 1, { voice: 2 }), n('G4', 3, 1, { voice: 2 }),
        n('C5', 4, 4, { voice: 1 }), n('E4', 5, 1, { voice: 2 }), n('F4', 6, 0.5, { voice: 2 }), n('G4', 6.5, 0.5, { voice: 2 }),
        n('C3', 0, 4, { voice: 2 }), n('C4', 0, 1, { staff: 2 }), n('E4', 1, 1, { staff: 2 }), n('G4', 2, 2, { staff: 2 }),
        n('C3', 4, 1), n('G3', 5, 1), n('E3', 6, 2),
      ],
    }),
  rests: () =>
    model({
      notes: [
        n('C5', 1, 2), n('D5', 4, 0.5), n('E5', 5.5, 0.5), n('F5', 7, 1), n('G5', 12.75, 0.25), n('C6', 13, 1),
        n('C3', 0, 1), n('G2', 3, 1), ...ch('C3 G3', 13, 1),
      ],
      measures: 4,
    }),
  pickup: () =>
    model({
      pickupTicks: q(1),
      notes: [n('G4', -1, 0.5), n('A4', -0.5, 0.5), n('B4', 0, 2), n('C5', 2, 2), n('D5', 4, 4), ...ch('G2 D3', 0, 4), ...ch('G2 B2 D3', 4, 4)],
    }),
  'waltz-3-4': () =>
    model({
      timeSignature: [3, 4],
      notes: [
        n('E5', 0, 2), n('F5', 2, 0.5), n('G5', 2.5, 0.5), n('A5', 3, 0.5), n('G5', 3.5, 0.5), n('F5', 4, 0.5), n('E5', 4.5, 0.5), n('D5', 5, 1),
        n('C5', 7, 2), n('E5', 9, 3),
        n('C3', 0, 1), ...ch('E3 G3', 1, 1), ...ch('E3 G3', 2, 1), n('G2', 3, 1), ...ch('D3 F3', 4, 1), ...ch('D3 F3', 5, 1), n('C3', 6, 1), n('C3', 9, 3),
      ],
    }),
  'compound-6-8': () =>
    model({
      timeSignature: [6, 8],
      notes: [
        n('A4', 0, 0.5), n('B4', 0.5, 0.5), n('C#5', 1, 0.5), n('D5', 1.5, 1), n('E5', 2.5, 0.5),
        n('F#5', 3, 1.5), n('E5', 4.5, 0.25), n('D5', 4.75, 0.25), n('C#5', 5, 0.25), n('B4', 5.25, 0.25), n('A4', 5.5, 0.5),
        n('D5', 6.5, 1), n('F#5', 7.5, 1.5), n('E5', 9, 3),
        n('D3', 0, 1.5), n('A3', 1.5, 1.5), n('D3', 3, 0.5), n('F#3', 3.5, 0.5), n('A3', 4, 0.5), n('D4', 4.5, 1.5, { staff: 2 }), n('G2', 6, 3), n('A2', 9, 3),
      ],
      keys: [{ tick: 0, fifths: 2, mode: 'major' }],
    }),
  'accidentals-ties': () =>
    model({
      notes: [
        n('F#4', 0, 1), n('G4', 1, 1), n('F4', 2, 1), n('F#4', 3, 2), n('F4', 5, 1), n('F#5', 6, 1), n('F4', 7, 1),
        n('Bb4', 8, 1), n('B4', 9, 1), n('Bb4', 10, 2), n('C#5', 12, 1), n('C5', 13, 1), ...ch('E4 G#4 B4', 14, 2),
        ...ch('D3 A3', 0, 4), ...ch('D3 G3 Bb3', 4, 4), ...ch('C3 G3', 8, 4), ...ch('E2 E3', 12, 4),
      ],
    }),
  'clef-change': () =>
    model({
      notes: [
        n('C5', 0, 4), n('E5', 4, 4), n('G5', 8, 4), n('C6', 12, 4),
        n('C3', 0, 2), n('G3', 2, 2), n('C3', 12, 4),
        ...['E4', 'G4', 'C5', 'E5'].map((x, i) => n(x, 4 + i, 1, { staff: 2 })), n('G4', 8, 2, { staff: 2 }), n('C5', 10, 2, { staff: 2 }),
      ],
      clefs: [
        { staff: 1, tick: 0, sign: 'G' },
        { staff: 2, tick: 0, sign: 'F' },
        { staff: 2, tick: q(4), sign: 'G' },
        { staff: 2, tick: q(12), sign: 'F' },
      ],
    }),
  'f-sharp-major': () =>
    model({
      title: '鲸落 F# major',
      subtitle: 'keyfall engraving test',
      composer: 'Composer',
      arranger: 'Arranger',
      tempos: [{ tick: 0, bpm: 80 }],
      keys: [{ tick: 0, fifths: 6, mode: 'major' }],
      notes: [
        n('F#4', 0, 1), n('G#4', 1, 1), n('A#4', 2, 1), n('B4', 3, 1), n('C#5', 4, 0.5), n('D#5', 4.5, 0.5), n('E#5', 5, 1), n('F#5', 6, 2),
        n('E5', 8, 1), n('E#5', 9, 1), n('D#5', 10, 0.5), n('D5', 10.5, 0.5), n('C#5', 11, 1), ...ch('A#4 C#5 F#5', 12, 4),
        ...ch('F#2 C#3', 0, 4), ...ch('D#3 A#3', 4, 4), ...ch('B2 F#3', 8, 4), ...ch('F#2 C#3 F#3', 12, 4),
      ],
    }),
  ottava: () =>
    model({
      notes: [
        n('C6', 0, 1), n('E6', 1, 1), n('G6', 2, 1), n('C7', 3, 1), n('B6', 4, 1), n('G6', 5, 1), n('E6', 6, 2), n('C6', 8, 4),
        n('C1', 0, 4), n('G1', 4, 4), n('C2', 8, 4),
      ],
      ottavas: [
        { staff: 1, start: 0, end: q(8), shift: 8 },
        { staff: 2, start: 0, end: q(8), shift: -8 },
      ],
    }),
  'key-and-tempo-change': () =>
    model({
      tempos: [
        { tick: 0, bpm: 120 },
        { tick: q(4), bpm: 121 },
        { tick: q(9), bpm: 90 },
      ],
      keys: [
        { tick: 0, fifths: 3, mode: 'major' },
        { tick: q(8), fifths: -2, mode: 'major' },
      ],
      notes: [
        n('A4', 0, 2), n('C#5', 2, 2), n('E5', 4, 4), n('Bb4', 8, 1), n('D5', 9, 1), n('F5', 10, 2), n('Bb4', 12, 4),
        ...ch('A2 E3', 0, 8), ...ch('Bb2 F3', 8, 8),
      ],
    }),
  'verovio-timing': () =>
    model({
      notes: [
        n('C5', 1 / 6, 1 / 6), n('D5', 1 / 3, 1 / 6), n('E5', 0.5, 0.25), n('F5', 0.75, 0.25),
        n('G5', 1, 0.25), n('A5', 1.25, 0.25), n('B5', 1.5, 1 / 6), n('C6', 1 + 2 / 3, 1 / 6), n('G5', 2, 2),
        n('C3', 0, 4),
        n('G2', 4, 0.5, { staff: 2, voice: 2 }), n('E4', 5, 1 / 3, { voice: 2 }), n('F4', 5 + 1 / 3, 1 / 3, { voice: 2 }),
        n('E5', 8, 4), n('C3', 8, 4),
      ],
    }),
  'sixteenths-4-4': () =>
    model({
      notes: [
        ...[0, 0.25, 0.5, 0.75].map((t, i) => n(['C5', 'D5', 'E5', 'F5'][i], t, 0.25)),
        n('G5', 1, 0.5), n('A5', 1.5, 0.25), n('G5', 1.75, 0.25),
        n('F5', 2, 0.25), n('E5', 2.25, 0.5), n('D5', 2.75, 0.25), n('C5', 3, 0.5), n('D5', 3.5, 0.5),
        ...[4, 4.5, 5, 5.5].map((t, i) => n(['E5', 'G5', 'E5', 'C5'][i], t, 0.5)),
        n('D5', 6, 0.125), n('E5', 6.125, 0.125), n('F5', 6.25, 0.25), n('G5', 6.5, 0.5), n('C5', 7, 1),
        ...[0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5].map((t, i) => n(['C3', 'G3', 'E3', 'G3', 'C3', 'G3', 'E3', 'G3'][i], t, 0.5)),
        ...ch('F2 C3', 4, 2), ...ch('G2 D3', 6, 2),
      ],
    }),
  marks: () =>
    model({
      notes: [
        n('C5', 0, 1), n('D5', 1, 1), n('E5', 2, 1), n('F5', 3, 1), n('G5', 4, 2), n('A5', 8, 4),
        ...ch('C3 E3 G3', 0, 2), n('G2', 2, 2), n('C3', 4, 4), n('F2', 8, 4),
      ],
      dynamics: [
        { tick: 0, level: 'mp' },
        { tick: q(4), level: 'f' },
      ],
      wedges: [
        { start: 0, end: q(6), kind: 'crescendo' },
        { start: q(8.5), end: q(12), kind: 'diminuendo' },
      ],
      slurs: [
        { from: 0, to: 4 },
        { from: 9, to: 10 },
      ],
      articulations: [
        { id: 1, kind: 'staccato' },
        { id: 2, kind: 'accent' },
        { id: 3, kind: 'tenuto' },
        { id: 11, kind: 'staccato' },
      ],
      arpeggios: [{ ids: [6, 7, 8] }],
      sections: [{ tick: q(4), label: 'A' }],
      pedals: [{ start: 0, end: q(8) }],
    }),
  'marks-voices': () =>
    model({
      pickupTicks: q(1),
      notes: [
        n('G4', -1, 1), n('E5', 2, 4), n('C5', 0, 2), n('D5', 6, 2), n('F5', 8, 4),
        n('A4', 0, 2, { staff: 1, voice: 2 }), n('G4', 2, 2, { staff: 1, voice: 2 }),
        n('C3', -1, 1), n('C3', 0, 4), n('G2', 4, 4), n('C3', 8, 4),
      ],
      dynamics: [
        { tick: -q(1), level: 'p' },
        { tick: 0, level: 'mf' },
        { tick: 0, level: 'mf' },
        { tick: q(8), level: 'f' },
        { tick: q(8), level: 'ff' },
        { tick: q(9), level: 'fff' as 'ff' },
        { tick: q(12), level: 'pp' },
      ],
      wedges: [
        { start: q(4), end: q(8), kind: 'crescendo' },
        { start: q(8), end: q(12), kind: 'diminuendo' },
        { start: q(6), end: q(6), kind: 'crescendo' },
        { start: q(12), end: q(16), kind: 'diminuendo' },
      ],
      slurs: [
        { from: 2, to: 1 },
        { from: 1, to: 3 },
        { from: 5, to: 6 },
        { from: 2, to: 1 },
        { from: 0, to: 99 },
        { from: 3, to: 2 },
        { from: 2, to: 8 },
        { from: 5, to: 5 },
      ],
      articulations: [
        { id: 1, kind: 'accent' },
        { id: 8, kind: 'staccato' },
        { id: 3, kind: 'tenuto' },
        { id: 3, kind: 'staccato' },
        { id: 3, kind: 'accent' },
        { id: 3, kind: 'staccato' },
        { id: 5, kind: 'staccato' },
        { id: 6, kind: 'staccato' },
        { id: 99, kind: 'staccato' },
      ],
      sections: [
        { tick: -q(1), label: 'A' },
        { tick: q(8), label: 'B' },
        { tick: q(8), label: 'C' },
        { tick: q(12), label: 'D' },
      ],
      pedals: [
        { start: 0, end: q(4) },
        { start: q(4), end: q(8) },
        { start: q(6), end: q(10) },
        { start: q(7), end: q(9) },
      ],
    }),
};

// separate from EDGE, the importers refuse a score without notes
export const EDGE_SPARSE: Record<string, () => ScoreModel> = {
  'marks-empty': () =>
    model({
      notes: [],
      dynamics: [{ tick: 0, level: 'p' }],
      wedges: [{ start: 0, end: q(4), kind: 'crescendo' }],
      slurs: [{ from: 0, to: 1 }],
      articulations: [{ id: 0, kind: 'accent' }],
      arpeggios: [{ ids: [0] }],
      sections: [{ tick: 0, label: 'A' }],
      pedals: [{ start: 0, end: q(4) }],
    }),
  'marks-one': () =>
    model({
      notes: [n('C5', 0, 4)],
      dynamics: [{ tick: 0, level: 'ff' }],
      wedges: [{ start: 0, end: q(4), kind: 'diminuendo' }],
      slurs: [{ from: 0, to: 0 }],
      articulations: [
        { id: 0, kind: 'tenuto' },
        { id: 0, kind: 'accent' },
      ],
      arpeggios: [{ ids: [0] }],
      sections: [{ tick: 0, label: 'A' }],
      pedals: [{ start: 0, end: q(4) }],
    }),
};

const corpusDir = fileURLToPath(new URL('../../../media/corpus/', import.meta.url));

export function corpusPieces(): string[] {
  if (!existsSync(corpusDir)) return [];
  return readdirSync(corpusDir)
    .filter((f) => /^piece-[A-Z]\.json$/.test(f))
    .map((f) => f.slice(6, 7))
    .sort();
}

interface TruthNote {
  pitch: number;
  hand: 'L' | 'R';
  voice: number;
  beat: string;
  dur: string;
  name: string;
}

export interface PieceTruth {
  score: { tempo: number; time: string; key: string; fifths: number; pickup_quarters: string; measures: number; humanize_ms: number };
  notes: TruthNote[];
}

export function frac(s: string): number {
  const [a, b] = s.split('/');
  return Number(a) / (b === undefined ? 1 : Number(b));
}

export function loadPiece(name: string): PieceTruth {
  return JSON.parse(readFileSync(`${corpusDir}piece-${name}.json`, 'utf8')) as PieceTruth;
}

export function pieceModel(name: string): ScoreModel {
  const p = loadPiece(name);
  const [num, den] = p.score.time.split('/').map(Number);
  const pickup = Math.round(frac(p.score.pickup_quarters) * TPQ);
  const minor = p.score.key.endsWith('minor');
  return {
    title: `piece ${name}`,
    subtitle: `${p.score.key}, ${p.score.time}, ${p.score.tempo} bpm`,
    composer: 'compose.py',
    timeSignature: [num, den],
    pickupTicks: pickup,
    measures: p.score.measures + (pickup ? 1 : 0),
    tempos: [{ tick: -pickup, bpm: p.score.tempo }],
    keys: [{ tick: -pickup, fifths: p.score.fifths, mode: minor ? 'minor' : 'major' }],
    notes: p.notes.map((t, i) => {
      const { pitch, spelling } = spell(t.name);
      if (pitch !== t.pitch) throw new Error(`${t.name} is not ${t.pitch}`);
      const start = Math.round(frac(t.beat) * TPQ);
      return { id: i, pitch, start, end: start + Math.round(frac(t.dur) * TPQ), staff: t.hand === 'R' ? 1 : 2, voice: 1, velocity: 80, spelling };
    }),
    clefs: [
      { staff: 1, tick: -pickup, sign: 'G' },
      { staff: 2, tick: -pickup, sign: 'F' },
    ],
    ottavas: [],
  };
}
