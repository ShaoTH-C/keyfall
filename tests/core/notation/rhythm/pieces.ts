import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Hand, NoteInput } from '../../../../src/core/contracts.ts';

export interface TruthNote {
  pitch: number;
  hand: Hand;
  beat: number;
  dur: number;
  onset: number;
  offset: number;
}

export interface Piece {
  name: string;
  tempo: number;
  time: [number, number];
  pickup: number;
  measures: number;
  humanizeMs: number;
  drift: number;
  legato: number;
  notes: TruthNote[];
}

const frac = (s: string): number => {
  const [a, b] = s.split('/');
  return b === undefined ? Number(a) : Number(a) / Number(b);
};

export function loadPiece(path: string, name = path): Piece {
  const d = JSON.parse(readFileSync(path, 'utf-8'));
  const [num, den] = String(d.score.time).split('/').map(Number);
  return {
    name,
    tempo: Number(d.score.tempo),
    time: [num, den],
    pickup: frac(String(d.score.pickup_quarters)),
    measures: Number(d.score.measures),
    humanizeMs: Number(d.score.humanize_ms ?? 0),
    drift: Number(d.score.tempo_drift ?? 0),
    legato: Number(d.score.legato ?? 0.95),
    notes: d.notes.map((n: Record<string, unknown>) => ({
      pitch: Number(n.pitch),
      hand: n.hand as Hand,
      beat: frac(String(n.beat)),
      dur: frac(String(n.dur)),
      onset: Number(n.onset),
      offset: Number(n.offset),
    })),
  };
}

export function loadDir(dir: string, prefix = ''): Piece[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json') && f.startsWith(prefix))
    .sort()
    .map((f) => loadPiece(join(dir, f), f.replace(/\.json$/, '')));
}

export function toInput(p: Piece): NoteInput[] {
  return p.notes.map((n) => ({ pitch: n.pitch, onset: n.onset, offset: n.offset, hand: n.hand }));
}
