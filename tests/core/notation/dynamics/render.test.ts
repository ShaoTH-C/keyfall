import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { TPQ } from '../../../../src/core/contracts.ts';
import type { NoteInput, ScoreOptions, ScoreSource } from '../../../../src/core/contracts.ts';
import { prepareScore, renderDraft } from '../../../../src/core/notation/index.ts';
import { pieceRhythm } from '../pitch/pieces.ts';
import type { Piece } from '../pitch/pieces.ts';
import { heard } from './fixtures.ts';

const root = fileURLToPath(new URL('../../../media/', import.meta.url));

function pieces(): { name: string; piece: Piece }[] {
  if (!existsSync(root)) return [];
  const out: { name: string; piece: Piece }[] = [];
  const sets = readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && /^corpus/.test(d.name))
    .map((d) => d.name)
    .sort();
  for (const set of sets) {
    for (const f of readdirSync(`${root}${set}`).filter((x) => /^piece-.*\.json$/.test(x)).sort()) {
      out.push({ name: `${set}/${f}`, piece: JSON.parse(readFileSync(`${root}${set}/${f}`, 'utf8')) as Piece });
    }
  }
  return out;
}

function sourceOf(piece: Piece, velocities: boolean): ScoreSource {
  const rhythm = pieceRhythm(piece);
  const first = rhythm.notes.reduce((m, n) => (n.start < m.start ? n : m));
  const secPerTick = 60 / piece.score.tempo / TPQ;
  const maxEnd = Math.max(...rhythm.notes.map((n) => n.end));
  const beats: number[] = [];
  for (let k = Math.floor(-rhythm.pickupTicks / rhythm.beatTicks); k * rhythm.beatTicks <= maxEnd; k++) {
    beats.push(first.srcOnset + (k * rhythm.beatTicks - first.start) * secPerTick);
  }
  const notes: NoteInput[] = piece.notes.map((n) => ({
    pitch: n.pitch,
    onset: n.onset ?? 0,
    offset: n.offset ?? 0,
    hand: n.hand,
    ...(velocities ? { velocity: n.velocity ?? 64 } : {}),
  }));
  return { notes, rhythm: { ...rhythm, beats } };
}

const seconds = (piece: Piece) => Math.max(...piece.notes.map((n) => n.offset ?? 0)) - Math.min(...piece.notes.map((n) => n.onset ?? 0));

const OPTS: ScoreOptions = { title: 'piece' };
const all = pieces();

describe.skipIf(!all.length)(`renderDraft dynamics on ${all.length} composed pieces`, () => {
  it('writes none when the source has neither loudness nor velocities', () => {
    for (const { piece } of all) {
      const r = renderDraft(prepareScore(sourceOf(piece, false), OPTS));
      expect(r.model.dynamics).toBeUndefined();
      expect(r.model.wedges).toBeUndefined();
    }
  });

  it('writes marks from the file velocities and keeps those velocities', () => {
    let marks = 0;
    for (const { name, piece } of all) {
      const r = renderDraft(prepareScore(sourceOf(piece, true), OPTS));
      const ticks = r.model.notes.map((n) => n.start);
      const lo = Math.min(...ticks);
      const hi = Math.max(...r.model.notes.map((n) => n.end));
      const barTicks = (r.model.timeSignature[0] * 4 * TPQ) / r.model.timeSignature[1];
      if (r.model.measures >= 8 && seconds(piece) >= 16) {
        expect(r.model.dynamics?.length, name).toBeGreaterThanOrEqual(1);
        expect(r.model.dynamics![0].tick, name).toBe(lo);
      }
      for (const m of r.model.dynamics ?? []) {
        expect(m.tick >= lo && m.tick <= hi, name).toBe(true);
      }
      const ds = (r.model.dynamics ?? []).map((m) => m.tick);
      for (let i = 1; i < ds.length; i++) expect(ds[i] > ds[i - 1], name).toBe(true);
      for (const w of r.model.wedges ?? []) {
        expect(w.start < w.end && w.start >= lo && w.end <= hi, name).toBe(true);
        expect(w.end - w.start, name).toBeGreaterThanOrEqual(2 * barTicks - TPQ);
        expect(w.end - w.start, name).toBeLessThanOrEqual(8 * barTicks + TPQ);
      }
      for (const n of r.model.notes) expect(n.velocity, name).toBe(piece.notes[n.id].velocity ?? 64);
      marks += r.model.dynamics?.length ?? 0;
    }
    expect(marks).toBeGreaterThan(0);
  });

  it('writes none with dynamics off', () => {
    for (const { piece } of all) {
      const r = renderDraft(prepareScore(sourceOf(piece, true), { ...OPTS, dynamics: 'off' }));
      expect(r.model.dynamics).toBeUndefined();
    }
  });

  it('applies the velocities of a captured loudness', () => {
    for (const { name, piece } of all) {
      const src = sourceOf(piece, false);
      const end = Math.max(...src.notes.map((n) => n.offset)) + 1;
      src.loudness = heard(src.notes, (t) => -30 + (20 * t) / end);
      const r = renderDraft(prepareScore(src, OPTS));
      const byStart = [...r.model.notes].sort((a, b) => a.start - b.start);
      expect(byStart.every((n) => n.velocity >= 20 && n.velocity <= 120), name).toBe(true);
      expect(byStart[byStart.length - 1].velocity, name).toBeGreaterThan(byStart[0].velocity);
      if (r.model.measures >= 8 && seconds(piece) >= 16) expect(r.model.dynamics?.length, name).toBeGreaterThanOrEqual(1);
      const raw = renderDraft(prepareScore(src, OPTS), { level: 2 });
      expect(raw.model.dynamics, name).toEqual(r.model.dynamics);
    }
  });
});
