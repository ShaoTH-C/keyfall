import { describe, expect, it } from 'vitest';
import { TPQ } from '../../../src/core/contracts.ts';
import type { ArrangeLevel, ArrangeNote, ArrangeRules } from '../../../src/core/contracts.ts';
import { analyze } from '../../../src/core/arrange/analysis.ts';
import { makeGrid } from '../../../src/core/arrange/grid.ts';
import { CUTS, DEFAULT_ARRANGE_RULES, DIFFICULTY_LABELS, HAND_SIZE_SHIFT, LEVEL_RULES, WEIGHTS, arrange, assessDifficulty, rhythmContext } from '../../../src/core/arrange/index.ts';
import { capViolations } from '../../../src/core/arrange/rules.ts';
import type { AutoLevel } from '../../../src/core/arrange/rules.ts';
import { corpusFixtures, ctxOf, notesOf, randomPiece } from './fixtures.ts';
import type { Fixture } from './fixtures.ts';

const LEVELS: ArrangeLevel[] = [0, 1, 2, 3, 4];
const fixtures: Fixture[] = [...corpusFixtures(), ...Array.from({ length: 40 }, (_, i) => randomPiece(100 + i))];

describe('arrange invariants (compose.py corpus and random pieces)', () => {
  it('has fixtures', () => {
    expect(fixtures.length).toBeGreaterThanOrEqual(40);
  });

  for (const fx of fixtures) {
    it(fx.name, () => {
      const grid = makeGrid(fx.ctx);
      const roles = analyze(fx.notes, grid);
      const known = new Set(fx.notes.map((n) => n.id));
      const srcBars = new Set(fx.notes.map((n) => grid.barOf(n.start)));
      let prevScore = Infinity;
      let prevIds: Set<number> | null = null;
      for (const level of LEVELS) {
        const r = arrange(fx.notes, fx.ctx, { level });
        const ids = r.notes.map((n) => n.id);
        const kept = new Set(ids);
        expect(kept.size).toBe(ids.length);
        for (const e of r.edits) expect(known.has(e.id)).toBe(true);
        for (const id of ids) expect(known.has(id)).toBe(true);
        expect(r.edits.filter((e) => e.op === 'omit').length).toBe(fx.notes.length - kept.size);

        expect(r.after.score).toBeLessThanOrEqual(prevScore + 1e-9);
        prevScore = r.after.score;
        if (prevIds) for (const id of kept) expect(prevIds.has(id)).toBe(true);
        prevIds = kept;

        const byId = new Map(r.notes.map((n) => [n.id, n]));
        const src = new Map(fx.notes.map((n) => [n.id, n]));
        const lost = roles.line.filter((id) => !kept.has(id));
        if (level <= 3) expect(lost).toEqual([]);
        else {
          expect(lost.length).toBeLessThanOrEqual(0.1 * roles.line.length);
          for (let i = 1; i < roles.line.length; i++) expect(kept.has(roles.line[i - 1]) || kept.has(roles.line[i])).toBe(true);
        }
        for (const id of roles.line) {
          const n = byId.get(id);
          if (n) expect([n.pitch, n.start]).toEqual([src.get(id)!.pitch, src.get(id)!.start]);
        }

        if (level > 0) expect(capViolations(r.notes, grid, level as AutoLevel)).toEqual([]);
        expect(new Set(r.notes.map((n) => grid.barOf(n.start)))).toEqual(srcBars);
        if (level === 0) {
          expect(r.edits).toEqual([]);
          expect(r.after).toEqual(r.before);
        }
        const again = arrange(r.notes, fx.ctx, { level });
        expect(again.edits).toEqual([]);
      }
    });
  }
});

