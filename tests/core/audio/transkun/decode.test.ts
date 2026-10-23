import { describe, expect, it } from 'vitest';
import { MelFrontEnd } from '../../../../src/core/audio/transkun/frontend.ts';
import { decodeIntervals, type Interval } from '../../../../src/core/audio/transkun/viterbi.ts';
import { f32, fixtureTables, json } from './fixtures.ts';

type Want = Record<string, Interval[]>;

function expectIntervals(got: Interval[][], want: Want) {
  const mismatched = got.map((iv, k) => (JSON.stringify(iv) === JSON.stringify(want[k] ?? []) ? -1 : k)).filter((k) => k >= 0);
  expect(mismatched).toEqual([]);
}

describe('transkun front end', () => {
  it('matches ref3b within 1e-4', () => {
    const fe = new MelFrontEnd(fixtureTables());
    const audio = f32('ref3b_audio.f32');
    const ref = f32('ref3b_features.f32');
    expect(fe.frames(audio.length)).toBe(66);
    const got = fe.compute(audio);
    expect(got.length).toBe(ref.length);
    let max = 0;
    for (let i = 0; i < ref.length; i++) max = Math.max(max, Math.abs(got[i] - ref[i]));
    console.log(`front end vs ref3b: max abs error ${max.toExponential(2)}`);
    expect(max).toBeLessThanOrEqual(1e-4);
  });
});

describe('transkun semi-CRF decode', () => {
  it('gives ref3c intervals from the real S', () => {
    const got = decodeIntervals(f32('ref3c_S.f32'), 66, 90);
    expectIntervals(got, json('ref3c_intervals.json'));
    expect(got.flat().length).toBeGreaterThan(0);
  });

  it('gives the hand-built S its known intervals', () => {
    expectIntervals(decodeIntervals(f32('ref3c_syn_S.f32'), 6, 90), json('ref3c_syn_intervals.json'));
  });

  it('resumes each track at its forced start', () => {
    const fx = json<{ forcedStartPos: number[]; intervals: Want }>('ref3c_forced_intervals.json');
    expectIntervals(decodeIntervals(f32('ref3c_syn_S.f32'), 6, 90, fx.forcedStartPos), fx.intervals);
  });
});
