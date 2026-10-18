import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TPQ } from '../../../../src/core/contracts.ts';
import type { Hand, RhythmResult, Spelling, TimedNote } from '../../../../src/core/contracts.ts';

export interface PieceNote {
  pitch: number;
  hand: Hand;
  voice?: number;
  beat: string;
  dur: string;
  name: string;
  onset?: number;
  offset?: number;
  velocity?: number;
  fifths?: number;
}

export interface Piece {
  score: {
    tempo: number;
    time: string;
    key: string;
    fifths: number;
    pickup_quarters: string;
    measures: number;
    [k: string]: unknown;
  };
  notes: PieceNote[];
  // bar 0 is the pickup if there is one
  keys?: { bar: number; fifths: number }[];
}

export const corpusDir = fileURLToPath(new URL('../../../media/corpus/', import.meta.url));

export function corpusPieces(): { name: string; piece: Piece }[] {
  if (!fs.existsSync(corpusDir)) return [];
  return fs
    .readdirSync(corpusDir)
    .filter((f) => /^piece-.*\.json$/.test(f))
    .sort()
    .map((f) => ({ name: f, piece: JSON.parse(fs.readFileSync(path.join(corpusDir, f), 'utf8')) as Piece }));
}

export function loadDir(dir: string): { name: string; piece: Piece }[] {
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => ({ name: f, piece: JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) as Piece }));
}

const frac = (s: string): number => {
  const [a, b] = s.split('/');
  return b ? Number(a) / Number(b) : Number(a);
};

export function beatTicksOf(num: number, den: number): number {
  if (den === 8) return num % 3 === 0 && num >= 6 ? 1.5 * TPQ : TPQ / 2;
  return (4 / den) * TPQ;
}

export function pieceRhythm(piece: Piece, opts: { hands?: boolean } = {}): RhythmResult {
  const [num, den] = piece.score.time.split('/').map(Number);
  const pickupTicks = Math.round(frac(piece.score.pickup_quarters) * TPQ);
  const notes: TimedNote[] = piece.notes.map((n, id) => {
    const start = Math.round(frac(n.beat) * TPQ);
    return {
      id,
      pitch: n.pitch,
      start,
      end: start + Math.max(1, Math.round(frac(n.dur) * TPQ)),
      hand: opts.hands === false ? null : n.hand,
      velocity: n.velocity ?? 64,
      srcOnset: n.onset ?? 0,
      srcOffset: n.offset ?? 0,
    };
  });
  return {
    regime: 'quantised',
    beats: [],
    beatTicks: beatTicksOf(num, den),
    timeSignature: [num, den],
    pickupTicks,
    tempos: [{ tick: -pickupTicks, bpm: piece.score.tempo }],
    notes,
    quantizeErrorMs: 0,
    measures: piece.score.measures + (pickupTicks > 0 ? 1 : 0),
    alternatives: [],
    warnings: [],
  };
}

export function parseName(name: string): Spelling {
  const m = /^([A-G])(bb|b|##|#|)(-?\d+)$/.exec(name);
  if (!m) throw new Error(`bad note name ${name}`);
  const alter = { bb: -2, b: -1, '': 0, '#': 1, '##': 2 }[m[2]] as Spelling['alter'];
  return { step: m[1] as Spelling['step'], alter, octave: Number(m[3]) };
}

export const spellingName = (s: Spelling): string => s.step + { '-2': 'bb', '-1': 'b', '0': '', '1': '#', '2': '##' }[String(s.alter)] + s.octave;
