import { describe, expect, it } from 'vitest';
import { TPQ } from '../../../../src/core/contracts.ts';
import type { TimedNote } from '../../../../src/core/contracts.ts';
import { analyzeDynamicsWith, loudnessFromVelocities } from '../../../../src/core/notation/dynamics/index.ts';
import { COMPACT_LADDER, levelOf, repeatShare, STANDARD_LADDER } from '../../../../src/core/notation/dynamics/written.ts';
import { gridFor, SEC_PER_TICK, toInput } from './fixtures.ts';

const bar = (n: number) => n * 4 * TPQ;

function line(velocity: (k: number) => number, per = 1, bars = 12): TimedNote[] {
  const step = TPQ / per;
  return Array.from({ length: bars * 4 * per }, (_, k) => ({ id: k, pitch: 72, start: k * step, end: (k + 1) * step, hand: 'R' as const, velocity: velocity(k), srcOnset: k * step * SEC_PER_TICK, srcOffset: (k + 1) * step * SEC_PER_TICK }));
}

const run = (notes: TimedNote[]) => analyzeDynamicsWith(notes, loudnessFromVelocities(toInput(notes)), gridFor(12));

describe('levels off the ladder', () => {
  it('reads the standard ladder exactly, ppp and fff as pp and ff', () => {
    expect(STANDARD_LADDER.map((v) => levelOf(v, STANDARD_LADDER))).toEqual([0, 1, 2, 3, 4, 5]);
    expect(levelOf(16, STANDARD_LADDER)).toBe(0);
    expect(levelOf(126, STANDARD_LADDER)).toBe(5);
    expect(levelOf(41, STANDARD_LADDER)).toBe(0);
    expect(levelOf(42, STANDARD_LADDER)).toBe(1);
  });

  it('writes pp to ff at the first onset of each two-bar block', () => {
    const r = run(line((k) => STANDARD_LADDER[Math.floor(k / 8)]));
    expect(r.method).toBe('written');
    expect(r.marks).toEqual(['pp', 'p', 'mp', 'mf', 'f', 'ff'].map((level, i) => ({ tick: bar(2 * i), level })));
    expect(r.wedges).toEqual([]);
  });

  it('recognises a ladder ten apart and reads it on its own steps', () => {
    const r = run(line((k) => COMPACT_LADDER[Math.floor(k / 8)]));
    expect(r.marks.map((m) => m.level)).toEqual(['pp', 'p', 'mp', 'mf', 'f', 'ff']);
  });
});

describe('what is not a level', () => {
  it('an accent: one loud onset inside a p passage', () => {
    const r = run(line((k) => (k === 21 ? 112 : 49)));
    expect(r.marks).toEqual([{ tick: 0, level: 'p' }]);
  });

  it('a hairpin with no dynamic at its end: a crescendo, no mark where the program stopped', () => {
    // MuseScore 2 holds whatever velocity the hairpin reached
    const r = run(line((k) => (k < 16 ? 49 : k < 20 ? 49 + 2 * (k - 15) + (k === 19 ? 1 : 0) : 58)));
    expect(r.marks).toEqual([{ tick: 0, level: 'p' }]);
    expect(r.wedges).toEqual([{ start: 15 * TPQ, end: 19 * TPQ, kind: 'crescendo' }]);
  });

  it('an accent or an sf on the last onset', () => {
    expect(run(line((k) => (k === 47 ? 64 : 49))).marks).toEqual([{ tick: 0, level: 'p' }]);
    expect(run(line((k) => (k === 47 ? 112 : 49))).marks).toEqual([{ tick: 0, level: 'p' }]);
    expect(run(line((k) => (k === 0 ? 64 : 49))).marks).toEqual([{ tick: 0, level: 'p' }]);
  });

  it('but a crescendo into the last note ends on it', () => {
    const r = run(line((k) => (k < 40 ? 49 : 49 + 6 * (k - 39))));
    expect(r.wedges).toEqual([{ start: 39 * TPQ, end: 47 * TPQ, kind: 'crescendo' }]);
    expect(r.marks).toEqual([
      { tick: 0, level: 'p' },
      { tick: 47 * TPQ, level: 'f' },
    ]);
  });

  it('and a softer last chord is a level', () => {
    expect(run(line((k) => (k === 47 ? 33 : 49))).marks).toEqual([
      { tick: 0, level: 'p' },
      { tick: 47 * TPQ, level: 'pp' },
    ]);
  });

  it('a played file, whose velocities never repeat, is read as a recording', () => {
    let seed = 7;
    const notes = line(() => {
      seed = (seed * 48271) % 2147483647;
      return 50 + (seed % 40);
    });
    expect(repeatShare(notes)).toBeLessThan(0.1);
    expect(run(notes).method).toBe('sections');
  });
});

