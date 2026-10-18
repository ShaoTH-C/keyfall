import { describe, expect, it } from 'vitest';
import { TPQ } from '../../../../src/core/contracts.ts';
import type { ArrangeNote, ChordSymbol } from '../../../../src/core/contracts.ts';
import { DEFAULT_HARMONY_PARAMS, analyzeHarmony, chordName, detectChords } from '../../../../src/core/notation/harmony/index.ts';
import { accuracy, contextOf, generate } from './gen.ts';
import type { GenOptions } from './gen.ts';

const C_MAJOR = { fifths: 0, mode: 'major' } as const;
const names = (s: ChordSymbol[]) => s.map((x) => `${x.tick / TPQ}:${chordName(x)}`);
const run = (prog: string, o: GenOptions, key?: { fifths: number; mode: 'major' | 'minor' }) => {
  const g = generate(prog, o);
  return names(detectChords(g.notes, g.ctx, key));
};

function notes(spec: [number, number, number][]): ArrangeNote[] {
  return spec.map(([pitch, s, d], id) => ({ id, pitch, start: Math.round(s * TPQ), end: Math.round((s + d) * TPQ), staff: pitch >= 60 ? 1 : 2, velocity: 70 }));
}
const block = (pitches: number[], s: number, d: number): [number, number, number][] => pitches.map((p) => [p, s, d]);

describe('segmentation of composed progressions (truth in the test)', () => {
  it('follows a slash-chord bass line, one symbol per bar, in block chords and in Alberti', () => {
    const truth = ['0:C', '4:G/B', '8:Am', '12:Am7/G', '16:F', '20:C/E', '24:Dm7', '28:G7'];
    expect(run('C G/B Am Am7/G F C/E Dm7 G7', { seed: 3, texture: 'block' }, C_MAJOR)).toEqual(truth);
    expect(run('C G/B Am Am7/G F C/E Dm7 G7', { seed: 4, texture: 'alberti' }, C_MAJOR)).toEqual(truth);
  });

  it('finds half-bar changes', () => {
    expect(run('Dm7:2 G7:2 Cmaj7 Fmaj7:2 E7:2 Am', { seed: 5, texture: 'block' }, C_MAJOR)).toEqual(['0:Dm7', '2:G7', '4:Cmaj7', '8:Fmaj7', '10:E7', '12:Am']);
  });

  it('splits a suspension from its resolution', () => {
    expect(run('Csus4:2 C:2 Gsus4:2 G:2', { seed: 10, texture: 'block' }, C_MAJOR)).toEqual(['0:Csus4', '2:C', '4:Gsus4', '6:G']);
  });

  it('keeps sevenths in an arpeggio and in an oom-pah left hand (bass for one beat only)', () => {
    expect(run('Fmaj7 G7 Em7 Am7', { seed: 11, texture: 'arpeggio' }, C_MAJOR)).toEqual(['0:Fmaj7', '4:G7', '8:Em7', '12:Am7']);
    expect(run('Gm7 C7 Fmaj7 Dm7', { seed: 9, texture: 'bass-chord', ts: [3, 4] }, { fifths: -1, mode: 'major' })).toEqual(['0:Gm7', '3:C7', '6:Fmaj7', '9:Dm7']);
  });

  it('gives a stable bar one symbol, not one per beat, under a busy melody', () => {
    expect(run('C C C C', { seed: 6, texture: 'alberti', passing: 0.9 }, C_MAJOR)).toEqual(['0:C']);
  });

  it('restates a held chord every 4 bars at a bar line, and never when restateBars is 0', () => {
    expect(run('C C C C C C C C C', { seed: 7, texture: 'broken' }, C_MAJOR)).toEqual(['0:C', '16:C', '32:C']);
    const g = generate('C C C C C C C C C', { seed: 7, texture: 'broken' });
    const a = analyzeHarmony(g.notes, g.ctx, C_MAJOR, { ...DEFAULT_HARMONY_PARAMS, restateBars: 0 });
    expect(names(a.symbols)).toEqual(['0:C']);
  });

  it('reads a compose.py broken chord in 6/8 and an Alberti bass in 2/4 without false slash chords', () => {
    const broken = (root: number, third: number, bar: number) =>
      [root, root + 7, root + 12, root + third + 12, root + 12, root + 7].map((p, i): [number, number, number] => [p, bar * 3 + i * 0.5, 0.5]);
    const six = notes([...broken(38, 4, 0), ...broken(43, 4, 1), ...broken(45, 4, 2), ...broken(38, 4, 3)]);
    expect(names(detectChords(six, contextOf([6, 8]), { fifths: 2, mode: 'major' }))).toEqual(['0:D', '3:G', '6:A', '9:D']);
    const alberti = (root: number, third: number, bar: number) =>
      [root, root + 7, root + third, root + 7].map((p, i): [number, number, number] => [p, bar * 2 + i * 0.5, 0.5]);
    const two = notes([...alberti(40, 4, 0), ...alberti(45, 4, 1), ...alberti(42, 3, 2), ...alberti(47, 4, 3)]);
    expect(names(detectChords(two, contextOf([2, 4]), { fifths: 4, mode: 'major' }))).toEqual(['0:E', '2:A', '4:F#m', '6:B']);
  });
});

