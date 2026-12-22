import { describe, expect, it } from 'vitest';
import { analyzeHarmony } from '../../../../src/core/notation/harmony/index.ts';
import { battery } from './battery.ts';
import type { Case } from './battery.ts';
import { composedPieces } from './corpus.ts';
import { accuracy } from './gen.ts';

function measure(cases: Case[]) {
  let total = 0;
  const sum = { exact: 0, rootKind: 0, root: 0 };
  const family = new Map<string, { total: number; hit: number }>();
  for (const c of cases) {
    const a = accuracy(analyzeHarmony(c.notes, c.ctx, c.key).symbols, c.truth);
    const len = c.truth.reduce((s, t) => s + t.end - t.start, 0);
    total += len;
    sum.exact += a.exact * len;
    sum.rootKind += a.rootKind * len;
    sum.root += a.root * len;
    const f = family.get(c.name.split(' ')[0]) ?? { total: 0, hit: 0 };
    f.total += len;
    f.hit += a.rootKind * len;
    family.set(c.name.split(' ')[0], f);
  }
  return {
    exact: sum.exact / total,
    rootKind: sum.rootKind / total,
    root: sum.root / total,
    family: [...family].map(([name, f]) => [name, f.hit / f.total] as const),
  };
}

describe('accuracy on generated progressions (12 progressions, 8 keys, 6 textures, 4/4 3/4 6/8)', () => {
  const r = measure(battery());

  // measured 0.957, 0.957 and 0.991
  it('gets root and kind right at least 90% of the time, with the slash bass too, and the root 95%', () => {
    expect(r.rootKind).toBeGreaterThanOrEqual(0.9);
    expect(r.exact).toBeGreaterThanOrEqual(0.9);
    expect(r.root).toBeGreaterThanOrEqual(0.95);
  });

  it('gets at least 75% in every progression', () => {
    expect(r.family.filter(([, v]) => v < 0.75)).toEqual([]);
  });
});

const corpus = composedPieces().filter((c) => c.truth.length > 0);

describe.skipIf(!corpus.length)('accuracy on compose.py pieces (tests/media/corpus*, truth from how compose.py builds them)', () => {
  it('gets root and kind right at least 90% of the time', () => {
    expect(measure(corpus).rootKind).toBeGreaterThanOrEqual(0.9);
  });
});
