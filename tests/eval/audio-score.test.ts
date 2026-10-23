import { describe, expect, it } from 'vitest';
import type { NoteInput } from '../../src/core/contracts.ts';
import { estimateAvOffset, restrikeBenchmark, restrikeLabels, scoreAudio, transcriptionParity } from '../../tools/eval/audio-score.ts';
import { rng } from '../../tools/eval/degrade.ts';
import { note } from './helpers.ts';

const heard = (pitch: number, onset: number, offset = onset + 0.2, velocity = 64): NoteInput => ({ pitch, onset, offset, velocity, hand: null });

describe('A/V offset', () => {
  const r = rng(5);
  const vision = Array.from({ length: 400 }, (_, i) => note(40 + Math.floor(r() * 40), 0.5 + i * 0.25 + r() * 0.05));

  it('finds the lag of the sound behind the picture through jitter, misses and extra notes', () => {
    const sound = vision.filter((_, i) => i % 9 !== 0).map((n) => heard(n.pitch, n.onset + 0.075 + (r() - 0.5) * 0.01));
    for (let i = 0; i < 40; i++) sound.push(heard(30 + Math.floor(r() * 60), r() * 100));
    const o = estimateAvOffset(vision, sound);
    expect(o.seconds).toBeCloseTo(0.075, 2);
    expect(o.pairs).toBeGreaterThan(300);
  });

  it('reads a sound ahead of the picture as negative and nothing to pair as zero', () => {
    expect(estimateAvOffset(vision, vision.map((n) => heard(n.pitch, n.onset - 0.04))).seconds).toBeCloseTo(-0.04, 6);
    expect(estimateAvOffset(vision, [heard(100, 3)])).toEqual({ seconds: 0, pairs: 0 });
  });
});

describe('scoreAudio', () => {
  const truth = [note(60, 1, 1.5), note(60, 1.5, 2), note(64, 1, 2), note(67, 2.5, 3)];

  it('scores at the offset it is given and reports the estimate beside it', () => {
    const sound = truth.map((n) => heard(n.pitch, n.onset + 0.06, n.offset + 0.06));
    const atZero = scoreAudio(truth, sound, 0);
    expect(atZero.f1).toBe(0);
    expect(atZero.estimatedOffsetMs).toBeCloseTo(60, 6);
    const own = scoreAudio(truth, sound);
    expect(own.appliedOffsetMs).toBeCloseTo(60, 6);
    expect(own.f1).toBe(1);
    expect(own.repeated).toEqual({ count: 1, matched: 1, recall: 1 });
  });

  it('counts a re-strike the sound merged as a missed repeat', () => {
    const s = scoreAudio(truth, [heard(60, 1, 2), heard(64, 1, 2), heard(67, 2.5, 3)], 0);
    expect(s.repeated).toEqual({ count: 1, matched: 0, recall: 0 });
    expect(s.recall).toBe(0.75);
    expect(s.precision).toBe(1);
  });
});

describe('re-strike labels and benchmark', () => {
  const ref = [note(60, 1, 1.5), note(60, 1.5, 2), note(62, 3, 4), note(64, 3.05, 3.3), note(64, 3.5, 3.7), note(65, 3.95, 4.2), note(67, 5, 5.1), note(67, 5.12, 5.3)];
  const est = [note(60, 1.01, 2), note(62, 3.0, 4.0), note(64, 3.05, 3.3), note(64, 3.5, 3.7), note(65, 3.95, 4.2), note(67, 5, 5.1), note(67, 5.12, 5.3)];
  const labels = restrikeLabels(ref, est);

  it('labels merged re-strikes and onsets inside notes both uploads hold', () => {
    expect(labels.positives.map((l) => [l.t, l.pitch])).toEqual([[1.5, 60]]);
    expect(labels.positives[0].cover).toEqual({ onset: 1.01, offset: 2 });
    expect(labels.negatives.map((l) => [l.t, l.pitch])).toEqual([[3.5, 62]]);
  });

  it('counts heard re-strikes and false onsets after the offset', () => {
    const sound = [heard(60, 1.08), heard(60, 1.57), heard(62, 3.07), heard(62, 3.6)];
    const b = restrikeBenchmark(labels, sound, 0.07);
    expect(b).toMatchObject({ positives: 1, hits: 1, recall: 1, negatives: 1, falseAlarms: 1, falseAlarmRate: 1, offsetMs: 70 });
    expect(restrikeBenchmark(labels, sound, 0).hits).toBe(0);
    expect(restrikeBenchmark(labels, [heard(62, 3.07)], 0.07)).toMatchObject({ hits: 0, falseAlarms: 0 });
  });
});

describe('transcriptionParity', () => {
  it('measures how far two engines drift apart', () => {
    const a = [heard(60, 1, 1.5, 70), heard(64, 2, 2.5, 80), heard(67, 3, 3.5, 90)];
    expect(transcriptionParity(a, a)).toMatchObject({ f1: 1, matched: 3, onsetMaxMs: 0, velocityEqual: 1 });
    const b = [heard(60, 1.001, 1.5, 70), heard(64, 2, 2.5, 81)];
    const p = transcriptionParity(a, b);
    expect(p.f1).toBeCloseTo(0.8, 6);
    expect(p.onsetMaxMs).toBeCloseTo(1, 6);
    expect(p.velocityEqual).toBe(0.5);
  });
});
