import { describe, expect, it } from 'vitest';
import { TPQ } from '../../../../src/core/contracts.ts';
import type { Loudness, TimedNote } from '../../../../src/core/contracts.ts';
import { analyzeDynamics, analyzeDynamicsWith, DEFAULT_DYNAMICS_PARAMS, loudnessFromVelocities } from '../../../../src/core/notation/dynamics/index.ts';
import { gridFor, heard, quarters, toInput } from './fixtures.ts';

const bar = (n: number) => n * 4 * TPQ;
const flat = (notes: TimedNote[]) => heard(toInput(notes), () => -20);

describe('small inputs', () => {
  it('one note: a velocity, no marks, too short', () => {
    const notes = quarters(1).slice(0, 1);
    const r = analyzeDynamics(notes, flat(notes), gridFor(1));
    expect(r.marks).toEqual([]);
    expect(r.wedges).toEqual([]);
    expect(r.warnings).toEqual(['too short for dynamics']);
    expect([...r.velocities.keys()]).toEqual([0]);
    expect(r.velocities.get(0)).toBeGreaterThanOrEqual(20);
    expect(r.velocities.get(0)).toBeLessThanOrEqual(120);
  });

  it('two bars: velocities for every note, no marks', () => {
    const notes = quarters(2);
    const r = analyzeDynamics(notes, flat(notes), gridFor(2));
    expect(r.marks).toEqual([]);
    expect(r.warnings).toEqual(['too short for dynamics']);
    expect(r.velocities.size).toBe(8);
  });

  it('eight bars of a fast 2/4 are too short in seconds', () => {
    const notes: TimedNote[] = [];
    for (let k = 0; k < 16; k++) notes.push({ id: k, pitch: 72, start: k * TPQ, end: (k + 1) * TPQ, hand: 'R', velocity: 80, srcOnset: k * 0.25, srcOffset: (k + 1) * 0.25 });
    const grid = { beatTicks: TPQ, barTicks: 2 * TPQ, pickupTicks: 0, beats: notes.map((n) => n.srcOnset) };
    const r = analyzeDynamics(notes, flat(notes), grid);
    expect(r.warnings).toEqual(['too short for dynamics']);
    expect(r.velocities.size).toBe(16);
  });

  it('reads a bar whose strong and weak beats differ as one level', () => {
    const notes = quarters(16).flatMap((n) => (n.start % (2 * TPQ) ? [n] : [n, { ...n, pitch: 48 }, { ...n, pitch: 52 }, { ...n, pitch: 55 }]));
    notes.forEach((n, i) => (n.id = i));
    const loud = heard(toInput(notes), (t) => (t < 20 ? -24 : -16));
    const r = analyzeDynamics(notes, loud, gridFor(16));
    expect(r.marks).toEqual([
      { tick: 0, level: 'mf' },
      { tick: bar(10), level: 'ff' },
    ]);
  });

  it('one chord: every note at the same tick', () => {
    const notes = quarters(1, () => [48, 52, 55, 60, 64, 67, 72, 76]).slice(0, 8);
    const r = analyzeDynamics(notes, flat(notes), gridFor(1));
    expect(r.velocities.size).toBe(8);
    expect(new Set(r.velocities.values()).size).toBe(1);
    expect(r.marks).toEqual([]);
  });

  it('eight-note chords written at 80 on every beat read as the ladder says, one mf', () => {
    const notes = quarters(12, () => [48, 52, 55, 60, 64, 67, 72, 76]);
    const r = analyzeDynamicsWith(notes, loudnessFromVelocities(toInput(notes)), gridFor(12));
    expect(r.method).toBe('written');
    expect(r.marks).toEqual([{ tick: 0, level: 'mf' }]);
    expect(r.wedges).toEqual([]);
  });

  it('eight-note chords every other four bars, heard at one touch, are one level', () => {
    const notes = quarters(16, (b) => (Math.floor(b / 4) % 2 ? [48, 52, 55, 60, 64, 67, 72, 76] : [72]));
    const r = analyzeDynamicsWith(notes, heard(toInput(notes), () => -20), gridFor(16));
    expect(r.method).toBe('sections');
    expect(r.marks).toEqual([{ tick: 0, level: 'mf' }]);
  });
});

describe('a pickup bar', () => {
  const notes = quarters(13).map((n) => ({ ...n, start: n.start - TPQ, end: n.end - TPQ }));
  const grid = { ...gridFor(13), pickupTicks: TPQ };

  it('puts the first mark on the pickup note and the first beat before tick 0', () => {
    const a = analyzeDynamicsWith(notes, flat(notes), grid);
    expect(a.marks).toEqual([{ tick: -TPQ, level: 'mf' }]);
    expect(a.beats[0].tick).toBe(-TPQ);
    expect(a.beats.every((b) => b.struck === 1)).toBe(true);
    expect(a.coverage).toBeGreaterThan(0.99);
  });

  it('places a drop on the first bar of the soft part (the longer soft part is the mf)', () => {
    const r = analyzeDynamics(notes, heard(toInput(notes), (t) => (t < 10 ? -20 : -29)), grid);
    expect(r.marks).toEqual([
      { tick: -TPQ, level: 'ff' },
      { tick: 20 * TPQ, level: 'mf' },
    ]);
  });
});

