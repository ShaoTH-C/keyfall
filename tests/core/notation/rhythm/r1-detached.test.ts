import { describe, expect, it } from 'vitest';
import { snapDurations } from '../../../../src/core/notation/rhythm/durations.ts';

const BEAT = 960;
const snap16 = (pos: number) => Math.round(pos / 240) * 240;

type N = [start: number, end: number, pitch: number, upper?: boolean, onset?: number];

function sixteenths(upper: boolean, ...shares: number[]): N[] {
  return shares.map((sh, k): N => [40 * BEAT + 240 * k, 40 * BEAT + 240 * k + sh * 240, 30 + (k % 5), upper]);
}
const halfValued = (upper = false) => sixteenths(upper, ...Array<number>(32).fill(0.45));

interface Opts {
  evidence?: N[];
  detached?: boolean;
  unit?: number;
  reach?: number;
  snap?: (pos: number) => number;
  minDur?: number;
  unify?: boolean;
}

function ends(notes: N[], o: Opts = {}): number[] {
  const all = [...notes, ...(o.evidence ?? [])];
  const d = {
    start: all.map((n) => n[0]),
    end: all.map((n) => n[1]),
    pitch: all.map((n) => n[2]),
    upper: all.map((n) => n[3] ?? true),
  };
  const det = o.detached === false ? undefined : { reach: o.reach ?? BEAT, step: 240, onset: all.map((n) => n[4] ?? n[0]) };
  const r = snapDurations(d, o.unit ?? BEAT, o.snap ?? snap16, () => o.minDur ?? 240, o.unify ?? false, det);
  return Array.from(r.end.slice(0, notes.length));
}

