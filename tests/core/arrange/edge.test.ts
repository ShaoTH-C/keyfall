import { describe, expect, it } from 'vitest';
import { TPQ } from '../../../src/core/contracts.ts';
import type { ArrangeContext, ArrangeLevel, ArrangeNote } from '../../../src/core/contracts.ts';
import { intervalName } from '../../../src/core/arrange/difficulty.ts';
import { makeGrid } from '../../../src/core/arrange/grid.ts';
import { arrange, assessDifficulty } from '../../../src/core/arrange/index.ts';
import { capViolations } from '../../../src/core/arrange/rules.ts';
import { ctxOf, notesOf, randomPiece } from './fixtures.ts';

const LEVELS: ArrangeLevel[] = [0, 1, 2, 3, 4];

function scores(notes: ArrangeNote[], ctx: ArrangeContext): number[] {
  return LEVELS.map((level) => arrange(notes, ctx, { level }).after.score);
}

function expectFalling(xs: number[]): void {
  for (let i = 1; i < xs.length; i++) expect(xs[i]).toBeLessThanOrEqual(xs[i - 1] + 1e-9);
}

function offBeat(seed: number): { notes: ArrangeNote[]; ctx: ArrangeContext } {
  const p = randomPiece(seed);
  const shift = p.ctx.beatTicks / (p.ctx.beatTicks === 1.5 * TPQ ? 3 : 2);
  return { notes: p.notes.map((n) => (n.staff === 2 ? { ...n, start: n.start + shift, end: n.end + shift } : n)), ctx: p.ctx };
}

