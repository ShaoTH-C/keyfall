import { describe, expect, it } from 'vitest';
import { TPQ } from '../../../../src/core/contracts.ts';
import type { QNote, Section } from '../../../../src/core/contracts.ts';
import { DEFAULT_SECTION_PARAMS, analyzeSectionStructure, analyzeSections, barPrints, barSimilarity, sectionBar } from '../../../../src/core/notation/sections/index.ts';
import { BAR, GRID, assemble, barsOf, phrase, rng, vary } from './gen.ts';
import type { Block } from './gen.ts';

const bars = (s: Section[]) => s.map((x) => sectionBar(x, BAR));
const labels = (s: Section[]) => s.map((x) => x.label);
const run = (blocks: Block[], pickupTicks = 0, extra: Parameters<typeof assemble>[1] = []) => {
  const notes = assemble(blocks, extra);
  return analyzeSections(notes, GRID(barsOf(blocks) + (pickupTicks ? 1 : 0), pickupTicks));
};

const A = phrase(1, 8, 'medium');
const B = phrase(2, 8, 'medium');

describe('rehearsal letters from the form', () => {
  it('AABA: letters at B and at the return of A, none at the second A', () => {
    const r = run([A, A, B, A]);
    expect(bars(r.sections)).toEqual([17, 25]);
    expect(labels(r.sections)).toEqual(['A', 'B']);
    expect(r.warnings).toEqual([]);
  });

  it('AABA survives a varied repeat and a pickup bar', () => {
    const r = run([A, vary(A, 7), B, vary(A, 8)]);
    expect(bars(r.sections)).toEqual([17, 25]);
    const pickup = run([A, A, B, A], TPQ, [{ pitch: 67, start: -TPQ, end: 0, staff: 1 }]);
    expect(pickup.sections).toEqual([
      { tick: 16 * BAR, label: 'A' },
      { tick: 24 * BAR, label: 'B' },
    ]);
  });

  it('a through-composed piece gets none: 12 bars, and 40 bars of fresh material', () => {
    expect(run([phrase(3, 12, 'medium')]).sections).toEqual([]);
    expect(run([phrase(4, 40, 'medium')]).sections).toEqual([]);
    expect(run([phrase(5, 40, 'dense')]).sections).toEqual([]);
  });

  it('a texture change at bar 17 gets one letter there', () => {
    const r = run([phrase(6, 16, 'sparse'), phrase(7, 16, 'dense')]);
    expect(bars(r.sections)).toEqual([17]);
    const register = run([phrase(8, 16, 'medium'), phrase(9, 16, 'medium', { lhOctave: 3 })]);
    expect(bars(register.sections)).toEqual([17]);
  });

  it('a texture change off the 4-bar grid is not a letter', () => {
    expect(run([phrase(10, 18, 'sparse'), phrase(11, 14, 'dense')]).sections).toEqual([]);
  });

  it('boundaries never closer than 8 bars: the weaker of two contrasts 4 bars apart goes', () => {
    const r = analyzeSectionStructure(assemble([phrase(12, 16, 'sparse'), phrase(13, 4, 'medium'), phrase(14, 20, 'medium', { lhOctave: 4 })]), GRID(40));
    expect(r.candidates.map((c) => c.bar).sort((a, b) => a - b)).toEqual([17, 21]);
    expect(bars(r.sections)).toEqual([21]);
  });

  it('a contrast one bar off the grid lands on the change, not on the grid bar', () => {
    const r = run([phrase(22, 17, 'sparse'), phrase(23, 15, 'dense')]);
    expect(bars(r.sections)).toEqual([18]);
  });

  it('a looped riff is one thing: the letter goes where the loop ends', () => {
    const riff = phrase(15, 4, 'medium');
    const r = run([riff, riff, riff, riff, phrase(16, 16, 'medium')]);
    expect(bars(r.sections)).toEqual([17]);
  });

  it('a strophic form repeats whole 16-bar verses: a letter at each repeat', () => {
    const verse = phrase(17, 16, 'medium');
    expect(bars(run([verse, verse, verse]).sections)).toEqual([17, 33]);
  });

  it('verse / chorus form: verse, chorus, their returns and the outro riff', () => {
    const riff = phrase(18, 4, 'sparse');
    const verse = phrase(19, 16, 'medium');
    const chorus = phrase(20, 16, 'thick');
    const r = run([riff, riff, verse, chorus, verse, chorus, riff, riff]);
    expect(bars(r.sections)).toEqual([9, 25, 41, 57, 73]);
    expect(labels(r.sections)).toEqual(['A', 'B', 'C', 'D', 'E']);
  });

  it('never in the first or last 4 bars, at most 8 letters, in order, 8 bars apart', () => {
    const r = rng(21);
    for (let trial = 0; trial < 12; trial++) {
      const pool = [phrase(100 + trial, 8, 'sparse'), phrase(200 + trial, 8, 'medium'), phrase(300 + trial, 8, 'thick'), phrase(400 + trial, 4, 'dense')];
      const blocks: Block[] = [];
      for (let k = 0; k < 14; k++) blocks.push(pool[Math.floor(r() * pool.length)]);
      const notes = assemble(blocks);
      const total = barsOf(blocks);
      const s = analyzeSections(notes, GRID(total)).sections;
      const b = bars(s);
      expect(s.length).toBeLessThanOrEqual(8);
      expect(labels(s)).toEqual(b.map((_, i) => String.fromCharCode(65 + i)));
      for (let i = 0; i < b.length; i++) {
        expect(b[i]).toBeGreaterThan(4);
        expect(b[i]).toBeLessThanOrEqual(total - 4);
        if (i) expect(b[i] - b[i - 1]).toBeGreaterThanOrEqual(8);
      }
      const shuffled = [...notes].sort(() => r() - 0.5);
      expect(analyzeSections(shuffled, GRID(total)).sections).toEqual(s);
    }
  });

  it('warns when more than 8 section starts compete', () => {
    const blocks: Block[] = [];
    for (let k = 0; k < 12; k++) blocks.push(phrase(500 + k, 8, k % 2 ? 'thick' : 'sparse'));
    const r = run(blocks);
    expect(r.sections.length).toBe(8);
    expect(r.warnings).toEqual(['11 section starts found, the 8 clearest lettered']);
  });

  it('is a pure function of the notes: bad grids and empty input give nothing', () => {
    expect(analyzeSections([], GRID(40))).toEqual({ sections: [], warnings: [] });
    expect(analyzeSections(assemble([A, A, B, A]), { beatTicks: TPQ, barTicks: 0, pickupTicks: 0, measures: 32 }).sections).toEqual([]);
    expect(analyzeSections(assemble([A, A, B, A]), { beatTicks: TPQ, barTicks: NaN, pickupTicks: 0, measures: 32 }).sections).toEqual([]);
    const noMeasures = analyzeSections(assemble([A, A, B, A]), { beatTicks: -1, barTicks: BAR, pickupTicks: 0, measures: NaN });
    expect(bars(noMeasures.sections)).toEqual([17, 25]);
  });
});

