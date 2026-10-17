import { describe, expect, it } from 'vitest';
import type { DetectedNote, NoteFlag } from '../../src/core/contracts.ts';
import type { TruthNote } from '../../tools/eval/truth.ts';
import { evaluateVisionNotes, shiftByWindow, summarizeNotes } from '../../tools/eval/vision-eval.ts';

const truth = (pitch: number, onset: number, offset: number, hand: 'L' | 'R' = 'R'): TruthNote => ({ pitch, onset, offset, hand, velocity: 80, beat: 0, dur: 1, name: '' });

function det(pitch: number, onset: number, offset: number, o: { hand?: 'L' | 'R' | null; keys?: boolean; flags?: NoteFlag[] } = {}): DetectedNote {
  return {
    pitch, onset, offset, onsetSigma: 0.003, offsetSigma: 0.005, hand: o.hand === undefined ? 'R' : o.hand, handConfidence: 1, cluster: 0, confidence: 0.9, velocity: null,
    evidence: { bar: true, keys: o.keys ?? true, audio: false }, flags: o.flags ?? [],
  };
}

describe('evaluateVisionNotes', () => {
  const ref = [truth(60, 1.0, 1.48), truth(60, 1.5, 1.9), truth(64, 2.0, 2.05), truth(67, 3.0, 3.5, 'L')];
  const est = [
    det(60, 1.004, 1.47),
    det(60, 1.2, 1.25, { keys: false, flags: ['low-coverage'] }),
    det(67, 3.02, 3.5, { hand: null }),
    det(72, 4.0, 4.1, { keys: false }),
  ];
  const { report: r, pairs } = evaluateVisionNotes(ref, est, 30);

  it('scores matches, frame tolerance and hands', () => {
    expect(pairs.length).toBe(2);
    expect(r.f1).toBeCloseTo(0.5, 9);
    expect(r.f1Frame).toBeCloseTo(0.5, 9);
    expect(r.frameTolMs).toBeCloseTo(33.33, 2);
    expect(r.hand.coverage).toBe(0.5);
    expect(r.hand.agreement).toBe(1);
  });

  it('explains the unmatched notes', () => {
    expect(r.falsePositives).toMatchObject({ count: 2, barOnly: 2, keysOnly: 0, insideTrueNote: 1, flags: { 'low-coverage': 1 } });
    expect(r.misses).toEqual({ count: 2, repeated: 1, short: 1 });
    expect(r.repeated).toEqual({ count: 1, matched: 0, recall: 0 });
  });

  it('reports the global shift and the F1 once that shift is removed', () => {
    const late = ref.map((t) => det(t.pitch, t.onset + 0.3, t.offset + 0.3));
    const s = evaluateVisionNotes(ref, late, 30).report;
    expect(s.f1).toBe(0);
    expect(s.shift.estimated).toBeCloseTo(0.3, 6);
    expect(s.shift.f1Shifted).toBe(1);
  });

  it('locates a step in the timeline, as a false pause makes', () => {
    const long = Array.from({ length: 240 }, (_, i) => truth(48 + (i % 24), i * 0.25, i * 0.25 + 0.2));
    const cut = long.map((t) => det(t.pitch, t.onset < 30 ? t.onset : t.onset - 2, t.offset < 30 ? t.offset : t.offset - 2));
    const s = evaluateVisionNotes(long, cut, 30).report.shiftSteps;
    expect(s?.breakAt).toBe(32);
    expect(s?.step).toBeCloseTo(-2, 6);
    expect(s?.windows[0]).toEqual({ t0: 0, shift: 0, notes: 32 });
    expect(evaluateVisionNotes(long, long.map((t) => det(t.pitch, t.onset + 0.004, t.offset)), 30).report.shiftSteps?.breakAt).toBeNull();
    expect(shiftByWindow([], [])).toEqual([]);
  });

  it('summarises notes without truth', () => {
    const s = summarizeNotes(est);
    expect(s.notes).toBe(4);
    expect(s.hands).toEqual({ L: 0, R: 3, none: 1 });
    expect(s.pitchRange).toEqual([60, 72]);
    expect(s.chords).toEqual({ 1: 4 });
  });
});
