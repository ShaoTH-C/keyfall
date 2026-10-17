import { describe, expect, it } from 'vitest';
import { TPQ } from '../../src/core/contracts.ts';
import type { QNote, ScoreResult, ScoreSummary } from '../../src/core/contracts.ts';
import { evaluateScore, fittedTempo, localTempoRange, mainTempo, tempoClass } from '../../tools/eval/score-eval.ts';
import { parsePiece, type PieceTruth } from '../../tools/eval/truth.ts';

const truth: PieceTruth = parsePiece({
  score: { tempo: 120, time: '3/4', key: 'D', fifths: 2, pickup_quarters: '1', measures: 2 },
  notes: [
    { pitch: 67, hand: 'R', beat: '-1', dur: '1', name: 'G4', onset: 0, offset: 0.45 },
    { pitch: 66, hand: 'R', beat: '0', dur: '1', name: 'F#4', onset: 0.5, offset: 0.95 },
    { pitch: 50, hand: 'L', beat: '0', dur: '3', name: 'D3', onset: 0.5, offset: 1.95 },
    { pitch: 69, hand: 'R', beat: '1', dur: '1/2', name: 'A4', onset: 1.0, offset: 1.2 },
    { pitch: 71, hand: 'R', beat: '3/2', dur: '3/2', name: 'B4', onset: 1.25, offset: 1.95 },
    { pitch: 74, hand: 'R', beat: '3', dur: '3', name: 'D5', onset: 2.0, offset: 3.4 },
  ],
});

const STEP: Record<string, QNote['spelling']['step']> = { C: 'C', D: 'D', E: 'E', F: 'F', G: 'G', A: 'A', B: 'B' };

function perfect(order: number[]): ScoreResult {
  const notes: QNote[] = order.map((ti, id) => {
    const t = truth.notes[ti];
    return {
      id,
      pitch: t.pitch,
      start: Math.round(t.beat * TPQ),
      end: Math.round((t.beat + t.dur) * TPQ),
      staff: t.hand === 'R' ? 1 : 2,
      voice: 1,
      velocity: 64,
      spelling: { step: STEP[t.name[0]], alter: t.name.includes('#') ? 1 : 0, octave: Number(t.name.at(-1)) },
    };
  });
  const summary: ScoreSummary = { tempo: 120, timeSignature: [3, 4], keyFifths: 2, mode: 'major', pickupQuarters: 1, measures: 3, notes: notes.length, regime: 'quantised', quantizeErrorMs: 0 };
  return {
    model: { title: 't', timeSignature: [3, 4], pickupTicks: TPQ, measures: 3, tempos: [{ tick: -TPQ, bpm: 120 }], keys: [{ tick: 0, fifths: 2, mode: 'major' }], notes, clefs: [], ottavas: [] },
    musicxml: '',
    midi: new Uint8Array(),
    midiRaw: new Uint8Array(),
    summary,
    alternatives: [],
    warnings: [],
  };
}

describe('evaluateScore', () => {
  const order = [5, 3, 0, 1, 4, 2];

  it('gives full marks to the true score, through any input order', () => {
    const e = evaluateScore(perfect(order), order, truth);
    expect(e.allOk).toBe(true);
    expect(e.pickup.ok).toBe(true);
    expect(e.measures).toEqual({ est: 3, truth: 3, ok: true });
    const n = e.notes;
    expect(n.scored).toBe(6);
    for (const k of ['positionOk', 'inBarOk', 'onsetOk', 'durationOk', 'staffOk', 'spellingOk'] as const) expect(n[k]).toBe(6);
    expect(n.ioiOk).toBe(n.ioiTotal);
    expect(n.ioiScale).toBe(1);
  });

  it('separates bar errors from in-bar errors and counts unpaired notes as missing', () => {
    const r = perfect(order);
    const d5 = r.model.notes.find((q) => q.pitch === 74) as QNote;
    d5.start += 3 * TPQ;
    d5.end += 3 * TPQ;
    const a4 = r.model.notes.find((q) => q.pitch === 69) as QNote;
    a4.end += TPQ / 2;
    const map = [...order];
    map[order.indexOf(0)] = -1;
    const e = evaluateScore(r, map, truth);
    expect(e.notes.scored).toBe(5);
    expect(e.notes.inBarOk).toBe(5);
    expect(e.notes.positionOk).toBe(4);
    expect(e.notes.durationOk).toBe(4);
  });

  it('reads a doubled beat level as x2 and still matches rhythm at that scale', () => {
    const r = perfect(order);
    for (const q of r.model.notes) {
      q.start *= 2;
      q.end *= 2;
    }
    r.summary = { ...r.summary, tempo: 240, timeSignature: [6, 4], pickupQuarters: 2 };
    const e = evaluateScore(r, order, truth);
    expect(e.tempo.cls).toBe('x2');
    expect(e.tempo.okModulo2).toBe(true);
    expect(e.allOk).toBe(false);
    expect(e.notes.ioiScale).toBe(0.5);
    expect(e.notes.ioiOk).toBe(e.notes.ioiTotal);
  });
});

describe('mainTempo', () => {
  it('takes the tempo that holds most notes, not the first one', () => {
    const r = perfect([0, 1, 2, 3, 4, 5]);
    r.model.tempos = [
      { tick: -TPQ, bpm: 104 },
      { tick: 0, bpm: 120 },
    ];
    expect(mainTempo(r)).toBe(120);
    expect(evaluateScore(r, [0, 1, 2, 3, 4, 5], truth).tempo.mainCls).toBe('exact');
  });
});

describe('tempo helpers', () => {
  it('classifies ratios', () => {
    expect(tempoClass(81, 80).cls).toBe('exact');
    expect(tempoClass(160, 80).cls).toBe('x2');
    expect(tempoClass(40.5, 80).cls).toBe('/2');
    expect(tempoClass(120, 80).cls).toBe('x1.5');
    expect(tempoClass(90, 80).cls).toBe('other');
  });

  it('fits the tempo from onsets and beats', () => {
    expect(fittedTempo(truth.notes)).toBeCloseTo(120, 6);
  });

  it('measures how far the composed tempo wanders', () => {
    const steady = Array.from({ length: 64 }, (_, i) => ({ ...truth.notes[1], beat: i / 2, onset: i * 0.25 }));
    const [lo, hi] = localTempoRange(steady);
    expect(lo).toBeCloseTo(120, 9);
    expect(hi).toBeCloseTo(120, 9);
    // same warp as compose.py --tempo-drift
    const warped = steady.map((n) => ({ ...n, onset: n.beat * 0.5 * (1 + 0.025 * Math.sin((2 * Math.PI * n.beat) / 16)) }));
    const [wlo, whi] = localTempoRange(warped);
    expect(whi / wlo).toBeGreaterThan(1.3);
    expect(localTempoRange([truth.notes[0]])).toEqual([NaN, NaN]);
  });
});
