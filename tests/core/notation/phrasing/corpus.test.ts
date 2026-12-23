import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { TPQ } from '../../../../src/core/contracts.ts';
import type { VisionResult } from '../../../../src/core/contracts.ts';
import { prepareScore, renderDraft } from '../../../../src/core/notation/index.ts';
import { analyzePhrasing } from '../../../../src/core/notation/phrasing/index.ts';
import { assignPitchDetailed } from '../../../../src/core/notation/pitch/index.ts';
import { pieceRhythm } from '../pitch/pieces.ts';
import type { Piece } from '../pitch/pieces.ts';
import { slurViolations } from './build.ts';
import { count, row } from './counts.ts';

const media = fileURLToPath(new URL('../../../media/', import.meta.url));
const real = fileURLToPath(new URL('../../../eval/.cache/vision/real/', import.meta.url));

function composed(): { name: string; piece: Piece }[] {
  if (!existsSync(media)) return [];
  const out: { name: string; piece: Piece }[] = [];
  for (const set of readdirSync(media, { withFileTypes: true }).filter((d) => d.isDirectory() && /^corpus/.test(d.name)).map((d) => d.name).sort()) {
    for (const f of readdirSync(`${media}${set}/`).filter((x) => /^piece-.*\.json$/.test(x)).sort()) {
      out.push({ name: f.replace(/\.json$/, ''), piece: JSON.parse(readFileSync(`${media}${set}/${f}`, 'utf8')) as Piece });
    }
  }
  return out;
}

const pieces = composed();

describe.skipIf(!pieces.length)('compose.py pieces', () => {
  const rows: string[] = [];
  const results = pieces.map(({ name, piece }) => {
    const rhythm = pieceRhythm(piece);
    const notes = assignPitchDetailed(rhythm, { title: name }).model.notes;
    const [num, den] = rhythm.timeSignature;
    const r = analyzePhrasing(notes, rhythm.notes, { beatTicks: rhythm.beatTicks, barTicks: (num * 4 * TPQ) / den, pickupTicks: rhythm.pickupTicks });
    const c = count(notes, r);
    rows.push(row(name, c));
    return { name, piece, notes, r, c };
  });
  console.log(rows.join('\n'));

  it('slurs are well formed on every piece', () => {
    for (const x of results) expect(slurViolations(x.notes, x.r.slurs), x.name).toBe(0);
  });

  it('no staccato: compose.py sounds 85-100% of every written value', () => {
    for (const x of results) expect(x.c.staccato, x.name).toBe(0);
  });

  it('no left-hand slurs except a few sweeps in broken-chord pieces', () => {
    for (const x of results) {
      const style = String(x.piece.score.lh_style);
      if (style === 'broken') expect(x.c.lh, `${x.name} ${style}`).toBeLessThanOrEqual(2);
      else expect(x.c.lh, `${x.name} ${style}`).toBe(0);
    }
  });

  it('long unbroken melody runs get no slur, most pieces get several', () => {
    for (const x of results) expect(x.c.covered / x.c.melody, x.name).toBeLessThan(0.95);
    expect(results.filter((x) => x.c.slurs - x.c.lh >= 2).length).toBeGreaterThanOrEqual(17);
  });

  it('random velocities (sd 8) give few accents; chords, humanised by up to 20 ms or not, no arpeggio signs', () => {
    for (const x of results) {
      expect(x.c.accents / x.c.notes, x.name).toBeLessThanOrEqual(0.05);
      expect(x.c.arpeggios, x.name).toBe(0);
    }
  });
});

const target = `${real}bili-BV1zvcXzAEqe.json`;

// skipIf still runs the body
if (existsSync(target)) describe('real target (bili-BV1zvcXzAEqe, cached vision)', () => {
  const notes = (JSON.parse(readFileSync(target, 'utf8')) as { result: VisionResult }).result.notes;
  const draft = prepareScore({ notes }, { title: 'Blue, Summertime Blue.' });
  const result = renderDraft(draft);
  const [num, den] = draft.rhythm.timeSignature;
  const t0 = performance.now();
  const r = analyzePhrasing(result.model.notes, draft.rhythm.notes, { beatTicks: draft.rhythm.beatTicks, barTicks: (num * 4 * TPQ) / den, pickupTicks: draft.rhythm.pickupTicks });
  const ms = performance.now() - t0;
  const c = count(result.model.notes, r);
  console.log(`${row('target', c)}  ${ms.toFixed(1)} ms`);

  it('runs well under a second on the target', () => {
    expect(ms).toBeLessThan(1000);
  });

  it('slurs are well formed, no accents without velocities, and the counts stay in their measured range', () => {
    expect(slurViolations(result.model.notes, r.slurs)).toBe(0);
    expect(c.accents).toBe(0);
    expect(r.warnings).toContain('velocities all equal: no accents');
    // measured: 65 slurs, 58 % of the onsets covered, 8 staccato, 6 rolls
    expect(c.slurs).toBeGreaterThan(40);
    expect(c.covered / c.melody).toBeGreaterThan(0.45);
    expect(c.staccato / c.notes).toBeLessThan(0.1);
    expect(c.arpeggios).toBeGreaterThanOrEqual(3);
    expect(c.arpeggios).toBeLessThanOrEqual(8);
  });
});