describe('spelling through detection', () => {
  it('spells F# major with sharps and Gb major with flats', () => {
    expect(run('C G Am F', { seed: 8, texture: 'block', transpose: 6 }, { fifths: 6, mode: 'major' })).toEqual(['0:F#', '4:C#', '8:D#m', '12:B']);
    expect(run('C G Am F', { seed: 8, texture: 'block', transpose: 6 }, { fifths: -6, mode: 'major' })).toEqual(['0:Gb', '4:Db', '8:Ebm', '12:Cb']);
  });

  it('estimates the key when none is given', () => {
    const g = generate('C G Am F C G Am F', { seed: 8, texture: 'block', transpose: 6 });
    const a = analyzeHarmony(g.notes, g.ctx);
    expect(a.keys).toEqual([{ tick: 0, fifths: 6, mode: 'major' }]);
    expect(names(a.symbols).slice(0, 4)).toEqual(['0:F#', '4:C#', '8:D#m', '12:B']);
  });

  it('spells a modulation in the new key even when only the first key is passed (F# major -> G major)', () => {
    const a = generate('C G Am F C G Am F', { seed: 12, texture: 'block', transpose: 6 });
    const b = generate('C G Am F C G Am F', { seed: 13, texture: 'block', transpose: 7 });
    const shift = 8 * 4 * TPQ;
    const all = [...a.notes, ...b.notes.map((n) => ({ ...n, id: n.id + a.notes.length, start: n.start + shift, end: n.end + shift }))];
    const r = analyzeHarmony(all, a.ctx, { fifths: 6, mode: 'major' });
    expect(r.keys).toEqual([
      { tick: 0, fifths: 6, mode: 'major' },
      { tick: shift, fifths: 1, mode: 'major' },
    ]);
    expect(names(r.symbols)).toEqual(['0:F#', '4:C#', '8:D#m', '12:B', '16:F#', '20:C#', '24:D#m', '28:B', '32:G', '36:D', '40:Em', '44:C', '48:G', '52:D', '56:Em', '60:C']);
  });
});

