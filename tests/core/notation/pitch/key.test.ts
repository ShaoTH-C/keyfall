import { describe, expect, it } from 'vitest';
import { assignPitch } from '../../../../src/core/notation/pitch/index.ts';
import { collFifths, signaturesOf } from '../../../../src/core/notation/pitch/key.ts';
import { rhythm } from './build.ts';
import type { N } from './build.ts';

const MAJOR = [0, 2, 4, 5, 7, 9, 11];
const MINOR = [0, 2, 3, 5, 7, 8, 10];

function cadences(tonic: number, mode: 'major' | 'minor', bars = 8, from = 0): N[] {
  const scale = mode === 'major' ? MAJOR : MINOR;
  const deg = (d: number) => scale[d % 7] + 12 * Math.floor(d / 7);
  const out: N[] = [];
  for (let b = 0; b < bars; b++) {
    const root = [0, 3, 4, 0][b % 4];
    const triad = [root, root + 2, root + 4].map(deg);
    if (mode === 'minor' && root === 4) triad[1] += 1;
    const t = from + b * 4;
    for (const p of triad) out.push([36 + tonic + p, t, 4, 'L']);
    const tune = b % 4 === 3 ? [0, 0, 0, 0] : [triad[0], deg(root + 1), triad[1], triad[2]];
    tune.forEach((p, i) => out.push([72 + tonic + p - (p > 12 ? 12 : 0), t + i, 1, 'R']));
  }
  return out;
}

describe('signaturesOf', () => {
  it('prefers fewer accidentals and F# major / Eb minor for six', () => {
    expect(signaturesOf(11)).toEqual([5, -7]);
    expect(signaturesOf(1)).toEqual([-5, 7]);
    expect(signaturesOf(6, 'major')).toEqual([6, -6]);
    expect(signaturesOf(6, 'minor')).toEqual([-6, 6]);
    expect(collFifths(7)).toBe(1);
    expect(collFifths(5)).toBe(-1);
  });
});

describe('key estimation', () => {
  const majors: [number, number][] = [[0, 0], [7, 1], [2, 2], [9, 3], [4, 4], [11, 5], [6, 6], [1, -5], [8, -4], [3, -3], [10, -2], [5, -1]];
  it.each(majors)('finds the signature of a major piece on pc %i', (tonic, fifths) => {
    const m = assignPitch(rhythm(cadences(tonic, 'major')), { title: 't' });
    expect(m.keys).toEqual([{ tick: 0, fifths, mode: 'major' }]);
  });

  const minors: [number, number][] = [[9, 0], [4, 1], [2, -1], [3, -6], [8, 5], [10, -5], [6, 3], [0, -3]];
  it.each(minors)('finds the signature and mode of a minor piece on pc %i', (tonic, fifths) => {
    const m = assignPitch(rhythm(cadences(tonic, 'minor')), { title: 't' });
    expect(m.keys).toEqual([{ tick: 0, fifths, mode: 'minor' }]);
  });

  it('changes key at the bar where a modulation starts', () => {
    const ns = [...cadences(0, 'major', 8), ...cadences(2, 'major', 8, 32)];
    const m = assignPitch(rhythm(ns), { title: 't' });
    expect(m.keys).toEqual([
      { tick: 0, fifths: 0, mode: 'major' },
      { tick: 8 * 3840, fifths: 2, mode: 'major' },
    ]);
  });

  it('follows a last-chorus semitone shift (F# major to G major)', () => {
    const ns = [...cadences(6, 'major', 12), ...cadences(7, 'major', 8, 48)];
    const m = assignPitch(rhythm(ns), { title: 't' });
    expect(m.keys.map((k) => [k.tick / 3840, k.fifths])).toEqual([
      [0, 6],
      [12, 1],
    ]);
  });

  it('ignores a two-bar tonicisation', () => {
    const ns = cadences(0, 'major', 16).filter((n) => n[1] < 24 || n[1] >= 32);
    for (let b = 6; b < 8; b++) {
      for (const p of [50, 54, 57]) ns.push([p, b * 4, 4, 'L']);
      [74, 78, 81, 78].forEach((p, i) => ns.push([p, b * 4 + i, 1, 'R']));
    }
    const m = assignPitch(rhythm(ns), { title: 't' });
    expect(m.keys).toEqual([{ tick: 0, fifths: 0, mode: 'major' }]);
  });

  it('writes 6 flats when 6 sharps would need double sharps (secondary dominants in Gb major)', () => {
    const prog = [[42, 46, 49, 54], [46, 50, 53, 56], [39, 42, 46, 51], [39, 43, 46, 49], [44, 47, 51, 56], [37, 41, 44, 47], [42, 46, 49, 54], [42, 46, 49, 54]];
    const ns: N[] = [];
    for (let i = 0; i < 16; i++) {
      const ch = prog[i % 8];
      for (const p of ch) ns.push([p, i * 4, 4, 'L']);
      [ch[1], ch[2], ch[3], ch[2]].forEach((p, k) => ns.push([p + 24, i * 4 + k, 1, 'R']));
    }
    const m = assignPitch(rhythm(ns), { title: 't' });
    expect(m.keys).toEqual([{ tick: 0, fifths: -6, mode: 'major' }]);
    expect(m.notes.filter((q) => Math.abs(q.spelling.alter) === 2)).toEqual([]);
    expect(m.notes.find((q) => q.pitch === 50)?.spelling).toEqual({ step: 'D', alter: 0, octave: 3 });
  });

  it('reads a lone note in the simplest key that fits', () => {
    expect(assignPitch(rhythm([[60, 0, 1, 'R']]), { title: 't' }).keys).toEqual([{ tick: 0, fifths: 0, mode: 'major' }]);
    expect(assignPitch(rhythm([[60, 0, 1.5, null]], { ts: [3, 8] }), { title: 't' }).keys).toEqual([{ tick: 0, fifths: 0, mode: 'major' }]);
    expect(assignPitch(rhythm([[63, 0, 1, 'R']]), { title: 't' }).keys[0].fifths).toBe(-3);
  });

  it('puts the first key at the pickup bar start', () => {
    const ns = cadences(7, 'major', 4, 0);
    ns.push([74, -1, 1, 'R']);
    const m = assignPitch(rhythm(ns, { pickupQ: 1 }), { title: 't' });
    expect(m.keys[0]).toEqual({ tick: -960, fifths: 1, mode: 'major' });
  });

  it('honours a forced signature and mode', () => {
    const m = assignPitch(rhythm(cadences(6, 'major')), { title: 't', keyFifths: -6 });
    expect(m.keys).toEqual([{ tick: 0, fifths: -6, mode: 'major' }]);
    expect(m.notes.find((q) => q.pitch % 12 === 6)?.spelling.step).toBe('G');
    const forced = assignPitch(rhythm(cadences(0, 'major')), { title: 't', keyFifths: 0, mode: 'minor' });
    expect(forced.keys).toEqual([{ tick: 0, fifths: 0, mode: 'minor' }]);
  });
});