describe('a hairpin ramp ending on a dynamic', () => {
  const notes = line((k) => (k < 16 ? 49 : k < 24 ? 49 + Math.round((47 * (k - 15)) / 9) : 96));
  const r = run(notes);

  it('is a crescendo from the last p onset to the first f one', () => {
    expect(r.wedges).toEqual([{ start: 15 * TPQ, end: bar(6), kind: 'crescendo' }]);
  });

  it('writes no level inside it and the f at its end', () => {
    expect(r.marks).toEqual([
      { tick: 0, level: 'p' },
      { tick: bar(6), level: 'f' },
    ]);
  });
});

describe('a slow cresc. line stepping every half bar', () => {
  const steps = [53, 57, 61, 64, 68, 72, 76];
  const r = run(line((k) => (k < 16 ? 49 : k < 30 ? steps[(k - 16) >> 1] : 80)));

  it('is one crescendo through the ladder value it passes', () => {
    expect(r.wedges).toEqual([{ start: 15 * TPQ, end: 30 * TPQ, kind: 'crescendo' }]);
    expect(r.marks).toEqual([
      { tick: 0, level: 'p' },
      { tick: 30 * TPQ, level: 'mf' },
    ]);
  });
});

describe('metres and a pickup', () => {
  const blocks = (barTicks: number, beatTicks: number) => {
    const per = barTicks / (TPQ / 2);
    const notes = Array.from({ length: 12 * per }, (_, k) => ({ id: k, pitch: 72, start: (k * TPQ) / 2, end: ((k + 1) * TPQ) / 2, hand: 'R' as const, velocity: k >= 4 * per && k < 8 * per ? 96 : 49, srcOnset: k * 0.25, srcOffset: (k + 1) * 0.25 }));
    const grid = { beatTicks, barTicks, pickupTicks: 0, beats: Array.from({ length: (12 * barTicks) / beatTicks + 1 }, (_, i) => (i * beatTicks * 0.5) / TPQ) };
    return analyzeDynamicsWith(notes, loudnessFromVelocities(toInput(notes)), grid);
  };

  it.each([
    ['3/4', 3 * TPQ, TPQ],
    ['6/8', 3 * TPQ, 1.5 * TPQ],
    ['2/2', 4 * TPQ, 2 * TPQ],
  ])('%s: the marks fall on the bar lines', (_, barTicks, beatTicks) => {
    const r = blocks(barTicks, beatTicks);
    expect(r.method).toBe('written');
    expect(r.marks).toEqual([
      { tick: 0, level: 'p' },
      { tick: 4 * barTicks, level: 'f' },
      { tick: 8 * barTicks, level: 'p' },
    ]);
  });

  it('a pickup at p before an f downbeat keeps both', () => {
    const notes = line((k) => (k === 0 ? 49 : 96), 1, 13).map((n) => ({ ...n, start: n.start - TPQ, end: n.end - TPQ }));
    const r = analyzeDynamicsWith(notes, loudnessFromVelocities(toInput(notes)), { ...gridFor(13), pickupTicks: TPQ });
    expect(r.marks).toEqual([
      { tick: -TPQ, level: 'p' },
      { tick: 0, level: 'f' },
    ]);
  });
});

describe('two hands at two velocities', () => {
  const rh = line((k) => (k % 8 ? 80 : 90), 2);
  const lh = [48, 52, 55].flatMap((pitch) => line(() => 49).map((n) => ({ ...n, pitch, hand: 'L' as const })));
  const notes = [...rh, ...lh].map((n, i) => ({ ...n, id: i }));

  it('give one level, not one each time the hand that holds the onset changes', () => {
    const r = run(notes);
    expect(r.method).toBe('written');
    expect(r.marks).toHaveLength(1);
    expect(r.wedges).toEqual([]);
  });
});

describe('marks in one bar', () => {
  it('keeps two changes two beats apart', () => {
    const r = run(line((k) => (k >= 48 && k < 52 ? 96 : 49), 2));
    expect(r.marks).toEqual([
      { tick: 0, level: 'p' },
      { tick: bar(6), level: 'f' },
      { tick: bar(6) + 2 * TPQ, level: 'p' },
    ]);
  });

  it('drops an excursion that returns within the bar sooner', () => {
    const r = run(line((k) => (k >= 48 && k < 51 ? 96 : 49), 2));
    expect(r.marks).toEqual([{ tick: 0, level: 'p' }]);
  });

  it('writes the level a bar settles on at its first change', () => {
    const r = run(line((k) => (k < 48 ? 49 : k < 51 ? 80 : 96), 2));
    expect(r.marks).toEqual([
      { tick: 0, level: 'p' },
      { tick: bar(6), level: 'f' },
    ]);
  });
});

describe('repeatShare', () => {
  it('counts notes repeating the velocity of the note before them, in time order', () => {
    expect(repeatShare(line((k) => (k === 3 ? 64 : 80)).slice(0, 4))).toBeCloseTo(2 / 3, 9);
    expect(repeatShare([])).toBe(0);
  });
});
