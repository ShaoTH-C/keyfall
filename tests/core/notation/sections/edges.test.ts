import { describe, expect, it } from 'vitest';
import { TPQ } from '../../../../src/core/contracts.ts';
import type { QNote, Section } from '../../../../src/core/contracts.ts';
import { analyzeSectionStructure, analyzeSections, sectionBar } from '../../../../src/core/notation/sections/index.ts';
import { BAR, GRID, assemble, barsOf, phrase, rng } from './gen.ts';
import type { Block } from './gen.ts';

const bars = (s: Section[]) => s.map((x) => sectionBar(x, BAR));
const rest = (n: number): Block => Array.from({ length: n }, () => []);
const one = (pitch: number, start: number): QNote => ({ id: 0, pitch, start, end: start + TPQ, staff: 1, voice: 1, velocity: 80, spelling: { step: 'C', alter: 0, octave: 4 } });

const A = phrase(1, 8, 'medium');
const B = phrase(2, 8, 'medium');

describe('tiny and odd input', () => {
  it('one note, a 2-bar piece, a 15-bar piece: nothing', () => {
    expect(analyzeSections([one(60, 0)], GRID(1))).toEqual({ sections: [], warnings: [] });
    expect(analyzeSections([one(60, 0)], GRID(40))).toEqual({ sections: [], warnings: [] });
    expect(analyzeSections(assemble([phrase(3, 2, 'dense')]), GRID(2)).sections).toEqual([]);
    expect(analyzeSections(assemble([phrase(4, 15, 'dense')]), GRID(15)).sections).toEqual([]);
    expect(analyzeSections(assemble([A, A]), GRID(16)).sections).toEqual([]);
  });

  it('block chords on every beat, four notes to a tick, still carry the form', () => {
    const chords = (block: Block): Block => block.map((bar) => bar.map((n) => ({ ...n, off: Math.floor(n.off / TPQ) * TPQ, dur: TPQ })));
    const C = chords(phrase(24, 8, 'dense'));
    const D = chords(phrase(25, 8, 'dense'));
    const r = analyzeSections(assemble([C, C, D, C]), GRID(32));
    expect(bars(r.sections)).toEqual([17, 25]);
  });

  it('notes with NaN or negative ticks are ignored', () => {
    const notes = assemble([A, A, B, A]);
    const junk: QNote[] = [
      { ...one(60, NaN) },
      { ...one(NaN, 5 * BAR) },
      { ...one(60, -3 * BAR) },
      { ...one(60, 17 * BAR), end: Infinity },
      { ...one(60, 200 * BAR), start: -Infinity },
    ];
    const r = analyzeSectionStructure([...notes, ...junk], GRID(32));
    expect(bars(r.sections)).toEqual([17, 25]);
    expect(r.bars).toBe(32);
  });

  it('leaves the notes as they were', () => {
    const notes = assemble([A, A, B, A]);
    const copy = JSON.stringify(notes);
    analyzeSections(notes, GRID(32));
    expect(JSON.stringify(notes)).toBe(copy);
  });
});

describe('bar counting', () => {
  it('a pickup of more than a bar is the engraver\'s two pickup bars, not one', () => {
    const notes = assemble([A, A, B, A], [{ pitch: 67, start: -1.5 * BAR, end: -BAR, staff: 1 }, { pitch: 64, start: -BAR, end: 0, staff: 1 }]);
    const r = analyzeSectionStructure(notes, GRID(34, 1.5 * BAR));
    expect(r.bars).toBe(32);
    expect(r.sections).toEqual([
      { tick: 16 * BAR, label: 'A' },
      { tick: 24 * BAR, label: 'B' },
    ]);
  });

  it('trailing empty bars stop counting past the edge margin, so an absurd measures value costs nothing', () => {
    const notes = assemble([A, A, B, A]);
    expect(analyzeSectionStructure(notes, GRID(52)).bars).toBe(36);
    const t = performance.now();
    const r = analyzeSectionStructure(notes, GRID(1e7));
    expect(performance.now() - t).toBeLessThan(200);
    expect(r.bars).toBe(36);
    expect(bars(r.sections)).toEqual([17, 25]);
  });

  it('notes past the declared measures extend the piece', () => {
    expect(analyzeSectionStructure(assemble([A, A, B, A]), GRID(20)).bars).toBe(32);
  });
});

describe('bars of rest', () => {
  it('a bar of rest closing each verse does not hide the next verse', () => {
    const verse = [...phrase(5, 15, 'medium'), ...rest(1)];
    const r = analyzeSections(assemble([verse, verse, verse]), GRID(48));
    expect(bars(r.sections)).toEqual([17, 33]);
  });

  it('a repeat, a bar of rest, then new material: the letter goes on the first sounding bar', () => {
    const verse = phrase(6, 16, 'medium');
    const r = analyzeSectionStructure(assemble([verse, verse, rest(1), phrase(7, 15, 'medium')]), GRID(48));
    expect(bars(r.sections)).toEqual([17, 34]);
    expect(r.candidates.find((c) => c.bar === 34)?.cue).toBe('departure');
  });

  it('a bar of rest inside a repeated phrase is part of it', () => {
    const half = phrase(8, 7, 'medium');
    const phraseWithGap = [...half, ...rest(1), ...phrase(9, 8, 'medium')];
    const r = analyzeSections(assemble([phraseWithGap, phraseWithGap, phrase(10, 16, 'dense')]), GRID(48));
    expect(bars(r.sections)).toEqual([17, 33]);
  });

  it('a long silence in the middle: the letter goes where the music resumes, none on the rest', () => {
    const r = analyzeSections(assemble([phrase(11, 16, 'medium'), rest(8), phrase(12, 16, 'medium')]), GRID(40));
    expect(bars(r.sections)).toEqual([25]);
  });
});

describe('departure after a varied repeat', () => {
  it('one mismatching bar inside a continuing match is not a departure', () => {
    const V = phrase(13, 8, 'medium');
    const X = phrase(14, 8, 'medium');
    const X1 = [phrase(15, 1, 'dense')[0], ...X.slice(1)];
    const r = analyzeSectionStructure(assemble([V, X, V, X1]), GRID(32));
    expect(r.candidates.filter((c) => c.cue === 'departure')).toEqual([]);
    expect(bars(r.sections)).toEqual([17]);
  });

  it('two foreign bars after a repeat are a departure', () => {
    const V = phrase(16, 8, 'medium');
    const X = phrase(17, 8, 'medium');
    const Y = phrase(18, 8, 'dense');
    const r = analyzeSectionStructure(assemble([V, X, V, Y]), GRID(32));
    expect(r.candidates.find((c) => c.bar === 25)?.cue).toBe('departure');
    expect(bars(r.sections)).toEqual([17, 25]);
  });
});

describe('cost', () => {
  it('300 bars of blocks run in well under a second', () => {
    const r = rng(9);
    const pool = [phrase(20, 8, 'sparse'), phrase(21, 8, 'medium'), phrase(22, 8, 'thick'), phrase(23, 4, 'dense')];
    const blocks: Block[] = [];
    while (barsOf(blocks) < 300) blocks.push(pool[Math.floor(r() * pool.length)]);
    const notes = assemble(blocks);
    expect(notes.length).toBeGreaterThan(3000);
    const t = performance.now();
    const s = analyzeSections(notes, GRID(barsOf(blocks)));
    expect(performance.now() - t).toBeLessThan(500);
    expect(s.sections.length).toBeLessThanOrEqual(8);
  });
});
