import { describe, expect, it } from 'vitest';
import { resample } from '../../../src/core/audio/resample.ts';

const sine = (hz: number, rate: number, seconds: number, phase = 0) =>
  Float32Array.from({ length: Math.round(rate * seconds) }, (_, i) => Math.sin(2 * Math.PI * hz * (i / rate) + phase));

function maxError(y: Float32Array, want: Float32Array, from: number, to: number): number {
  let m = 0;
  for (let i = from; i < to; i++) m = Math.max(m, Math.abs(y[i] - want[i]));
  return m;
}

describe('resample', () => {
  it('returns the input when the rates match', () => {
    const x = sine(440, 44100, 0.1);
    expect(resample(x, 44100, 44100)).toBe(x);
  });

  it.each([
    [48000, 1000],
    [48000, 7900],
    [32000, 3000],
    [22050, 5000],
    [96000, 440],
  ])('takes a %i Hz recording of %i Hz to 44.1 kHz without shifting it', (from, hz) => {
    const y = resample(sine(hz, from, 1, 0.3), from, 44100);
    expect(y.length).toBe(44100);
    const want = sine(hz, 44100, 1, 0.3);
    expect(maxError(y, want, 2000, 42000)).toBeLessThan(2e-3);
  });

  it('removes what the new rate cannot carry', () => {
    const y = resample(sine(23000, 48000, 1), 48000, 44100);
    expect(maxError(y, new Float32Array(y.length), 2000, 42000)).toBeLessThan(1e-3);
  });

  it('handles a rate without a small ratio', () => {
    const y = resample(sine(1000, 44099, 1), 44099, 44100);
    expect(Math.abs(y.length - 44100)).toBeLessThanOrEqual(1);
    expect(maxError(y, sine(1000, 44100, 1), 2000, 42000)).toBeLessThan(2e-3);
  });
});
