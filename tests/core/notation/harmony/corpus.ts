import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { TPQ } from '../../../../src/core/contracts.ts';
import type { ArrangeNote, ChordKind } from '../../../../src/core/contracts.ts';
import type { Case } from './battery.ts';
import { contextOf } from './gen.ts';
import type { Truth } from './gen.ts';

interface PieceNote {
  pitch: number;
  hand: 'L' | 'R';
  beat: string;
  dur: string;
}

interface Piece {
  score: { time: string; key: string; fifths: number; pickup_quarters: string; measures: number };
  notes: PieceNote[];
}

const MAJOR = [0, 2, 4, 5, 7, 9, 11];
const MINOR = [0, 2, 3, 5, 7, 8, 10];
const TONIC: Record<string, number> = { C: 0, G: 7, D: 2, A: 9, E: 4, B: 11, 'F#': 6, F: 5, Bb: 10, Eb: 3, Ab: 8, Db: 1, Gb: 6 };
const mod12 = (x: number) => ((x % 12) + 12) % 12;
const frac = (s: string) => {
  const [a, b] = s.split('/');
  return Number(a) / (b === undefined ? 1 : Number(b));
};

function triad(scale: number[], degree: number, minor: boolean): { root: number; kind: ChordKind } {
  const pcs = [0, 2, 4].map((i) => scale[(degree + i) % 7]);
  if (minor && degree === 4) pcs[1] = mod12(pcs[1] + 1);
  const third = mod12(pcs[1] - pcs[0]);
  const fifth = mod12(pcs[2] - pcs[0]);
  return { root: pcs[0], kind: fifth === 6 ? 'diminished' : third === 4 ? 'major' : 'minor' };
}

export function composedPieces(only?: string[]): Case[] {
  const root = fileURLToPath(new URL('../../../media/', import.meta.url));
  if (!existsSync(root)) return [];
  const out: Case[] = [];
  const sets = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && /^corpus/.test(d.name) && (!only || only.includes(d.name)));
  for (const set of sets.map((d) => d.name).sort()) {
    const dir = `${root}${set}/`;
    for (const f of readdirSync(dir).filter((x) => /^piece-.*\.json$/.test(x)).sort()) {
      const p = JSON.parse(readFileSync(dir + f, 'utf8')) as Piece;
      const [num, den] = p.score.time.split('/').map(Number) as [number, number];
      const ctx = contextOf([num, den]);
      ctx.pickupTicks = Math.round(frac(p.score.pickup_quarters) * TPQ);
      const minor = p.score.key.endsWith('minor');
      const tonic = TONIC[p.score.key.split(' ')[0]];
      const scale = (minor ? MINOR : MAJOR).map((x) => mod12(x + tonic));
      const notes: ArrangeNote[] = p.notes.map((n, id) => {
        const start = Math.round(frac(n.beat) * TPQ);
        return { id, pitch: n.pitch, start, end: start + Math.max(1, Math.round(frac(n.dur) * TPQ)), staff: n.hand === 'R' ? 1 : 2, velocity: 70 };
      });
      const truth: Truth[] = [];
      for (let b = 0; b < p.score.measures; b++) {
        const s = b * ctx.barTicks;
        const lh = notes.filter((n) => n.staff === 2 && n.start >= s && n.start < s + ctx.barTicks);
        if (!lh.length) continue;
        const bass = mod12(Math.min(...lh.map((n) => n.pitch)));
        const degree = scale.indexOf(bass);
        if (degree < 0) {
          truth.length = 0;
          break;
        }
        const chord = triad(scale, degree, minor);
        const pcs = new Set(notes.filter((n) => n.start < s + ctx.barTicks && n.end > s).map((n) => mod12(n.pitch - chord.root)));
        if (!pcs.has(3) && !pcs.has(4)) chord.kind = 'power';
        truth.push({ start: s, end: s + ctx.barTicks, ...chord, bass: -1 });
      }
      out.push({ name: `${set}/${f}`, notes, ctx, truth, key: { fifths: p.score.fifths, mode: minor ? 'minor' : 'major' } });
    }
  }
  return out;
}