describe('snapDurations: notes played short', () => {
  const chords: N[] = [0, 960, 1920].flatMap((s): N[] => [[s, s + 470, 64], [s, s + 485, 67]]);
  const held: N[] = [...chords, [2880, 3780, 64], [2880, 3780, 67]];

  it('a chord held half of its quarter is a quarter when the playback gives short notes half their value', () => {
    expect(ends(held, { evidence: halfValued() })).toEqual([960, 960, 1920, 1920, 2880, 2880, 3840, 3840]);
  });

  it('at written values, and for the metre stage, the same chord is an eighth and an eighth rest', () => {
    const eighths = [480, 480, 1440, 1440, 2400, 2400, 3840, 3840];
    expect(ends(held, { evidence: sixteenths(false, ...Array<number>(32).fill(0.95)) })).toEqual(eighths);
    expect(ends(held)).toEqual(eighths);
    expect(ends(held, { evidence: halfValued(), detached: false })).toEqual(eighths);
  });

  it('staccato chords that sound under 40% of their beat keep their rests', () => {
    const notes: N[] = [0, 960, 1920, 2880].flatMap((s): N[] => [[s, s + 290, 64], [s, s + 300, 67]]);
    expect(ends(notes, { evidence: halfValued() }).slice(0, 6)).toEqual([240, 240, 1200, 1200, 2160, 2160]);
  });

  it('the share is the sounding one: a chord played a quarter of its beat keeps its rest when detached eighths put the gate at its floor', () => {
    const notes: N[] = [];
    const chordAt: number[] = [];
    for (let bar = 0; bar < 4; bar++) {
      const b = 4 * BEAT * bar;
      chordAt.push(notes.length);
      notes.push([b, b + 240, 72], [b, b + 240, 76]);
      for (let k = 0; k < 6; k++) notes.push([b + BEAT + 480 * k, b + BEAT + 480 * k + 264, 79 + (k % 3)]);
    }
    const e = ends(notes, { evidence: halfValued() });
    expect(chordAt.map((i) => e[i] - notes[i][0])).toEqual([480, 480, 480, 480]);
  });

  it('no sixteenth rest between notes an eighth apart, however short they sound', () => {
    const notes: N[] = [[0, 115, 48, false], [480, 590, 55, false], [960, 1080, 52, false], [1440, 1550, 55, false], [1920, 2400, 48, false]];
    expect(ends(notes, { evidence: halfValued(true) })).toEqual([480, 960, 1440, 1920, 2400]);
    expect(ends(notes)).toEqual([240, 720, 1200, 1680, 2400]);
  });

  it('an eighth with a sixteenth rest after it becomes a dotted eighth; a sixteenth before an eighth rest stays', () => {
    expect(ends([[0, 470, 72], [720, 960, 74], [960, 1900, 76]], { evidence: halfValued() })).toEqual([720, 960, 1920]);
    expect(ends([[0, 235, 50, false], [720, 960, 55, false], [960, 1900, 50, false]], { evidence: halfValued(true) })).toEqual([240, 960, 1920]);
  });

  it('an interval longer than a quarter keeps its rest: bass notes a half note apart, a chord a quarter and a 16th before the next onset', () => {
    const bass: N[] = [[0, 930, 36, false], [1920, 2850, 43, false], [3840, 4770, 36, false], [5760, 7600, 43, false]];
    expect(ends(bass, { evidence: halfValued(true) })).toEqual([960, 2880, 4800, 7680]);
    expect(ends([[0, 470, 64], [0, 480, 67], [1200, 1900, 69]], { evidence: halfValued() })).toEqual([480, 480, 1920]);
  });

  it('cut time: a half-note beat widens neither the reach nor the rest that is filled', () => {
    const quarters: N[] = [[0, 900, 72], [1920, 2820, 74], [3840, 4740, 76], [5760, 7600, 72]];
    expect(ends(quarters, { evidence: halfValued(), unit: 2 * BEAT })).toEqual([960, 2880, 4800, 7680]);
    expect(ends([[0, 235, 50, false], [720, 960, 55, false], [960, 1900, 50, false]], { evidence: halfValued(true), unit: 2 * BEAT })).toEqual([240, 960, 1920]);
  });

  it('compound beats: a quarter in a dotted-quarter interval is a dotted quarter, an eighth before two eighth rests stays', () => {
    const snap8 = (pos: number) => Math.round(pos / 480) * 480;
    const notes: N[] = [[0, 950, 72], [1440, 1910, 74], [2880, 4200, 72]];
    expect(ends(notes, { evidence: halfValued(), unit: 1440, reach: 1440, snap: snap8, minDur: 480 })).toEqual([1440, 1920, 4320]);
  });

  it('a note held over the next onset of its stream keeps its own end', () => {
    expect(ends([[0, 1400, 79], [480, 900, 67], [960, 1900, 69], [1440, 1880, 71]], { evidence: halfValued() })[0]).toBe(1440);
  });

  it('with unify a chord ends where most of its notes do', () => {
    const chord = (...shares: number[]): N[] => [...shares.map((sh, k): N => [0, sh * BEAT, 64 + 3 * k]), [960, 1900, 76]];
    expect(ends(chord(0.38, 0.41, 0.45), { evidence: halfValued(), unify: true }).slice(0, 3)).toEqual([960, 960, 960]);
    expect(ends(chord(0.38, 0.38, 0.45), { evidence: halfValued(), unify: true }).slice(0, 3)).toEqual([480, 480, 480]);
  });
});

describe('snapDurations: evidence of a half-value playback', () => {
  const chord: N[] = [[0, 470, 64], [0, 485, 67], [960, 1900, 69]];

  it('short sixteenths count when they stand apart from the legato ones, not as the tail jitter gives the legato cluster', () => {
    const tail = sixteenths(false, ...Array<number>(18).fill(0.45), ...Array<number>(12).fill(0.7), ...Array<number>(40).fill(0.95));
    expect(ends(chord, { evidence: tail })).toEqual([480, 480, 1920]);
    const apart = sixteenths(false, ...Array<number>(18).fill(0.45), ...Array<number>(8).fill(0.7), ...Array<number>(40).fill(0.95));
    expect(ends(chord, { evidence: apart })).toEqual([960, 960, 1920]);
  });

  it('a run faster than the grid is no evidence: notes a 32nd apart that the grid put on one slot sound all of their 32nd', () => {
    const run = Array.from({ length: 32 }, (_, k): N[] => {
      const s = 40 * BEAT + 240 * k;
      return [[s, s + 115, 40, false, s], [s, s + 240, 41, false, s + 120]];
    }).flat();
    expect(ends(chord, { evidence: run })).toEqual([480, 480, 1920]);
    expect(ends(chord, { evidence: run.map((n): N => [n[0], n[1], n[2], n[3]]) })).toEqual([960, 960, 1920]);
  });
});
