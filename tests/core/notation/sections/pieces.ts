import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { TPQ } from '../../../../src/core/contracts.ts';
import type { QNote } from '../../../../src/core/contracts.ts';

interface Piece {
  score: { time: string; pickup_quarters: string; measures: number };
  notes: { pitch: number; hand: 'L' | 'R'; beat: string; dur: string }[];
}

export interface PieceGrid {
  beatTicks: number;
  barTicks: number;
  pickupTicks: number;
  measures: number;
}

const frac = (s: string) => {
  const [a, b] = s.split('/');
  return Number(a) / (b === undefined ? 1 : Number(b));
};

export function composedPieces(): { name: string; file: string }[] {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const out: { name: string; file: string }[] = [];
  const media = `${root}media/`;
  if (existsSync(media)) {
    for (const set of readdirSync(media, { withFileTypes: true }).filter((d) => d.isDirectory() && /^corpus/.test(d.name)).map((d) => d.name).sort()) {
      for (const f of readdirSync(`${media}${set}`).filter((x) => /^piece-.*\.json$/.test(x)).sort()) out.push({ name: `${set}/${f}`, file: `${media}${set}/${f}` });
    }
  }
  const cache = `${root}eval/.cache/pieces/`;
  if (existsSync(cache)) {
    const newest = new Map<string, { file: string; mtime: number }>();
    for (const f of readdirSync(cache)) {
      const m = /^piece-(x[A-Z])-[0-9a-f]+\.json$/.exec(f);
      if (!m) continue;
      const mtime = statSync(cache + f).mtimeMs;
      const have = newest.get(m[1]);
      if (!have || have.mtime < mtime) newest.set(m[1], { file: cache + f, mtime });
    }
    for (const [id, v] of [...newest].sort()) out.push({ name: `extra/${id}`, file: v.file });
  }
  return out;
}

export function loadPiece(file: string): { notes: QNote[]; grid: PieceGrid } {
  const p = JSON.parse(readFileSync(file, 'utf8')) as Piece;
  const [num, den] = p.score.time.split('/').map(Number);
  const compound = den === 8 && num % 3 === 0 && num >= 6;
  const barTicks = (num * 4 * TPQ) / den;
  const pickupTicks = Math.round(frac(p.score.pickup_quarters) * TPQ);
  const notes = p.notes.map((n, id): QNote => {
    const start = Math.round(frac(n.beat) * TPQ);
    return { id, pitch: n.pitch, start, end: start + Math.max(1, Math.round(frac(n.dur) * TPQ)), staff: n.hand === 'R' ? 1 : 2, voice: 1, velocity: 70, spelling: { step: 'C', alter: 0, octave: 4 } };
  });
  return { notes, grid: { beatTicks: compound ? 1.5 * TPQ : (4 / den) * TPQ, barTicks, pickupTicks, measures: p.score.measures + (pickupTicks ? 1 : 0) } };
}