describe('when no symbol is written', () => {
  const ctx = contextOf([4, 4]);

  it('writes nothing for a melody alone', () => {
    const tune = notes([[72, 0, 1], [74, 1, 1], [76, 2, 1], [77, 3, 1], [79, 4, 2], [76, 6, 2], [74, 8, 1], [72, 9, 3]]);
    const a = analyzeHarmony(tune, ctx);
    expect(a.symbols).toEqual([]);
    expect(a.warnings[0]).toMatch(/monophonic/);
  });

  it('writes nothing for empty or unusable input', () => {
    expect(detectChords([], ctx)).toEqual([]);
    const bad: ArrangeNote[] = [
      { id: 0, pitch: 60, start: NaN, end: 960, staff: 1, velocity: 70 },
      { id: 1, pitch: 200, start: 0, end: 960, staff: 1, velocity: 70 },
      { id: 2, pitch: 64, start: 960, end: 960, staff: 1, velocity: 70 },
      { id: 3, pitch: 67.5, start: 0, end: 960, staff: 1, velocity: 70 },
    ];
    expect(detectChords(bad, ctx)).toEqual([]);
  });

  it('treats an unusable key as no key and survives a broken time signature', () => {
    const g = generate('C G Am F', { seed: 8, texture: 'block', transpose: 6 });
    const run = (key?: { fifths: number; mode: 'major' | 'minor' }) => names(detectChords(g.notes, g.ctx, key));
    expect(run()).toEqual(['0:F#', '4:C#', '8:D#m', '12:B']);
    expect(run({ fifths: NaN, mode: 'major' })).toEqual(run());
    expect(run({ fifths: Infinity, mode: 'major' })).toEqual(run());
    expect(run({ fifths: 6.4, mode: 'major' })).toEqual(run({ fifths: 6, mode: 'major' }));
    expect(run({ fifths: -12, mode: 'major' })).toEqual(run({ fifths: -7, mode: 'major' }));
    expect(names(detectChords(g.notes, { ...g.ctx, barTicks: 0, timeSignature: [4, 0] }))).toEqual(run());
  });

  it('skips a bar of octaves (one pitch class) and does not repeat the chord after it', () => {
    const c = block([48, 52, 55, 72], 0, 4);
    const octaves = block([40, 52, 64], 4, 4);
    const ns = notes([...c, ...octaves, ...block([48, 52, 55, 76], 8, 4), ...block([43, 47, 50, 74], 12, 4)]);
    const a = analyzeHarmony(ns, ctx, C_MAJOR);
    expect(names(a.symbols)).toEqual(['0:C', '12:G']);
    expect(a.segments.find((s) => s.start === 4 * TPQ)?.skipped).toBe('one-pc');
  });

  it('writes the chord again after a bar of octaves or melody alone that is not in it', () => {
    const c = (b: number) => block([48, 52, 55, 72], 4 * b, 4);
    const f = notes([...c(0), ...c(1), ...block([41, 53, 65], 8, 4), ...c(3), ...c(4)]);
    expect(names(detectChords(f, ctx, C_MAJOR))).toEqual(['0:C', '12:C']);
    const fill = notes([...c(0), ...c(1), [74, 8, 1], [77, 9, 1], [81, 10, 1], [77, 11, 1], ...c(3), ...c(4)]);
    expect(names(detectChords(fill, ctx, C_MAJOR))).toEqual(['0:C', '12:C']);
  });

  it('holds a chord over a silent bar and puts the next symbol where the sound starts', () => {
    const ns = notes([...block([48, 52, 55, 72], 0, 4), ...block([48, 52, 55, 76], 8, 4), ...block([43, 47, 50, 74], 13, 3)]);
    const a = analyzeHarmony(ns, ctx, C_MAJOR);
    expect(names(a.symbols)).toEqual(['0:C', '13:G']);
    expect(a.symbols.every((s) => s.tick < 4 * TPQ || s.tick >= 8 * TPQ)).toBe(true);
  });

  it('writes nothing over a melody-only pickup', () => {
    const ns = notes([[67, -1, 0.5], [71, -0.5, 0.5], ...block([48, 52, 55, 72], 0, 4), ...block([43, 47, 50, 74], 4, 4)]);
    const r = detectChords(ns, { ...ctx, pickupTicks: TPQ }, C_MAJOR);
    expect(names(r)).toEqual(['0:C', '4:G']);
  });
});