describe('adversarial inputs', () => {
  it('notes without duration pass through unedited and never raise the rating', () => {
    for (const seed of [12, 27]) {
      const p = randomPiece(seed);
      const notes = p.notes.map((n, i) => (i % 7 === 3 ? { ...n, end: n.start } : n));
      expectFalling(scores(notes, p.ctx));
      const r = arrange(notes, p.ctx, { level: 4 });
      expect(capViolations(r.notes, makeGrid(p.ctx), 4)).toEqual([]);
      for (const n of notes.filter((x) => x.end === x.start)) {
        expect(r.notes).toContainEqual(n);
        expect(r.edits.some((e) => e.id === n.id)).toBe(false);
      }
    }
  });

  it('a reduced figure entering off the beat holds its bass only to the next beat', () => {
    const spec: [number, number, number, 1 | 2][] = [];
    for (let b = 0; b < 4; b++) {
      spec.push([72 + b, 4 * b, 4, 1]);
      for (const h of [0, 2]) spec.push([48, 4 * b + h + 0.5, 0.5, 2], [55, 4 * b + h + 1, 0.5, 2], [52, 4 * b + h + 1.5, 0.5, 2]);
    }
    const ns = notesOf(spec);
    for (const bpm of [40, 60]) expectFalling(scores(ns, ctxOf([4, 4], bpm)));
    const r = arrange(ns, ctxOf([4, 4], 40), { level: 4, rules: { retime: false } });
    const bass = r.notes.filter((n) => n.staff === 2);
    expect(bass.length).toBe(8);
    for (const n of bass) expect(n.end).toBe(n.start + TPQ / 2);
    const onBeat = arrange(ns, ctxOf([4, 4], 40), { level: 4 }).notes.filter((n) => n.staff === 2);
    expect(onBeat.map((n) => n.start)).toEqual(bass.map((n) => n.start - TPQ / 2));
    expect(onBeat.map((n) => n.end)).toEqual(bass.map((n) => n.end));
  });

  it('left hands that enter off the beat still rate no harder at easier levels', () => {
    for (const seed of [381, 438]) {
      const { notes, ctx } = offBeat(seed);
      expectFalling(scores(notes, ctx));
    }
  });

  it('a trill that crosses the beat holds its first note only to the beat', () => {
    const spec: [number, number, number, 1 | 2][] = [[48, 0, 4, 2], [72, 0, 0.75, 1], [74, 1.5, 2.5, 1]];
    for (let i = 0; i < 6; i++) spec.push([i % 2 ? 77 : 76, 0.75 + i * 0.125, 0.125, 1]);
    const ns = notesOf(spec);
    expectFalling(scores(ns, ctxOf([4, 4], 30)));
    const first = arrange(ns, ctxOf([4, 4], 30), { level: 3 }).notes.find((n) => n.start === 0.75 * TPQ)!;
    expect(first.end).toBe(TPQ);
  });

  it('a span shift never lands on a key the same hand is holding', () => {
    const ns = notesOf([[65, 0, 4, 1], [76, 1, 1, 1], [53, 1, 1, 1], [41, 0, 4, 2]]);
    const r = arrange(ns, ctxOf(), { level: 1 });
    expect(r.notes.filter((n) => n.staff === 1 && n.pitch === 65).length).toBe(1);
    expect(capViolations(r.notes, makeGrid(ctxOf()), 1)).toEqual([]);
  });

  it('the rate cap leaves its own output alone', () => {
    for (const [seed, level] of [[304, 3], [317, 2]] as const) {
      const { notes, ctx } = offBeat(seed);
      const r = arrange(notes, ctx, { level });
      expect(arrange(r.notes, ctx, { level }).edits).toEqual([]);
    }
  });

  it('user edits: octave survives a later restore, out-of-range octaves and bad moves are ignored', () => {
    const ns = notesOf([[72, 0, 1, 1], [67, 0, 1, 1], [64, 0, 1, 1], [60, 0, 1, 1], [120, 1, 1, 1], [36, 0, 2, 2]]);
    const ctx = ctxOf();
    const auto = arrange(ns, ctx, { level: 4 });
    const gone = auto.edits.find((e) => e.op === 'omit')!.id;

    const a = arrange(ns, ctx, { level: 4, user: [{ id: gone, op: 'octave', value: 12 }, { id: gone, op: 'restore' }] });
    const b = arrange(ns, ctx, { level: 4, user: [{ id: gone, op: 'restore' }, { id: gone, op: 'octave', value: 12 }] });
    expect(a.notes.find((n) => n.id === gone)!.pitch).toBe(ns[gone].pitch + 12);
    expect(a.notes).toEqual(b.notes);
    expect(a.edits).toContainEqual({ id: gone, op: 'octave', value: 12, reason: 'user' });

    const high = arrange(ns, ctx, { level: 0, user: [{ id: 4, op: 'octave', value: 12 }, { id: 5, op: 'octave', value: -48 }] });
    expect(high.notes.map((n) => n.pitch).sort((x, y) => x - y)).toEqual(ns.map((n) => n.pitch).sort((x, y) => x - y));
    expect(high.edits).toEqual([]);

    const moves = arrange(ns, ctx, { level: 0, user: [{ id: 0, op: 'move', value: 3 }, { id: 1, op: 'move' }, { id: 2, op: 'octave', value: 0.5 }] });
    expect(moves.notes).toEqual(arrange(ns, ctx, { level: 0 }).notes);
    expect(moves.edits).toEqual([]);
  });

  it('restoring a note that was never omitted keeps it as written and pins it', () => {
    const ns = notesOf([[72, 0, 1, 1], [36, 0, 1, 2], [49, 0, 1, 2]]);
    const auto = arrange(ns, ctxOf(), { level: 1 });
    expect(auto.edits).toEqual([{ id: 2, op: 'octave', value: -12, reason: 'span' }]);
    const r = arrange(ns, ctxOf(), { level: 1, user: [{ id: 0, op: 'restore' }, { id: 2, op: 'restore' }] });
    expect(r.notes.map((n) => n.pitch).sort((x, y) => x - y)).toEqual([36, 49, 72]);
    expect(r.edits).toEqual([]);
    expect(r.kept).toEqual(expect.arrayContaining([{ id: 0, tag: 'pinned' }, { id: 2, tag: 'pinned' }]));
    expect(r.after.flags).toContainEqual({ bar: 0, code: 'user-override' });
  });

  it('reasons name every span and count whole notes when some are uncertain', () => {
    expect([21, 22, 23, 24].map(intervalName)).toEqual(['十三度', '十四度', '十四度', '两个八度']);
    const ns = notesOf([[79, 0, 1, 1], [76, 0, 1, 1], [72, 0, 1, 1], [67, 0, 1, 1], [79, 1, 1, 1], [76, 1, 1, 1], [72, 1, 1, 1], [67, 1, 1, 1], [36, 0, 2, 2]]).map((n) =>
      n.pitch === 67 ? { ...n, confidence: 0.3 } : n,
    );
    const r = assessDifficulty(ns, ctxOf([4, 4], 60));
    expect(r.features.maxChord[0]).toBe(3.5);
    for (const s of r.reasons) expect(s).not.toMatch(/\d\.\d/);
  });

  it('tempo entries that are not finite are ignored', () => {
    const { notes, ctx } = randomPiece(9);
    const ok = assessDifficulty(notes, ctx);
    for (const bad of [{ tick: NaN, bpm: 120 }, { tick: 0, bpm: Infinity }, { tick: 0, bpm: NaN }]) {
      const r = assessDifficulty(notes, { ...ctx, tempos: [...ctx.tempos, bad] });
      expect(r.score).toBe(ok.score);
      expect(r.features.tempoBpm).toBe(ok.features.tempoBpm);
    }
  });

  it('5000 random notes take well under a second per level', () => {
    const notes: ArrangeNote[] = [];
    let offset = 0;
    for (let k = 0; notes.length < 5000; k++) {
      const p = randomPiece(1000 + k);
      if (p.ctx.timeSignature[0] !== 4) continue;
      for (const n of p.notes) notes.push({ ...n, id: notes.length, start: n.start + offset + p.ctx.pickupTicks, end: n.end + offset + p.ctx.pickupTicks });
      offset += Math.ceil((Math.max(...p.notes.map((n) => n.end)) + p.ctx.pickupTicks) / (4 * TPQ)) * 4 * TPQ;
    }
    const ctx = ctxOf([4, 4], 100);
    expect(makeGrid(ctx).barOf(notes[notes.length - 1].start)).toBeGreaterThan(200);
    const ms = (level: ArrangeLevel) => {
      const t0 = performance.now();
      arrange(notes, ctx, { level });
      return performance.now() - t0;
    };
    ms(4);
    for (const level of LEVELS) expect(Math.min(ms(level), ms(level))).toBeLessThan(1000);
  });
});
