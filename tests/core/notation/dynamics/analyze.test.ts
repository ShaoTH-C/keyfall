import { describe, expect, it } from 'vitest';
import { TPQ } from '../../../../src/core/contracts.ts';
import { analyzeDynamics, analyzeDynamicsWith, DEFAULT_DYNAMICS_PARAMS, LEVELS, loudnessFromVelocities } from '../../../../src/core/notation/dynamics/index.ts';
import { gridFor, heard, quarters, toInput } from './fixtures.ts';

const bar = (n: number) => n * 4 * TPQ;

describe('marks and hairpins from a loudness curve', () => {
  const notes = quarters(28);
  const loud = heard(toInput(notes), (t) => (t < 16 ? -20 : t < 32 ? -29 : t < 40 ? -29 + ((t - 32) / 8) * 13 : -16));
  const r = analyzeDynamics(notes, loud, gridFor(28));

  it('writes mf at the first note, p where the level drops, f where the crescendo lands', () => {
    expect(r.marks).toEqual([
      { tick: 0, level: 'mf' },
      { tick: bar(8), level: 'p' },
      { tick: bar(20), level: 'f' },
    ]);
  });

  it('writes one crescendo over the rise', () => {
    expect(r.wedges).toEqual([{ start: bar(16), end: bar(20), kind: 'crescendo' }]);
  });

  it('gives no warnings and full coverage', () => {
    expect(r.warnings).toEqual([]);
    expect(analyzeDynamicsWith(notes, loud, gridFor(28)).coverage).toBeGreaterThan(0.99);
  });
});

describe('polyphony correction', () => {
  const notes = quarters(12, (b) => (b >= 4 && b < 8 ? [60, 64, 67, 72] : [72]));
  const loud = loudnessFromVelocities(toInput(notes));

  it('does not read a chord bar as f', () => {
    const r = analyzeDynamics(notes, loud, gridFor(12));
    expect(r.marks).toEqual([{ tick: 0, level: 'mf' }]);
    expect(r.wedges).toEqual([]);
  });

  it('would without the correction', () => {
    const r = analyzeDynamicsWith(notes, loud, gridFor(12), { ...DEFAULT_DYNAMICS_PARAMS, polyphonyDb: 0 });
    expect(r.marks.some((m) => m.level === 'f')).toBe(true);
  });
});

describe('loudness synthesised from velocities', () => {
  const notes = quarters(24, () => [72], (b) => (b >= 8 && b < 16 ? 96 : 49));
  const loud = loudnessFromVelocities(toInput(notes));

  it('reproduces the three sections as marks two classes apart, on their first beats', () => {
    const r = analyzeDynamics(notes, loud, gridFor(24));
    expect(r.marks.map((m) => m.tick)).toEqual([0, bar(8), bar(16)]);
    const [a, b, c] = r.marks.map((m) => LEVELS.indexOf(m.level));
    expect(b - a).toBeGreaterThanOrEqual(2);
    expect(c).toBe(a);
    expect(r.wedges).toEqual([]);
  });

  it('needs no beat times', () => {
    const r = analyzeDynamics(notes, loud, { ...gridFor(24), beats: [] });
    expect(r.marks.map((m) => m.tick)).toEqual([0, bar(8), bar(16)]);
  });
});

describe('velocities', () => {
  it('rise with the loudness and span the range', () => {
    const notes = quarters(16);
    const r = analyzeDynamics(notes, heard(toInput(notes), (t) => -30 + (20 * t) / 32), gridFor(16));
    const v = notes.map((n) => r.velocities.get(n.id)!);
    expect(v.every((x) => x >= 20 && x <= 120)).toBe(true);
    for (let i = 1; i < v.length; i++) expect(v[i]).toBeGreaterThanOrEqual(v[i - 1]);
    expect(v[v.length - 1] - v[0]).toBeGreaterThanOrEqual(40);
  });

  it('are left out where the loudness is unknown, with a coverage warning', () => {
    const notes = quarters(16);
    const loud = heard(toInput(notes), () => -20);
    loud.db = loud.db.slice(0, Math.floor(loud.db.length / 4));
    const r = analyzeDynamics(notes, loud, gridFor(16));
    expect(r.warnings).toEqual(['loudness covers 25 % of the piece, dynamics written for that part']);
    expect(r.velocities.has(notes.find((n) => n.srcOnset === 2)!.id)).toBe(true);
    expect(r.velocities.has(notes.find((n) => n.srcOnset === 20)!.id)).toBe(false);
    expect(r.marks.length).toBe(1);
  });
});

describe('limits', () => {
  it('writes no marks for a piece under 8 bars but still gives velocities', () => {
    const notes = quarters(4);
    const r = analyzeDynamics(notes, heard(toInput(notes), (t) => -30 + (20 * t) / 8), gridFor(4));
    expect(r.warnings).toEqual(['too short for dynamics']);
    expect(r.marks).toEqual([]);
    expect(r.velocities.size).toBe(notes.length);
  });

  it('never writes two marks in one bar', () => {
    const notes = quarters(32);
    const r = analyzeDynamics(notes, heard(toInput(notes), (t) => (Math.floor((t + 1.5) / 2) % 2 ? -29 : -20)), gridFor(32));
    const perBar = new Map<number, number>();
    for (const m of r.marks) perBar.set(Math.floor(m.tick / bar(1)), (perBar.get(Math.floor(m.tick / bar(1))) ?? 0) + 1);
    expect(Math.max(...perBar.values())).toBe(1);
    expect(r.marks.length).toBeGreaterThanOrEqual(8);
  });

  it('returns nothing for no notes', () => {
    const r = analyzeDynamics([], heard(toInput(quarters(4)), () => -20), gridFor(4));
    expect(r.marks).toEqual([]);
    expect(r.velocities.size).toBe(0);
  });
});
