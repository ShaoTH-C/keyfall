import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { TPQ } from '../../../../src/core/contracts.ts';
import type { VisionResult } from '../../../../src/core/contracts.ts';
import { prepareScore, renderDraft } from '../../../../src/core/notation/index.ts';
import { analyzeSections, sectionBar } from '../../../../src/core/notation/sections/index.ts';
import { composedPieces, loadPiece } from './pieces.ts';

const pieces = composedPieces();

describe.skipIf(!pieces.length)('composed pieces', () => {
  it('16-bar pieces get at most one letter, in bars 5..12', () => {
    for (const p of pieces) {
      const { notes, grid } = loadPiece(p.file);
      const r = analyzeSections(notes, grid);
      expect(r.sections.length, p.name).toBeLessThanOrEqual(1);
      for (const s of r.sections) {
        const bar = sectionBar(s, grid.barTicks);
        expect(bar, p.name).toBeGreaterThanOrEqual(5);
        expect(bar, p.name).toBeLessThanOrEqual(12);
      }
    }
  });
});

const real = `${fileURLToPath(new URL('../../../eval/.cache/vision/real/', import.meta.url))}bili-BV1zvcXzAEqe.json`;

describe.skipIf(!existsSync(real))('real target through prepareScore + renderDraft', () => {
  it('a pop arrangement of 110 bars gets 2..8 letters, 8 bars apart, inside bars 5..106', () => {
    const notes = (JSON.parse(readFileSync(real, 'utf8')) as { result: VisionResult }).result.notes;
    const draft = prepareScore({ notes }, { title: 'Blue, Summertime Blue.' });
    const model = renderDraft(draft).model;
    const [num, den] = model.timeSignature;
    const grid = { beatTicks: draft.rhythm.beatTicks, barTicks: (num * 4 * TPQ) / den, pickupTicks: model.pickupTicks, measures: model.measures };
    const full = model.measures - (model.pickupTicks > 0 ? 1 : 0);
    const r = analyzeSections(model.notes, grid);
    const bars = r.sections.map((s) => sectionBar(s, grid.barTicks));
    expect(bars.length).toBeGreaterThanOrEqual(2);
    expect(bars.length).toBeLessThanOrEqual(8);
    expect(r.sections.map((s) => s.label)).toEqual(bars.map((_, i) => String.fromCharCode(65 + i)));
    for (let i = 0; i < bars.length; i++) {
      expect(bars[i]).toBeGreaterThan(4);
      expect(bars[i]).toBeLessThanOrEqual(full - 4);
      if (i) expect(bars[i] - bars[i - 1]).toBeGreaterThanOrEqual(8);
    }
  });
});
