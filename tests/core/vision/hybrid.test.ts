import { describe, expect, it } from 'vitest';
import type { DetectedNote } from '../../../src/core/contracts.ts';
import { hybridNotes } from '../../../src/core/vision/hybrid.ts';

const frame = 1 / 30;

function note(pitch: number, onset: number, offset: number, o: Partial<DetectedNote> = {}): DetectedNote {
  return { pitch, onset, offset, onsetSigma: 0.003, offsetSigma: 0.004, hand: 'R', handConfidence: 0.9, cluster: 1, confidence: 0.9, velocity: null, evidence: { bar: true, keys: true, audio: false }, flags: [], ...o };
}

describe('hybrid notes', () => {
  it('splits a classical note where two learned notes start inside it', () => {
    const c = [note(60, 1, 2, { flags: ['onset-from-keys', 'offset-from-keys'] }), note(64, 1, 2)];
    const m = [note(60, 0.99, 1.49, { hand: 'L', cluster: 0 }), note(60, 1.5, 2.01, { confidence: 0.7 }), note(64, 1.01, 1.99)];
    const r = hybridNotes(c, m, { frame, minConfidence: 0.5 });
    expect(r.split).toBe(1);
    expect(r.pieces).toBe(2);
    const p = r.notes.filter((n) => n.pitch === 60);
    expect(p.map((n) => [n.onset, n.offset])).toEqual([
      [1, 1.49],
      [1.5, 2],
    ]);
    expect(p.map((n) => [n.hand, n.cluster])).toEqual([
      ['R', 1],
      ['R', 1],
    ]);
    expect(p[0].flags).toEqual(['onset-from-keys']);
    expect(p[1].flags).toEqual(['restrike', 'offset-from-keys']);
    expect(p[1].confidence).toBe(0.7);
    expect(r.notes.filter((n) => n.pitch === 64)).toEqual([c[1]]);
  });

  it('cuts several times and keeps the learned offsets of the inner pieces', () => {
    const r = hybridNotes([note(60, 1, 2.5)], [note(60, 1, 1.4), note(60, 1.5, 1.9), note(60, 2, 2.5)], { frame });
    expect(r.notes.map((n) => [n.onset, n.offset])).toEqual([
      [1, 1.4],
      [1.5, 1.9],
      [2, 2.5],
    ]);
  });

  it('cuts only at confident learned onsets, and never at 60 fps', () => {
    const c = [note(60, 1, 2)];
    expect(hybridNotes(c, [note(60, 1, 1.5), note(60, 1.5, 2, { confidence: 0.8 })], { frame }).split).toBe(0);
    expect(hybridNotes(c, [note(60, 1, 1.5), note(60, 1.5, 2, { confidence: 0.95 })], { frame }).split).toBe(1);
    expect(hybridNotes(c, [note(60, 1, 1.5), note(60, 1.5, 2, { confidence: 0.95 })], { frame: 1 / 60 }).split).toBe(0);
  });

  it('between 0.85 and 0.92 cuts only next to classical re-strike evidence, from 0.92 up always', () => {
    const c = [note(60, 1, 2)];
    const m = (conf: number) => [note(60, 1, 1.5), note(60, 1.5, 2, { confidence: conf })];
    const none = new Map<number, number[]>();
    const near = new Map([[60, [1.49]]]);
    const far = new Map([[60, [1.2, 1.9]]]);
    expect(hybridNotes(c, m(0.88), { frame, corroboration: none }).split).toBe(0);
    expect(hybridNotes(c, m(0.88), { frame, corroboration: far }).split).toBe(0);
    expect(hybridNotes(c, m(0.88), { frame, corroboration: near }).split).toBe(1);
    expect(hybridNotes(c, m(0.95), { frame, corroboration: none }).split).toBe(1);
    expect(hybridNotes(c, m(0.80), { frame, corroboration: near }).split).toBe(0);
    expect(hybridNotes(c, m(0.88), { frame }).split).toBe(1);
    const keyOnly = [note(60, 1, 2, { evidence: { bar: false, keys: true, audio: false } })];
    expect(hybridNotes(keyOnly, m(0.88), { frame, corroboration: none }).split).toBe(1);
  });

  it('does not split off slivers at the edges', () => {
    const r = hybridNotes([note(60, 1, 2)], [note(60, 1, 1.03), note(60, 1.03, 1.98), note(60, 1.98, 2)], { frame });
    expect(r.split).toBe(0);
    expect(r.notes).toHaveLength(1);
  });

  it('adopts confident learned notes only when asked', () => {
    const c = [note(60, 1, 2)];
    const m = [note(60, 1, 2), note(72, 3, 3.5, { confidence: 0.95 }), note(74, 3, 3.5, { confidence: 0.6 }), note(60, 1.98, 2.5, { confidence: 0.99 })];
    expect(hybridNotes(c, m, { frame }).notes).toHaveLength(1);
    const r = hybridNotes(c, m, { frame, adoptConfidence: 0.9 });
    expect(r.adopted).toBe(1);
    expect(r.notes.map((n) => n.pitch)).toEqual([60, 72]);
  });
});
