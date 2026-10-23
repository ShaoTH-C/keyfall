import { describe, expect, it } from 'vitest';
import { RealFft } from '../../../src/core/audio/fft.ts';

function naivePower(x: Float64Array): Float64Array {
  const n = x.length;
  const out = new Float64Array(n / 2 + 1);
  for (let k = 0; k <= n / 2; k++) {
    let re = 0;
    let im = 0;
    for (let j = 0; j < n; j++) {
      const a = (2 * Math.PI * ((k * j) % n)) / n;
      re += x[j] * Math.cos(a);
      im -= x[j] * Math.sin(a);
    }
    out[k] = re * re + im * im;
  }
  return out;
}

describe('RealFft', () => {
  it.each([4, 16, 512, 4096])('matches a direct DFT at n = %i', (n) => {
    let seed = 7;
    const x = Float64Array.from({ length: n }, () => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return seed / 2 ** 32 - 0.5;
    });
    const got = new Float64Array(n / 2 + 1);
    new RealFft(n).power(x, got);
    const want = naivePower(x);
    for (let k = 0; k <= n / 2; k++) expect(got[k]).toBeCloseTo(want[k], 9);
  });

  it('puts a cosine on its bin', () => {
    const n = 4096;
    const x = Float64Array.from({ length: n }, (_, j) => Math.cos((2 * Math.PI * 100 * j) / n));
    const p = new Float64Array(n / 2 + 1);
    new RealFft(n).power(x, p);
    expect(p[100]).toBeCloseTo((n / 2) ** 2, 3);
    expect(p[99] + p[101] + p[0] + p[n / 2]).toBeLessThan(1e-12);
  });

  it('windows a frame taken from inside a longer signal', () => {
    const n = 16;
    const x = Float64Array.from({ length: 40 }, (_, i) => Math.sin(i * 0.7));
    const window = Float32Array.from({ length: n }, (_, j) => 0.5 - 0.5 * Math.cos((2 * Math.PI * j) / n));
    const got = new Float64Array(n / 2 + 1);
    new RealFft(n).power(x, got, 9, window);
    const want = naivePower(Float64Array.from({ length: n }, (_, j) => x[9 + j] * window[j]));
    for (let k = 0; k <= n / 2; k++) expect(got[k]).toBeCloseTo(want[k], 9);
  });

  it('rejects a size that is not a power of two', () => {
    expect(() => new RealFft(1000)).toThrow();
  });
});