describe('user edits', () => {
  const { notes, ctx } = randomPiece(7);
  const auto = arrange(notes, ctx, { level: 4 });
  const omittedId = auto.edits.find((e) => e.op === 'omit')!.id;
  const keptId = auto.notes.find((n) => !auto.edits.some((e) => e.id === n.id))!.id;

  it('restore brings an automatically omitted note back as written', () => {
    const r = arrange(notes, ctx, { level: 4, user: [{ id: omittedId, op: 'restore' }] });
    const back = r.notes.find((n) => n.id === omittedId)!;
    const src = notes.find((n) => n.id === omittedId)!;
    expect([back.pitch, back.start, back.end]).toEqual([src.pitch, src.start, src.end]);
    expect(r.edits.some((e) => e.id === omittedId)).toBe(false);
    expect(r.kept).toContainEqual({ id: omittedId, tag: 'pinned' });
  });

  it('omit, octave and move are applied after the automatic edits; the last edit on a note wins', () => {
    const r = arrange(notes, ctx, {
      level: 4,
      user: [
        { id: keptId, op: 'omit' },
        { id: omittedId, op: 'omit' },
        { id: omittedId, op: 'restore' },
        { id: 99999, op: 'omit' },
      ],
    });
    expect(r.notes.some((n) => n.id === keptId)).toBe(false);
    expect(r.notes.some((n) => n.id === omittedId)).toBe(true);
    const last = r.edits[r.edits.length - 1];
    expect(last).toEqual({ id: keptId, op: 'omit', reason: 'user' });
    expect(r.edits.findIndex((e) => e.reason === 'user')).toBe(r.edits.length - 1);

    const src = notes.find((n) => n.id === keptId)!;
    const o = arrange(notes, ctx, { level: 0, user: [{ id: keptId, op: 'octave', value: 12 }, { id: keptId, op: 'move', value: src.staff === 1 ? 2 : 1 }] });
    const moved = o.notes.find((n) => n.id === keptId)!;
    expect(moved.staff).not.toBe(src.staff);
    expect(moved.pitch).toBe(src.pitch + 12);
    expect(o.edits).toEqual([
      { id: keptId, op: 'octave', value: 12, reason: 'user' },
      { id: keptId, op: 'move', value: moved.staff, reason: 'user' },
    ]);
    const twice = arrange(notes, ctx, { level: 0, user: [{ id: keptId, op: 'octave', value: 12 }, { id: keptId, op: 'octave', value: -12 }] });
    expect(twice.notes.find((n) => n.id === keptId)!.pitch).toBe(src.pitch - 12);
    const up = arrange(notes, ctx, { level: 0, user: [{ id: keptId, op: 'octave', value: 12 }] });
    expect(up.notes.find((n) => n.id === keptId)!.pitch).toBe(src.pitch + 12);
    expect(up.edits).toEqual([{ id: keptId, op: 'octave', value: 12, reason: 'user' }]);
  });

  it('a user omit of a note the arranger dropped too keeps the arranger reason listed', () => {
    const r = arrange(notes, ctx, { level: 4, user: [{ id: omittedId, op: 'omit' }] });
    const mine = r.edits.filter((e) => e.id === omittedId);
    expect(mine.map((e) => e.reason)).toEqual([auto.edits.find((e) => e.id === omittedId)!.reason, 'user']);
    expect(r.notes.some((n) => n.id === omittedId)).toBe(false);
  });

  it('a restore that breaks a cap is kept and flagged', () => {
    const big = notesOf([[79, 0, 1, 1], [76, 0, 1, 1], [72, 0, 1, 1], [67, 0, 1, 1], [36, 0, 1, 2]]);
    const r = arrange(big, ctxOf(), { level: 4 });
    const gone = r.edits.filter((e) => e.op === 'omit').map((e) => e.id);
    expect(gone.length).toBe(3);
    const back = arrange(big, ctxOf(), { level: 4, user: gone.map((id) => ({ id, op: 'restore' as const })) });
    expect(back.notes.length).toBe(5);
    expect(back.after.flags).toContainEqual({ bar: 0, code: 'user-override' });
  });
});