describe('bar fingerprints', () => {
  const notes: QNote[] = assemble([phrase(30, 2, 'medium')]);
  it('similarity is 1 for a bar against itself and symmetric', () => {
    const p = barPrints(notes, 2, BAR, TPQ);
    expect(barSimilarity(p[1], p[1], DEFAULT_SECTION_PARAMS.jaccardWeight)).toBe(1);
    expect(barSimilarity(p[1], p[2], 0.6)).toBeCloseTo(barSimilarity(p[2], p[1], 0.6), 12);
    expect(p[0].count).toBe(0);
    expect(p[1].count).toBe(10);
    expect(p[1].lh).toBeGreaterThan(36);
    expect(p[1].lh).toBeLessThan(60);
  });

  it('two empty bars are alike, an empty and a full bar are not', () => {
    const p = barPrints(notes, 4, BAR, TPQ);
    expect(barSimilarity(p[3], p[4], 0.6)).toBe(1);
    expect(barSimilarity(p[1], p[3], 0.6)).toBe(0);
  });

  it('a transposed line keeps its contour but not its pitch classes', () => {
    const line: QNote[] = assemble([[[60, 64, 67, 72].map((pitch, k) => ({ pitch, off: k * TPQ, dur: TPQ, staff: 1 }))]]);
    const up = line.map((n) => ({ ...n, pitch: n.pitch + 1 }));
    const a = barPrints(line, 1, BAR, TPQ)[1];
    const b = barPrints(up, 1, BAR, TPQ)[1];
    expect(barSimilarity(a, b, 1)).toBe(0);
    expect(barSimilarity(a, b, 0)).toBe(1);
  });
});
