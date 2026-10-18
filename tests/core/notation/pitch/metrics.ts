import type { ScoreModel, ScoreOptions } from '../../../../src/core/contracts.ts';
import { DEFAULT_PITCH_PARAMS, assignPitchDetailed } from '../../../../src/core/notation/pitch/index.ts';
import type { PitchParams } from '../../../../src/core/notation/pitch/index.ts';
import { keyAlter, mod, pcOf, spellAbove, toSpelling, tonicOf } from '../../../../src/core/notation/pitch/theory.ts';
import { parseName, pieceRhythm, spellingName } from './pieces.ts';
import type { Piece } from './pieces.ts';

const OPTS: ScoreOptions = { title: 'test' };

export interface Violations {
  voice: number;
  clef: number;
  ottava: number;
  lost: number;
}

export function checkModel(m: ScoreModel, input: number, dropped: number): Violations {
  const v: Violations = { voice: 0, clef: 0, ottava: 0, lost: input - dropped - m.notes.length };
  const [num, den] = m.timeSignature;
  const bar = (num * 4 * 960) / den;
  const part = m.pickupTicks % bar;
  const isBarStart = (t: number) => t === -m.pickupTicks || (t >= part - m.pickupTicks && (t - part + m.pickupTicks) % bar === 0);
  for (const staff of [1, 2] as const) {
    for (const voice of [1, 2] as const) {
      const ns = m.notes.filter((n) => n.staff === staff && n.voice === voice).sort((a, b) => a.start - b.start);
      for (let i = 1; i < ns.length; i++) {
        const a = ns[i - 1];
        const b = ns[i];
        if (a.start === b.start ? a.end !== b.end : a.end > b.start) v.voice++;
      }
    }
  }
  for (const c of m.clefs) if (!isBarStart(c.tick)) v.clef++;
  for (const o of m.ottavas) {
    if (!isBarStart(o.start) || !isBarStart(o.end) || o.end <= o.start) v.ottava++;
    for (const n of m.notes) {
      if (n.staff !== o.staff) continue;
      if (n.voice === 2 && n.start < o.end && n.end > o.start) v.ottava++;
      if ((n.start < o.start && n.end > o.start) || (n.start < o.end && n.end > o.end)) v.ottava++;
    }
  }
  return v;
}

export interface PieceMetrics {
  name: string;
  truthFifths: number;
  truthMinor: boolean;
  fifths: number;
  mode: string;
  keyChanges: number;
  keyExact: boolean;
  keyEnharmonic: boolean;
  barKeyAcc: number | null;
  notes: number;
  spellRaw: number;
  spellFixed: number;
  diatonicNotes: number;
  diatonicOk: number;
  chromaticNotes: number;
  chromaticOk: number;
  staffNoHands: number;
  staffSource: string;
  violations: Violations;
  violationsNoHands: Violations;
  errors: string[];
}

// compose.py spells that leading tone flat, Db in D minor
function fixedTruth(piece: Piece, pitch: number, name: string, fifths: number): string {
  if (!/minor/.test(piece.score.key)) return name;
  const tonic = tonicOf(fifths, 'minor');
  if (mod(pitch - pcOf(tonic), 12) !== 11) return name;
  return spellingName(toSpelling(pitch, spellAbove(tonic, 6, mod(pitch, 12))));
}