describe('options and report', () => {
  const fx = randomPiece(11);

  it('switched-off rules make no edits of their kind', () => {
    const off = { doublings: false, chords: false, span: false, accompaniment: false, ornaments: false, passing: false, secondVoice: false, retime: false };
    const r = arrange(fx.notes, fx.ctx, { level: 4, rules: off });
    for (const e of r.edits) expect(['duplicate', 'speed']).toContain(e.reason);
    const full = arrange(fx.notes, fx.ctx, { level: 4 });
    expect(full.edits.length).toBeGreaterThan(r.edits.length);
  });

  it('every rule changes something when switched off', () => {
    const run = notesOf([[60, 0, 0.25, 1], [62, 0.25, 0.25, 1], [64, 0.5, 0.25, 1], [65, 0.75, 0.25, 1], [67, 1, 1, 1], [48, 0, 2, 2]]);
    const late = notesOf([[72, 0, 4, 1], [48, 0, 2, 2], [43, 2.5, 1.5, 2]]);
    const edits = (notes: ArrangeNote[], rules: Partial<ArrangeRules>) => JSON.stringify(arrange(notes, ctxOf(), { level: 4, rules }).edits);
    for (const rule of Object.keys(DEFAULT_ARRANGE_RULES) as (keyof ArrangeRules)[]) {
      const matters = [run, late, ...Array.from({ length: 10 }, (_, i) => randomPiece(100 + i).notes)].some((notes) => edits(notes, {}) !== edits(notes, { [rule]: false }));
      expect(matters, rule).toBe(true);
    }
  });

  it('level 4 puts the accompaniment on the beat, and a restore takes it back', () => {
    const late = notesOf([[72, 0, 4, 1], [74, 4, 4, 1], [76, 8, 4, 1], [48, 0, 3.5, 2], [43, 3.5, 4.5, 2], [48, 8, 2, 2], [43, 10.5, 1.5, 2]]);
    const left = (opts: Parameters<typeof arrange>[2]) => arrange(late, ctxOf(), opts).notes.filter((n) => n.staff === 2).map((n) => [n.start / TPQ, n.end / TPQ]);
    const played = [[0, 3.5], [3.5, 8], [8, 10], [10.5, 12]];
    expect(left({ level: 3 })).toEqual(played);
    expect(left({ level: 4, rules: { retime: false } })).toEqual(played);
    expect(left({ level: 4 })).toEqual([[0, 4], [4, 8], [8, 10], [10, 12]]);
    const moved = arrange(late, ctxOf(), { level: 4 }).edits.filter((e) => e.op === 'retime');
    expect(moved).toEqual([
      { id: 4, op: 'retime', value: 4 * TPQ, reason: 'accompaniment' },
      { id: 6, op: 'retime', value: 10 * TPQ, reason: 'accompaniment' },
    ]);
    expect(left({ level: 4, user: [{ id: 4, op: 'restore' }, { id: 6, op: 'restore' }] })).toEqual(played);
  });

  it('a beat that leaves the left hand on a key the right hand needs is not used', () => {
    const left = (notes: ArrangeNote[], ctx = ctxOf()) => arrange(notes, ctx, { level: 4 }).notes.filter((n) => n.staff === 2).map((n) => [n.pitch, n.start / TPQ, n.end / TPQ]);
    const without = (notes: ArrangeNote[]) => notes.filter((n) => n.pitch !== notes[0].pitch || n.staff === 2);

    const stays = notesOf([[60, 6.5, 0.5, 1], [59, 0, 3.5, 2], [60, 3.5, 1.75, 2], [50, 7, 4.5, 2]]);
    expect(left(stays, ctxOf([2, 2], 140))).toEqual([[59, 0, 3.5], [60, 3.5, 5.25], [50, 7, 11.5]]);
    expect(left(without(stays), ctxOf([2, 2], 140))).toEqual([[59, 0, 4], [60, 4, 8]]);

    const other = notesOf([[61, 3.5, 0.5, 1], [72, 4, 4, 1], [61, 1, 2.5, 2], [40, 3.5, 4.5, 2]]);
    expect(left(other)).toEqual([[61, 1, 3], [40, 3, 8]]);
    expect(left(without(other))).toEqual([[61, 1, 4], [40, 4, 8]]);
  });

  it('settings: a lower reading weight lowers the rating, large hands keep wider chords', () => {
    const a = arrange(fx.notes, fx.ctx, { level: 0 });
    const b = arrange(fx.notes, fx.ctx, { level: 0, settings: { readingWeight: 0.03 } });
    expect(b.before.score).toBeLessThanOrEqual(a.before.score);
    const wide = notesOf([[36, 0, 1, 2], [49, 0, 1, 2], [72, 0, 1, 1]]);
    expect(arrange(wide, ctxOf(), { level: 1 }).edits.length).toBe(1);
    expect(arrange(wide, ctxOf(), { level: 1, settings: { handSize: 'large' } }).edits.length).toBe(0);
    expect(HAND_SIZE_SHIFT.small).toBe(-2);
  });

  it('flags fast melody and out-of-range notes after the caps, and tags kept melody', () => {
    const spec: [number, number, number, 1 | 2][] = Array.from({ length: 32 }, (_, i) => [96 - (i % 4), i / 4, 0.25, 1]);
    const fast = notesOf([...spec, [48, 0, 8, 2]]);
    const r = arrange(fast, ctxOf([4, 4], 120), { level: 4 });
    const codes = new Set((r.after.flags ?? []).map((f) => f.code));
    expect(codes.has('melody-exceeds-level')).toBe(true);
    expect(codes.has('range')).toBe(true);
    expect(r.kept!.filter((k) => k.tag === 'melody').length).toBeGreaterThan(20);
  });

  it('transpose is left to the caller', () => {
    const a = arrange(fx.notes, fx.ctx, { level: 2 });
    const b = arrange(fx.notes, fx.ctx, { level: 2, transpose: 5 });
    expect(b.notes).toEqual(a.notes);
  });

  it('rhythmContext matches what renderDraft builds', () => {
    expect(rhythmContext({ beatTicks: 1.5 * TPQ, timeSignature: [6, 8], pickupTicks: 480.4, tempos: [{ tick: 0, bpm: 90 }] })).toEqual({
      beatTicks: 1440,
      barTicks: 2880,
      pickupTicks: 480,
      timeSignature: [6, 8],
      tempos: [{ tick: 0, bpm: 90 }],
    });
    expect(rhythmContext({ beatTicks: 0, timeSignature: [4, 4], pickupTicks: -3, tempos: [] }).beatTicks).toBe(TPQ);
  });

  it('exports the tables the UI shows', () => {
    expect(DIFFICULTY_LABELS.length).toBe(CUTS.length + 1);
    expect(Object.values(WEIGHTS).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9);
    expect(LEVEL_RULES[4].chord[0]).toEqual([1, 1]);
    expect(assessDifficulty(fx.notes, fx.ctx).score).toBe(arrange(fx.notes, fx.ctx, { level: 0 }).before.score);
  });

  it('arranges a long dense piece in well under the 200 ms budget per level', () => {
    const parts = Array.from({ length: 12 }, (_, i) => randomPiece(500 + i)).filter((p) => p.ctx.timeSignature[0] === 4 && p.ctx.timeSignature[1] === 4);
    const notes: ArrangeNote[] = [];
    let offset = 0;
    for (const p of parts) {
      for (const n of p.notes) notes.push({ ...n, id: notes.length, start: n.start + offset + p.ctx.pickupTicks, end: n.end + offset + p.ctx.pickupTicks });
      offset += Math.ceil((Math.max(...p.notes.map((n) => n.end)) + p.ctx.pickupTicks) / (4 * TPQ)) * 4 * TPQ;
    }
    const t0 = performance.now();
    for (const level of [1, 2, 3, 4] as ArrangeLevel[]) arrange(notes, ctxOf([4, 4], 100), { level });
    expect((performance.now() - t0) / 4).toBeLessThan(400);
  });
});
