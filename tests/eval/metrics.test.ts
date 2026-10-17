import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { estimateShift, evaluateNotes, matchNotes, matchPairs, perKey, pitchConfusions, repeatedNotes, repeatedRecall, round4, type EvalNote } from '../../tools/eval/metrics.ts';
import { note } from './helpers.ts';

interface MirCase {
  name: string;
  ref: [number, number, number][];
  est: [number, number, number][];
  onset: { precision: number; recall: number; f1: number; matched: number };
  offset: { precision: number; recall: number; f1: number; matched: number };
}

const mir = JSON.parse(fs.readFileSync(new URL('./fixtures/mir_eval.json', import.meta.url), 'utf8')) as { mir_eval: string; cases: MirCase[] };
const toNotes = (xs: [number, number, number][]): EvalNote[] => xs.map(([onset, offset, pitch]) => ({ pitch, onset, offset }));

describe('matchNotes against mir_eval 0.8.2 (tools/eval/mir_eval_check.py)', () => {
  it.each(mir.cases.map((c) => [c.name, c] as const))('%s', (_n, c) => {
    const m = matchNotes(toNotes(c.ref), toNotes(c.est));
    expect(m.matched).toBe(c.onset.matched);
    expect(m.precision).toBeCloseTo(c.onset.precision, 12);
    expect(m.recall).toBeCloseTo(c.onset.recall, 12);
    expect(m.f1).toBeCloseTo(c.onset.f1, 12);
    expect(m.offsetMatched).toBe(c.offset.matched);
    expect(m.f1WithOffset).toBeCloseTo(c.offset.f1, 12);
  });
});

describe('matching', () => {
  it('finds the maximum matching where greedy nearest-first would not', () => {
    const ref = [note(60, 0.0), note(60, 0.04)];
    const est = [note(60, 0.05), note(60, 0.09)];
    expect(matchPairs(ref, est).length).toBe(2);
  });

  it('accepts exactly 50 ms despite float error', () => {
    expect(matchNotes([note(60, 0.1)], [note(60, 0.15)]).matched).toBe(1);
    expect(matchNotes([note(60, 1.0)], [note(60, 1.0502)]).matched).toBe(0);
  });

  it('rounds distance halves to even like np.around', () => {
    expect(round4(0.05005)).toBe(0.05);
    expect(round4(0.05015)).toBe(0.0502);
    expect(round4(0.00125)).toBe(0.0012);
    expect(round4(0.0333333)).toBe(0.0333);
    expect(matchNotes([note(60, 0)], [note(60, 0.05005)]).matched).toBe(1);
  });

  it('never matches different pitches', () => {
    const m = matchNotes([note(60, 1)], [note(61, 1)]);
    expect(m.matched).toBe(0);
    expect(m.f1).toBe(0);
  });

  it('handles empty lists', () => {
    expect(matchNotes([], []).f1).toBe(0);
    const m = matchNotes([note(60, 1)], []);
    expect(m.recall).toBe(0);
    expect(m.precision).toBe(0);
    expect(Number.isNaN(m.onsetErrMedianMs)).toBe(true);
  });

  it('reports bias, hands and octave errors', () => {
    const ref = [note(60, 1, 1.5, 'L'), note(64, 2, 2.5, 'R'), note(67, 3, 3.5, 'R'), note(72, 4, 4.5, 'R')];
    const est = [note(60, 1.01, 1.5, 'L'), note(64, 2.01, 2.5, 'L'), note(67, 3.01, 3.5, 'R'), note(84, 4.0, 4.5, 'R')];
    const m = matchNotes(ref, est);
    expect(m.matched).toBe(3);
    expect(m.onsetBiasMs).toBeCloseTo(10, 6);
    expect(m.handAgreement).toBeCloseTo(2 / 3, 9);
    expect(m.handCompared).toBe(3);
    expect(m.octaveErrors).toBe(1);
  });

  it('removes a global shift when asked', () => {
    const ref = [60, 62, 64, 65, 67].map((p, i) => note(p, i * 0.5));
    const est = ref.map((n) => ({ ...n, onset: n.onset + 0.3, offset: n.offset + 0.3 }));
    expect(matchNotes(ref, est).matched).toBe(0);
    const m = matchNotes(ref, est, { alignShift: true });
    expect(m.matched).toBe(5);
    expect(m.timeShift).toBeCloseTo(0.3, 6);
    expect(estimateShift(ref, est)).toBeCloseTo(0.3, 6);
  });
});

describe('diagnostics', () => {
  it('finds re-strikes and their recall', () => {
    const ref = [note(60, 0, 0.48), note(60, 0.5, 0.98), note(60, 2.0, 2.4), note(62, 0.5, 1.0)];
    expect(repeatedNotes(ref)).toEqual([1]);
    const r = repeatedRecall(ref, [[0, 0]]);
    expect(r).toEqual({ count: 1, matched: 0, recall: 0 });
  });

  it('pairs wrong-pitch notes one to one and ranks keys', () => {
    const ref = [note(61, 1), note(61, 2), note(66, 3), note(70, 4)];
    const est = [note(62, 1.01), note(62, 2.0), note(66, 3.0), note(58, 4.0)];
    const ev = evaluateNotes(ref, est);
    expect(ev.confusions).toEqual([
      { ref: 61, est: 62, count: 2 },
      { ref: 70, est: 58, count: 1 },
    ]);
    expect(pitchConfusions(ref, est, ev.pairs)).toEqual(ev.confusions);
    const keys = perKey(ref, est, ev.pairs);
    expect(keys[0].pitch).toBe(61);
    expect(keys.find((k) => k.pitch === 66)).toEqual({ pitch: 66, ref: 1, est: 1, matched: 1 });
  });
});
