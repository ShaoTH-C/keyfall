import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { prf } from '../../tools/marks-eval/score.ts';
import { pieceOf, subsetOf } from '../../tools/marks-eval/subset.ts';
import { compareSummaries, summaryRow, type Summary } from '../../tools/marks-eval/summary.ts';

// score counts per composer as in ASAP
const COUNTS: Record<string, number> = { Bach: 59, Balakirev: 1, Beethoven: 55, Brahms: 1, Chopin: 33, Debussy: 2, Glinka: 1, Haydn: 10, Liszt: 17, Mozart: 6, Prokofiev: 1, Rachmaninoff: 4, Ravel: 4, Schubert: 14, Schumann: 9, Scriabin: 2 };
const ids = Object.entries(COUNTS).flatMap(([c, n]) => Array.from({ length: n }, (_, i) => `${c}/Works/${i + 1}`));
const variants = ['Beethoven/Works/3_no_repeat', 'Beethoven/Works/3_no_2_repeat', 'Haydn/Works/1_no_repeat', 'Schumann/Works/2_repeat'];

describe('subset', () => {
  const picked = subsetOf([...ids, ...variants]);

  it('takes 60 scores, every composer, one version of a piece', () => {
    expect(picked).toHaveLength(60);
    expect(new Set(picked.map((id) => id.split('/')[0]))).toEqual(new Set(Object.keys(COUNTS)));
    expect(new Set(picked.map(pieceOf)).size).toBe(60);
    expect(pieceOf('Beethoven/Works/3_no_2_repeat')).toBe('Beethoven/Works/3');
  });

  it('gives the large composers their share of what is left after one each', () => {
    const total = ids.length;
    const n = (c: string) => picked.filter((id) => id.startsWith(`${c}/`)).length;
    const share = (c: string) => 1 + (44 * (COUNTS[c] - 1)) / (total - 16);
    for (const c of ['Bach', 'Beethoven', 'Chopin', 'Liszt']) expect(Math.abs(n(c) - share(c))).toBeLessThan(1);
  });

  it('does not depend on the order of the list', () => {
    expect(subsetOf([...variants, ...ids].reverse())).toEqual(picked);
    expect(subsetOf(ids, 60, 7)).not.toEqual(subsetOf(ids));
  });

  const metadata = path.join(fileURLToPath(new URL('../../', import.meta.url)), '_scratch', 'marks-eval', 'asap', 'asap-dataset-master', 'metadata.csv');
  it.skipIf(!existsSync(metadata))('covers the 16 composers of the local ASAP copy', () => {
    const all = [...new Set(readFileSync(metadata, 'utf8').split('\n').slice(1).map((l) => l.split(',')[3]?.trim()).filter(Boolean).map((x) => path.posix.dirname(x)))];
    const sub = subsetOf(all);
    expect(sub).toHaveLength(60);
    expect(new Set(sub.map((id) => id.split('/')[0])).size).toBe(16);
  });
});

describe('summary', () => {
  const base = (rows: Summary['rows'], extra: Partial<Summary> = {}): Summary => ({ ranAt: 't', timing: 'midi', set: 'subset', staccatoSlurs: 'predicted', scores: 2, failed: 0, seconds: 1, sources: { 'a.ts': '1' }, pieces: ['x', 'y'], rows, ...extra });

  it('keeps counts and fractions, and undefined ratios as null', () => {
    expect(summaryRow('staccato', 'event', 'midi', 'full', prf(10, 0, 0))).toEqual({ family: 'staccato', level: 'event', mode: 'midi', set: 'full', truth: 10, predicted: 0, hits: 0, found: 0, P: null, R: 0, F1: 0 });
  });

  it('prints two runs side by side with the F1 change and says when they are not like for like', () => {
    const a = base([summaryRow('slurs', 'mark', 'midi', 'subset', prf(10, 10, 2)), summaryRow('staccato', 'event', 'midi', 'subset', prf(10, 5, 5))]);
    const b = base([summaryRow('slurs', 'mark', 'midi', 'subset', prf(10, 10, 4))], { sources: { 'a.ts': '2' } });
    const out = compareSummaries(a, b);
    expect(out).toContain('| slurs | mark | 20.0 | 20.0 | 20.0 | 40.0 | 40.0 | 40.0 | +20.0 | 10 -> 10 |');
    expect(out).toContain('| staccato | event | 100.0 | 50.0 | 66.7 | - | - | - |');
    expect(out).toContain('analyzer files changed: a.ts');
    expect(out).not.toContain('not like for like');
    expect(compareSummaries(a, base([], { pieces: ['x'], staccatoSlurs: 'none' }))).toContain('not like for like: staccato slurs, scores differ');
  });
});
