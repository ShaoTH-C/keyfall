import { describe, expect, it } from 'vitest';
import type { DetectedNote } from '../../src/core/contracts.ts';
import { rng } from '../../tools/eval/degrade.ts';
import { comparePair, unmatchedSide } from '../../tools/eval/real.ts';

function detected(pitch: number, onset: number, hand: 'L' | 'R'): DetectedNote {
  return { pitch, onset, offset: onset + 0.3, onsetSigma: 0.003, offsetSigma: 0.005, hand, handConfidence: 1, cluster: hand === 'L' ? 0 : 1, confidence: 1, velocity: null, evidence: { bar: true, keys: true, audio: false }, flags: [] };
}

describe('comparePair', () => {
  const r = rng(11);
  const ref: DetectedNote[] = [];
  for (let i = 0; i < 1500; i++) {
    const p = 40 + Math.floor(r() * 45);
    ref.push(detected(p, 1 + i * 0.2 + r() * 0.05, p < 60 ? 'L' : 'R'));
  }
  const est = ref
    .filter((n) => n.onset < 100 || n.onset > 120)
    .map((n, i) => ({ ...n, onset: n.onset + 1.25 + (r() - 0.5) * 0.01, offset: n.offset + 1.25, hand: i % 50 === 0 ? (n.hand === 'L' ? 'R' : 'L') : n.hand }) as DetectedNote);

  it('aligns the uploads and locates the disagreement', () => {
    const p = comparePair('ref', 'est', ref, est, 29.97);
    expect(p.status).toBe('ok');
    expect(p.alignment?.b).toBeCloseTo(-1.25, 2);
    expect(p.alignment?.a).toBeCloseTo(1, 4);
    expect(p.precision).toBeGreaterThan(0.99);
    expect(p.recall).toBeLessThan(0.95);
    expect(p.handAgreement).toBeGreaterThan(0.95);
    expect(p.handAgreement).toBeLessThan(1);
    const worst = [...(p.unmatchedByTime ?? [])].sort((a, b) => b.ref - a.ref)[0];
    expect([100, 110]).toContain(worst.t0);
  });

  it('refuses to score lists that do not align', () => {
    const p = comparePair('ref', 'est', ref.slice(0, 10), est.slice(500, 510), 29.97);
    expect(p.status).toBe('error');
    expect(comparePair('ref', 'est', [], est, 29.97).status).toBe('error');
  });

  it('tells split/merge disagreement from missing notes', () => {
    const long = { ...detected(60, 5, 'R'), offset: 6 };
    const split = [{ ...detected(60, 5.002, 'R'), offset: 5.5 }, { ...detected(60, 5.5, 'R'), offset: 6, flags: ['restrike' as const] }];
    expect(unmatchedSide([split[1]], [long])).toEqual({ count: 1, insideOther: 1, flags: { restrike: 1 } });
    expect(unmatchedSide([detected(62, 5.5, 'R')], [long])).toEqual({ count: 1, insideOther: 0, flags: {} });
    const p = comparePair('ref', 'est', ref, est, 29.97);
    expect(p.unmatched?.ref.count).toBe(p.refNotes! - p.matched!);
    expect(p.unmatched?.ref.insideOther).toBe(0);
  });
});