describe('a loudness that says nothing', () => {
  const notes = quarters(16);
  const expectNothing = (loud: Loudness) => {
    const a = analyzeDynamicsWith(notes, loud, gridFor(16));
    expect(a.marks).toEqual([]);
    expect(a.wedges).toEqual([]);
    expect(a.velocities.size).toBe(0);
    expect(a.coverage).toBe(0);
    expect(Number.isNaN(a.baseline)).toBe(true);
    expect(a.warnings).toEqual(['loudness covers 0 % of the piece, dynamics written for that part']);
  };

  it('NaN everywhere', () => expectNothing({ t0: 0, dt: 0.02, db: new Float32Array(2000).fill(NaN) }));
  it('no bins', () => expectNothing({ t0: 0, dt: 0.02, db: new Float32Array(0) }));
  it('a zero bin size', () => expectNothing({ t0: 0, dt: 0, db: new Float32Array(2000).fill(-20) }));
});

describe('a loudness that starts late', () => {
  const notes = quarters(16);
  const full = flat(notes);
  const loud: Loudness = { t0: full.t0 + 900 * full.dt, dt: full.dt, db: full.db.slice(900) };
  const r = analyzeDynamics(notes, loud, gridFor(16));

  it('gives velocities only to the notes it covers', () => {
    for (const n of notes) expect(r.velocities.has(n.id), `note at ${n.srcOnset} s`).toBe(n.srcOnset >= 18);
  });

  it('warns about the coverage and still writes the first mark', () => {
    expect(r.warnings).toEqual(['loudness covers 44 % of the piece, dynamics written for that part']);
    expect(r.marks).toEqual([{ tick: 0, level: 'mf' }]);
  });
});

describe('a hairpin ends on the level it reaches', () => {
  const notes = quarters(28);
  const loud = heard(toInput(notes), (t) => (t < 16 ? -29 : t < 22 ? -29 + 2 * (t - 16) : t < 23.5 ? -17 + (t - 22) / 1.5 : -16));
  const r = analyzeDynamics(notes, loud, gridFor(28));

  it('writes mf, not the mp of the beat the run stops on', () => {
    expect(r.wedges).toEqual([{ start: 32 * TPQ, end: 44 * TPQ, kind: 'crescendo' }]);
    expect(r.marks).toEqual([
      { tick: 0, level: 'pp' },
      { tick: 44 * TPQ, level: 'mf' },
    ]);
  });
});

describe('floors in seconds', () => {
  const notes: TimedNote[] = [];
  for (let k = 0; k < 160; k++) notes.push({ id: k, pitch: 72, start: k * TPQ, end: (k + 1) * TPQ, hand: 'R', velocity: 80, srcOnset: k * 0.25, srcOffset: (k + 1) * 0.25 });
  const loud = heard(toInput(notes), (t) => (Math.floor(t / 1.5) % 2 ? -29 : -20));
  const grid = { beatTicks: TPQ, barTicks: 2 * TPQ, pickupTicks: 0, beats: notes.map((n) => n.srcOnset) };

  it('with a floor in bars only the marks flip with the level', () => {
    const r = analyzeDynamicsWith(notes, loud, grid, { ...DEFAULT_DYNAMICS_PARAMS, sections: { ...DEFAULT_DYNAMICS_PARAMS.sections, minSec: 0 } });
    expect(r.marks.length).toBeGreaterThanOrEqual(10);
  });

  it('the default floor of a section in seconds keeps them out', () => {
    expect(analyzeDynamics(notes, loud, grid).marks.length).toBe(1);
  });

  it('reads the seconds per beat from the notes when the grid has no beat times', () => {
    expect(analyzeDynamics(notes, loud, { ...grid, beats: [] }).marks.length).toBe(1);
  });
});

describe('a real-sized piece', () => {
  const notes: TimedNote[] = [];
  for (let i = 0; i < 3000; i++) {
    const onset = i * 0.1;
    notes.push({ id: i, pitch: 48 + ((i * 7) % 36), start: i * 192, end: i * 192 + 576, hand: i % 3 ? 'R' : 'L', velocity: 40 + ((i * 13) % 60), srcOnset: onset, srcOffset: onset + 0.3 });
  }
  const grid = gridFor(150);

  it('takes well under a second', () => {
    const t0 = performance.now();
    const loud = loudnessFromVelocities(toInput(notes));
    const t1 = performance.now();
    const r = analyzeDynamics(notes, loud, grid);
    const t2 = performance.now();
    expect(t1 - t0).toBeLessThan(500);
    expect(t2 - t1).toBeLessThan(500);
    expect(r.velocities.size).toBe(3000);
    expect(r.marks.length).toBeGreaterThanOrEqual(1);
  });

  it('is deterministic and leaves its inputs alone', () => {
    const loud = loudnessFromVelocities(toInput(notes));
    const before = JSON.stringify({ notes, grid, t0: loud.t0, dt: loud.dt, db: Array.from(loud.db) });
    const a = analyzeDynamics(notes, loud, grid);
    const b = analyzeDynamics(notes, loud, grid);
    expect(JSON.stringify({ notes, grid, t0: loud.t0, dt: loud.dt, db: Array.from(loud.db) })).toBe(before);
    expect(b.marks).toEqual(a.marks);
    expect(b.wedges).toEqual(a.wedges);
    expect([...b.velocities]).toEqual([...a.velocities]);
    expect(b.warnings).toEqual(a.warnings);
  });
});