describe('textures that only look like chords', () => {
  const ctx = contextOf([4, 4]);
  const seq = (groups: number[][], step: number, bars: number) =>
    notes(Array.from({ length: (bars * 4) / step }, (_, i) => groups[i % groups.length].map((p): [number, number, number] => [p, i * step, step])).flat());
  const scale = [0, 2, 4, 5, 7, 9, 11, 12];

  it('writes nothing for a scale in the bass or in octaves (no pedal on a line)', () => {
    expect(detectChords(seq(scale.map((x) => [48 + x]), 1, 8), ctx, C_MAJOR)).toEqual([]);
    expect(detectChords(seq(scale.map((x) => [36 + x]), 0.5, 8), ctx, C_MAJOR)).toEqual([]);
    expect(detectChords(seq(scale.map((x) => [48 + x, 60 + x]), 1, 8), ctx, C_MAJOR)).toEqual([]);
    expect(detectChords(seq([0, 2, 4, 6].map((x) => [48 + x, 72 + x]), 1, 4), ctx, C_MAJOR)).toEqual([]);
  });

  it('writes nothing for a legato melody whose notes overlap a little', () => {
    const line = [72, 74, 76, 77, 79, 77, 76, 74, 72, 76, 79, 76, 77, 74, 71, 74];
    const legato = notes(line.flatMap((p, i): [number, number, number][] => [[p, i * 0.5, 0.6], [p, 8 + i, 1.2]]));
    expect(detectChords(legato, ctx, C_MAJOR)).toEqual([]);
  });

  it('reads an oom-pah bar as one chord: close pah, alternating bass, a seventh in the pah', () => {
    const close = (b: number, bass: number, pah: number[], top: number): [number, number, number][] => [
      [bass, 4 * b, 1],
      ...[1, 2, 3].flatMap((x) => pah.map((p): [number, number, number] => [p, 4 * b + x, 1])),
      [top, 4 * b, 4],
    ];
    expect(names(detectChords(notes([...close(0, 48, [52, 55], 72), ...close(1, 43, [47, 50, 53], 74)]), ctx, C_MAJOR))).toEqual(['0:C', '4:G7']);
    const alt = (b: number, bass: [number, number], pah: number[], top: number): [number, number, number][] => [
      [bass[0], 4 * b, 1],
      [bass[1], 4 * b + 2, 1],
      ...pah.flatMap((p): [number, number, number][] => [[p, 4 * b + 1, 1], [p, 4 * b + 3, 1]]),
      [top, 4 * b, 4],
    ];
    const alternating = notes([...alt(0, [36, 31], [52, 55, 60], 76), ...alt(1, [41, 36], [57, 60, 65], 77), ...alt(2, [43, 38], [53, 59, 62], 74)]);
    expect(names(detectChords(alternating, ctx, C_MAJOR))).toEqual(['0:C', '4:F', '8:G7']);
  });

  it('keeps the chord under a bass split: no power chord or other root in the half before the new bass', () => {
    const stride = (b: number): [number, number, number][] => [[36, 4 * b, 1], [40, 4 * b + 2, 1], [55, 4 * b + 1, 1], [60, 4 * b + 1, 1], [55, 4 * b + 3, 1], [60, 4 * b + 3, 1], [79, 4 * b, 4]];
    const s = detectChords(notes([...stride(0), ...stride(1)]), ctx, C_MAJOR);
    expect(s.every((x) => x.root.step === 'C' && x.root.alter === 0 && x.kind === 'major')).toBe(true);
  });

  it('restates a held chord where it sounds again, not over silent bars', () => {
    const held = (b: number) => block([48, 52, 55, 72], 4 * b, 4);
    const ns = notes([0, 1, 2, 3, 6, 7, 8, 9].flatMap(held));
    expect(names(detectChords(ns, ctx, C_MAJOR))).toEqual(['0:C', '24:C']);
  });
});

