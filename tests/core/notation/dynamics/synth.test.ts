import { describe, expect, it } from 'vitest';
import { DB_PER_VELOCITY, loudnessFromVelocities, velocitiesKnown } from '../../../../src/core/notation/dynamics/index.ts';

const at = (l: { t0: number; dt: number; db: Float32Array }, t: number) => l.db[Math.floor((t - l.t0) / l.dt)];

describe('loudnessFromVelocities', () => {
  it('uses 20 ms bins from the first onset to half a second after the last offset', () => {
    const l = loudnessFromVelocities([{ pitch: 60, onset: 1.03, offset: 2, velocity: 100 }]);
    expect(l.dt).toBe(0.02);
    expect(l.t0).toBeCloseTo(1.02, 6);
    expect(l.db.length * l.dt).toBeGreaterThanOrEqual(2.5 - l.t0);
    expect(Number.isFinite(at(l, 2.49))).toBe(true);
    expect(Number.isFinite(l.db[l.db.length - 1])).toBe(false);
  });

  it('puts a note at velocity 127 at 0 dB and follows the linear law below', () => {
    const l = loudnessFromVelocities([{ pitch: 60, onset: 0, offset: 1, velocity: 127 }]);
    expect(Math.abs(at(l, 0.01))).toBeLessThan(0.3);
    const q = loudnessFromVelocities([{ pitch: 60, onset: 0, offset: 1, velocity: 64 }]);
    expect(Math.abs(at(q, 0.01) - (64 - 127) * DB_PER_VELOCITY)).toBeLessThan(0.3);
  });

  it('sums power: two equal notes are 3 dB up; a note is 5-9 dB down after half a second and 9-12 after 1.5 s', () => {
    const one = loudnessFromVelocities([{ pitch: 60, onset: 0, offset: 3, velocity: 100 }]);
    const two = loudnessFromVelocities([
      { pitch: 60, onset: 0, offset: 3, velocity: 100 },
      { pitch: 64, onset: 0, offset: 3, velocity: 100 },
    ]);
    expect(at(two, 0.01) - at(one, 0.01)).toBeCloseTo(3.01, 1);
    expect(at(one, 0.01) - at(one, 0.51)).toBeGreaterThan(5);
    expect(at(one, 0.01) - at(one, 0.51)).toBeLessThan(9);
    expect(at(one, 0.01) - at(one, 1.51)).toBeGreaterThan(9);
    expect(at(one, 0.01) - at(one, 1.51)).toBeLessThan(12);
  });

  it('says it came from velocities, also when there is nothing to synthesise', () => {
    expect(loudnessFromVelocities([{ pitch: 60, onset: 0, offset: 1, velocity: 90 }]).source).toBe('velocity');
    expect(loudnessFromVelocities([]).source).toBe('velocity');
  });

  it('is silent (NaN) where nothing sounds', () => {
    const l = loudnessFromVelocities([
      { pitch: 60, onset: 0, offset: 0.5, velocity: 90 },
      { pitch: 62, onset: 3, offset: 3.5, velocity: 90 },
    ]);
    expect(Number.isNaN(at(l, 2))).toBe(true);
    expect(Number.isFinite(at(l, 3.1))).toBe(true);
  });
});

describe('velocitiesKnown', () => {
  const n = (velocity: number | null | undefined, hand: 'L' | 'R' | null = null) => ({ pitch: 60, onset: 0, offset: 1, velocity, hand });
  it('needs a velocity on every note and some variation', () => {
    expect(velocitiesKnown([])).toBe(false);
    expect(velocitiesKnown([n(80), n(80), n(80)])).toBe(false);
    expect(velocitiesKnown([n(70), n(null), n(90)])).toBe(false);
    expect(velocitiesKnown([n(70), n(undefined)])).toBe(false);
    expect(velocitiesKnown([n(70), n(90)])).toBe(true);
  });

  it('needs the variation within a hand: one velocity per track is a sequencer default', () => {
    expect(velocitiesKnown([n(100, 'R'), n(100, 'R'), n(64, 'L'), n(64, 'L')])).toBe(false);
    expect(velocitiesKnown([n(100, 'R'), n(90, 'R'), n(64, 'L'), n(64, 'L')])).toBe(true);
  });
});
