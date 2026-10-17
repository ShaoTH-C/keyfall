import { describe, expect, it } from 'vitest';
import { alignNotes, applyAlignment } from '../../tools/eval/align.ts';
import { rng } from '../../tools/eval/degrade.ts';
import { matchNotes, type EvalNote } from '../../tools/eval/metrics.ts';

function piece(seed: number, n: number, span: number): EvalNote[] {
  const r = rng(seed);
  const out: EvalNote[] = [];
  for (let i = 0; i < n; i++) {
    const onset = Math.round((r() * span) / 0.125) * 0.125;
    out.push({ pitch: 40 + Math.floor(r() * 40), onset, offset: onset + 0.1 + r() * 0.5 });
  }
  return out.sort((a, b) => a.onset - b.onset);
}

describe('alignNotes', () => {
  const ref = piece(1, 2500, 300);
  const r = rng(7);
  const a = 1.0004;
  const b = -2.37;
  const est = ref
    .filter(() => r() > 0.05)
    .map((n) => {
      const j = (r() - 0.5) * 0.012;
      return { ...n, onset: (n.onset - b) / a + j, offset: (n.offset - b) / a + j };
    })
    .concat(piece(3, 60, 300));

  it('recovers offset and rate from noisy, incomplete lists', () => {
    const al = alignNotes(ref, est);
    expect(al.a).toBeCloseTo(a, 4);
    expect(al.b).toBeCloseTo(b, 2);
    expect(al.pairs).toBeGreaterThan(2000);
    expect(al.residualMs.median).toBeLessThan(5);
    const m = matchNotes(ref, applyAlignment(est, al));
    expect(m.recall).toBeGreaterThan(0.93);
  });

  it('finds little agreement between unrelated lists', () => {
    const other = piece(99, 2500, 300);
    const al = alignNotes(ref, other);
    expect(al.support).toBeLessThan(0.3);
    expect(matchNotes(ref, applyAlignment(other, al)).f1).toBeLessThan(0.3);
  });
});