describe('one symbol per bar, thin voicings (score review 2026-10-18, finding 12)', () => {
  const ctx = contextOf([4, 4]);

  it('starts a symbol only at a bar line or a half bar unless beatChanges is on', () => {
    const ns = notes([...block([48, 52, 55, 72], 0, 3), [43, 3, 1], [47, 3, 1], [50, 3, 1], [74, 3, 1], ...block([43, 47, 50, 74], 4, 4)]);
    expect(names(detectChords(ns, ctx, C_MAJOR))).toEqual(['0:C', '4:G']);
    const beats = analyzeHarmony(ns, ctx, C_MAJOR, { ...DEFAULT_HARMONY_PARAMS, beatChanges: true });
    expect(names(beats.symbols)).toEqual(['0:C', '3:G']);
  });

  it('writes the key triad when the sus tone is a single passing note, the sus chord when the texture carries it', () => {
    const bare = (b: number): [number, number, number][] => [[36, 4 * b, 2], [43, 4 * b + 2, 2], [60, 4 * b, 4], [67, 4 * b, 4]];
    const one = notes([...bare(0), [79, 0, 3], [74, 3, 0.5], [79, 3.5, 0.5], ...bare(1), [79, 4, 4]]);
    expect(names(detectChords(one, ctx, C_MAJOR))).toEqual(['0:C']);
    const many = notes([...bare(0), [74, 0, 1], [74, 1, 1], [74, 2, 1], [74, 3, 1], ...bare(1), [74, 4, 4]]);
    expect(names(detectChords(many, ctx, C_MAJOR))).toEqual(['0:Csus2']);
  });

  it('writes the key triad for a bare fifth with any other note beside it, the power chord for a bare fifth alone', () => {
    const fifth = (b: number): [number, number, number][] => [[36, 4 * b, 4], [43, 4 * b, 4], [60, 4 * b, 4], [67, 4 * b, 4]];
    const alone = notes([...fifth(0), ...fifth(1)]);
    expect(names(detectChords(alone, ctx, C_MAJOR))).toEqual(['0:C5']);
    const passing = notes([...fifth(0), [79, 0, 3.5], [81, 3.5, 0.5], ...fifth(1), [79, 4, 4]]);
    expect(names(detectChords(passing, ctx, C_MAJOR))).toEqual(['0:C']);
    const off = analyzeHarmony(passing, ctx, C_MAJOR, { ...DEFAULT_HARMONY_PARAMS, powerTriad: false });
    expect(names(off.symbols)).toEqual(['0:C5']);
  });
});

describe('analyzeHarmony details', () => {
  it('reports segments, confidence in 0..1 and lower confidence for a bare third than for a full triad', () => {
    const ctx = contextOf([4, 4]);
    const full = analyzeHarmony(notes([...block([48, 52, 55, 60, 64], 0, 4), ...block([43, 47, 50, 55, 59], 4, 4)]), ctx, C_MAJOR);
    const dyad = analyzeHarmony(notes([...block([48, 52], 0, 4), ...block([47, 50], 4, 4)]), ctx, C_MAJOR);
    for (const s of [...full.symbols, ...dyad.symbols]) {
      expect(s.confidence).toBeGreaterThanOrEqual(0);
      expect(s.confidence).toBeLessThanOrEqual(1);
    }
    expect(full.symbols[0].confidence).toBeGreaterThan(dyad.symbols[0].confidence);
    expect(full.segments.map((s) => [s.start, s.end])).toEqual([[0, 4 * TPQ], [4 * TPQ, 8 * TPQ]]);
    expect(full.polyphony).toBe(1);
  });

  it('runs 300 bars in well under a second and gets all 300 chords of an arpeggiated I-vi-IV-V7', () => {
    const prog = Array.from({ length: 75 }, () => 'C Am F G7').join(' ');
    const g = generate(prog, { seed: 14, texture: 'arpeggio' });
    const t0 = performance.now();
    const s = detectChords(g.notes, g.ctx, C_MAJOR);
    const ms = performance.now() - t0;
    expect(accuracy(s, g.truth).exact).toBe(1);
    expect(ms).toBeLessThan(1000);
  });

  it('takes at most 100 ms for 3000 notes of block chords under a busy melody (best of three)', () => {
    const g = generate(Array.from({ length: 60 }, () => 'C Am F G7 Dm7 G/B Am7/G C/E').join(' '), { seed: 15, texture: 'block', passing: 0.9 });
    const ns = g.notes.slice(0, 3000);
    const runs = [0, 1, 2].map(() => {
      const t0 = performance.now();
      detectChords(ns, g.ctx, C_MAJOR);
      return performance.now() - t0;
    });
    expect(ns).toHaveLength(3000);
    expect(Math.min(...runs)).toBeLessThanOrEqual(100);
  });
});