export function evaluatePiece(name: string, piece: Piece, opts: ScoreOptions = OPTS, params: PitchParams = DEFAULT_PITCH_PARAMS, staffToo = true): PieceMetrics {
  const r = pieceRhythm(piece);
  const d = assignPitchDetailed(r, opts, params);
  const m = d.model;
  const truthFifths = piece.score.fifths;
  const fifths = m.keys[0]?.fifths ?? 0;
  const errors: string[] = [];
  let ok = 0;
  let okFixed = 0;
  let dia = 0;
  let diaOk = 0;
  let chrom = 0;
  let chromOk = 0;
  for (const q of m.notes) {
    const t = piece.notes[q.id];
    const f = t.fifths ?? truthFifths;
    const truth = parseName(t.name);
    const got = q.spelling;
    const same = got.step === truth.step && got.alter === truth.alter && got.octave === truth.octave;
    if (same) ok++;
    const fixed = parseName(fixedTruth(piece, t.pitch, t.name, f));
    const sameFixed = got.step === fixed.step && got.alter === fixed.alter && got.octave === fixed.octave;
    if (sameFixed) okFixed++;
    const diatonicTruth = fixed.alter === keyAlter(f, 'CDEFGAB'.indexOf(fixed.step));
    if (diatonicTruth) {
      dia++;
      if (sameFixed) diaOk++;
    } else {
      chrom++;
      if (sameFixed) chromOk++;
    }
    if (!sameFixed && errors.length < 12) errors.push(`${t.beat}:${fixed.step}${fixed.alter}${fixed.octave}->${got.step}${got.alter}${got.octave}`);
  }
  let barKeyAcc: number | null = null;
  if (piece.keys?.length) {
    const bar = (m.timeSignature[0] * 4 * 960) / m.timeSignature[1];
    const barOfTick = (t: number) => (m.pickupTicks ? (t < 0 ? 0 : 1 + Math.floor(t / bar)) : Math.floor(t / bar));
    let agree = 0;
    for (let b = 0; b < m.measures; b++) {
      const tk = [...piece.keys].reverse().find((k) => k.bar <= b)?.fifths ?? piece.keys[0].fifths;
      const mk = [...m.keys].reverse().find((k) => barOfTick(k.tick) <= b)?.fifths ?? fifths;
      if (tk === mk) agree++;
    }
    barKeyAcc = agree / m.measures;
  }
  const rn = pieceRhythm(piece, { hands: false });
  const dn = staffToo ? assignPitchDetailed(rn, opts, params) : d;
  let staffOk = 0;
  for (const q of dn.model.notes) if ((piece.notes[q.id].hand === 'R' ? 1 : 2) === q.staff) staffOk++;
  return {
    name,
    truthFifths,
    truthMinor: /minor/.test(piece.score.key),
    fifths,
    mode: m.keys[0]?.mode ?? '?',
    keyChanges: m.keys.length - 1,
    keyExact: fifths === truthFifths,
    keyEnharmonic: mod(fifths - truthFifths, 12) === 0,
    barKeyAcc,
    notes: m.notes.length,
    spellRaw: ok / m.notes.length,
    spellFixed: okFixed / m.notes.length,
    diatonicNotes: dia,
    diatonicOk: diaOk,
    chromaticNotes: chrom,
    chromaticOk: chromOk,
    staffNoHands: staffOk / dn.model.notes.length,
    staffSource: dn.staffSource,
    violations: checkModel(m, r.notes.length, d.dropped.length),
    violationsNoHands: checkModel(dn.model, rn.notes.length, dn.dropped.length),
    errors,
  };
}

export interface Summary {
  pieces: number;
  keyExact: number;
  keyEnharmonic: number;
  keyChangePieces: number;
  notes: number;
  spellRaw: number;
  spellFixed: number;
  spellKeyOk: number;
  diatonic: number;
  chromatic: number;
  chromaticNotes: number;
  staffNoHands: number;
  violations: number;
}

export function summarize(ms: PieceMetrics[]): Summary {
  const notes = ms.reduce((s, m) => s + m.notes, 0);
  const w = (f: (m: PieceMetrics) => number) => ms.reduce((s, m) => s + f(m) * m.notes, 0) / notes;
  const dia = ms.reduce((s, m) => s + m.diatonicNotes, 0);
  const chrom = ms.reduce((s, m) => s + m.chromaticNotes, 0);
  const v = (x: Violations) => x.voice + x.clef + x.ottava + x.lost;
  return {
    pieces: ms.length,
    keyExact: ms.filter((m) => m.keyExact).length,
    keyEnharmonic: ms.filter((m) => m.keyEnharmonic).length,
    keyChangePieces: ms.filter((m) => m.keyChanges > 0).length,
    notes,
    spellRaw: w((m) => m.spellRaw),
    spellFixed: w((m) => m.spellFixed),
    spellKeyOk: (() => {
      const ok = ms.filter((m) => m.keyExact);
      const n = ok.reduce((a, m) => a + m.notes, 0);
      return n ? ok.reduce((a, m) => a + m.spellFixed * m.notes, 0) / n : NaN;
    })(),
    diatonic: dia ? ms.reduce((s, m) => s + m.diatonicOk, 0) / dia : 1,
    chromatic: chrom ? ms.reduce((s, m) => s + m.chromaticOk, 0) / chrom : 1,
    chromaticNotes: chrom,
    staffNoHands: w((m) => m.staffNoHands),
    violations: ms.reduce((s, m) => s + v(m.violations) + v(m.violationsNoHands), 0),
  };
}
