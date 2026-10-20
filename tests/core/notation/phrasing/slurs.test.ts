import { describe, expect, it } from 'vitest';
import type { Slur } from '../../../../src/core/contracts.ts';
import { analyzePhrasing, disjointSlurs } from '../../../../src/core/notation/phrasing/index.ts';
import { build, run, slurViolations } from './build.ts';
import type { Built, Spec } from './build.ts';

const go = (b: Built) => analyzePhrasing(b.notes, b.timed, b.grid);
const onStaff = (b: Built, slurs: Slur[], staff: 1 | 2) => slurs.filter((s) => b.notes[s.from].staff === staff);
const lh = (pitches: number[], from: number, dur: number) => run(pitches, from, dur, { staff: 2 });

describe('melody slurs', () => {
  it('one slur over each phrase that rests close on both sides', () => {
    const b = build([...run([72, 74, 76, 77, 79], 0, 1), ...run([77, 76, 74], 6, 0.5)]);
    expect(go(b).slurs).toEqual([{ from: 0, to: 4 }, { from: 5, to: 7 }]);
  });

  it('a written sixteenth of gap still joins, an eighth ends the phrase', () => {
    const close = build([{ p: 72, s: 0, d: 0.75 }, { p: 74, s: 1, d: 1 }, { p: 76, s: 2, d: 1 }], { bpm: 200 });
    expect(go(close).slurs).toEqual([{ from: 0, to: 2 }]);
    const apart = build([{ p: 72, s: 0, d: 0.5 }, { p: 74, s: 1, d: 1 }, { p: 76, s: 2, d: 1 }], { bpm: 200 });
    expect(go(apart).slurs).toEqual([{ from: 1, to: 2 }]);
  });

  it('a long note closes a phrase and the next one starts after it', () => {
    const b = build([...run([72, 74, 76, 77], 0, 0.5), { p: 79, s: 2, d: 2 }, ...run([77, 76, 74, 72], 4, 0.5)]);
    expect(go(b).slurs).toEqual([{ from: 0, to: 4 }, { from: 5, to: 8 }]);
    const lilt = build([...run([72, 74, 76], 0, 0.5), { p: 77, s: 1.5, d: 1.5 }, ...run([76, 74, 72], 3, 0.5)], { ts: [6, 8] });
    expect(go(lilt).slurs).toEqual([{ from: 0, to: 3 }, { from: 4, to: 6 }]);
  });

  it('a note under a quarter to the next onset is never long: a dotted eighth after sixteenths keeps the phrase', () => {
    const b = build([...run([72, 74, 76], 0, 0.25), { p: 77, s: 0.75, d: 0.75 }, ...run([76, 74, 72], 1.5, 0.5)]);
    expect(go(b).slurs).toEqual([{ from: 0, to: 6 }]);
  });

  it('a note sounding under half its time to the next onset ends the phrase; with no timing the written values keep it whole', () => {
    const detached = build([...run([72, 74, 76], 0, 0.25), { p: 77, s: 0.75, d: 0.25, gate: 0.4 }, ...run([79, 77, 76], 1, 0.25)]);
    expect(go(detached).slurs).toEqual([{ from: 0, to: 3 }, { from: 4, to: 6 }]);
    const lighter = build([...run([72, 74, 76], 0, 0.25), { p: 77, s: 0.75, d: 0.25, gate: 0.55 }, ...run([79, 77, 76], 1, 0.25)]);
    expect(go(lighter).slurs).toEqual([{ from: 0, to: 6 }]);
    expect(analyzePhrasing(detached.notes, [], detached.grid).slurs).toEqual([{ from: 0, to: 6 }]);
  });

  it('a gap over 0.12 s in the playing ends the phrase, however full the notes sound', () => {
    expect(go(build(run([72, 74, 76, 77], 0, 2, { gate: 0.9 }), { bpm: 60 })).slurs).toEqual([]);
    expect(go(build(run([72, 74, 76, 77], 0, 2), { bpm: 60 })).slurs).toEqual([{ from: 0, to: 3 }]);
  });

  it('a leap over an octave ends the phrase without a slur on either side, unless a long note closes it first', () => {
    expect(go(build(run([72, 74, 76, 89, 91, 93], 0, 1))).slurs).toEqual([]);
    const rest = build([...run([72, 74, 76], 0, 1), ...run([89, 91, 93], 4, 1)]);
    expect(go(rest).slurs).toEqual([{ from: 0, to: 2 }, { from: 3, to: 5 }]);
    const held = build([...run([72, 74, 76], 0, 0.5), { p: 77, s: 1.5, d: 2.5 }, ...run([91, 89, 88, 86], 4, 0.5)]);
    expect(go(held).slurs).toEqual([{ from: 0, to: 3 }, { from: 4, to: 7 }]);
  });

  it('a phrase that repeats a pitch on more than a third of its steps gets none', () => {
    expect(go(build(run([72, 72, 74, 76], 0, 1))).slurs).toEqual([{ from: 0, to: 3 }]);
    expect(go(build(run([72, 72, 74, 74, 76], 0, 1))).slurs).toEqual([]);
  });

  it('a phrase whose last onset is three bars or more after its first gets none', () => {
    const line = (n: number) => Array.from({ length: n }, (_, i) => 72 + [0, 2, 4, 5, 7, 5, 4, 2][i % 8]);
    expect(go(build(run(line(12), 0, 1))).slurs).toEqual([{ from: 0, to: 11 }]);
    expect(go(build(run(line(13), 0, 1))).slurs).toEqual([]);
    expect(go(build(run(line(9), 0, 1), { ts: [3, 4] })).slurs).toEqual([{ from: 0, to: 8 }]);
    expect(go(build(run(line(10), 0, 1), { ts: [3, 4] })).slurs).toEqual([]);
  });

  it('a pickup phrase runs across the first barline', () => {
    const b = build([...run([67, 69, 71], -0.75, 0.25), { p: 72, s: 0, d: 2 }], { pickupQ: 0.75 });
    expect(go(b).slurs).toEqual([{ from: 0, to: 3 }]);
  });

  it('the top note of a chord carries the slur', () => {
    const b = build([{ p: [67, 72], s: 0, d: 1 }, { p: [69, 74], s: 1, d: 1 }, { p: [71, 76], s: 2, d: 1 }]);
    expect(go(b).slurs).toEqual([{ from: 1, to: 5 }]);
  });
});

describe('counterpoint', () => {
  const upper = run([72, 74, 76, 77, 76, 74, 72, 71], 0, 0.5);
  const inner = run([64, 65, 67, 65], 0, 1, { staff: 1, voice: 2 });
  const bass = lh([48, 50, 52, 53, 52, 50, 48, 47], 0, 0.5);

  it('two lines moving by step about as often as each other, with a second voice in the upper staff: no slurs', () => {
    expect(go(build([...upper, ...inner, ...bass])).slurs).toEqual([]);
  });

  it('none without the second voice, over a melody by thirds, or over a slow, leaping or repeated-note bass', () => {
    expect(go(build([...upper, ...bass])).slurs).toEqual([{ from: 0, to: 7 }]);
    expect(go(build([...run([72, 76, 72, 76, 79, 76, 72, 76], 0, 0.5), ...inner, ...bass])).slurs).toEqual([{ from: 0, to: 7 }]);
    for (const lower of [lh([48, 47], 0, 2), lh([48, 55, 52, 55, 48, 55, 52, 55], 0, 0.5), lh(Array(8).fill(48), 0, 0.5)]) {
      expect(go(build([...upper, ...inner, ...lower])).slurs).toEqual([{ from: 0, to: 7 }]);
    }
  });
});

describe('left-hand sweeps', () => {
  it('a run of single notes sweeping an octave one way gets one slur, up and down included', () => {
    expect(go(build(lh([36, 43, 48, 52, 55], 0, 0.5))).slurs).toEqual([{ from: 0, to: 4 }]);
    expect(go(build(lh([36, 40, 43, 48, 52, 48, 43, 40], 0, 0.5))).slurs).toEqual([{ from: 0, to: 7 }]);
    expect(go(build(lh([48, 52, 55, 60], 0, 0.5))).slurs).toEqual([{ from: 0, to: 3 }]);
  });

  it('an Alberti bar, a narrow arpeggio, block chords and octave bounces get none', () => {
    expect(go(build(lh([48, 55, 52, 55, 48, 55, 52, 55], 0, 0.5))).slurs).toEqual([]);
    expect(go(build(lh([48, 52, 55, 59], 0, 0.5))).slurs).toEqual([]);
    expect(go(build([0, 1, 2, 3].map((s): Spec => ({ p: [36, 43, 48], s, d: 1 })))).slurs).toEqual([]);
    expect(go(build(lh([36, 48, 36, 48, 36, 48], 0, 0.5))).slurs).toEqual([]);
  });

  it('a chord, a rest, a repeated pitch or a leap over an octave ends the run', () => {
    expect(go(build([{ p: [36, 43], s: 0, d: 0.5 }, ...lh([48, 52, 55, 60, 64], 0.5, 0.5)])).slurs).toEqual([{ from: 2, to: 6 }]);
    expect(go(build(lh([36, 40, 43, 48, 52, 55], 0, 0.5))).slurs).toEqual([{ from: 0, to: 5 }]);
    expect(go(build([...lh([36, 40, 43], 0, 0.25), ...lh([48, 52, 55], 1, 0.25)])).slurs).toEqual([]);
    expect(go(build(lh([36, 40, 43, 43, 48, 52], 0, 0.5))).slurs).toEqual([]);
    expect(go(build(lh([36, 40, 43, 48, 52, 52, 48, 43], 0, 0.5))).slurs).toEqual([{ from: 0, to: 4 }]);
    expect(go(build(lh([36, 40, 55, 59], 0, 0.5))).slurs).toEqual([]);
  });

  it('a note held over an eighth to the next onset ends the run: a bass line in half notes is no sweep', () => {
    expect(go(build(lh([30, 35, 37, 49], 0, 2))).slurs).toEqual([]);
    expect(go(build(lh([30, 35, 37, 49], 0, 0.5))).slurs).toEqual([{ from: 0, to: 3 }]);
  });

  it('voice 2 on the lower staff neither joins nor breaks a run', () => {
    const b = build([...lh([36, 40, 43], 0, 0.5), ...run([60, 58], 0, 0.75, { staff: 2, voice: 2 }), ...lh([48, 52], 1.5, 0.5)]);
    expect(go(b).slurs).toEqual([{ from: 0, to: 6 }]);
  });

  it('a sweep whose last onset is two bars or more after its first gets none', () => {
    const up = Array.from({ length: 17 }, (_, i) => 26 + i * 2);
    expect(go(build(lh(up, 0, 0.5))).slurs).toEqual([]);
    expect(go(build(lh(up.slice(0, 16), 0, 0.5))).slurs).toEqual([{ from: 0, to: 15 }]);
  });
});

describe('slur invariants', () => {
  it('drops a slur that shares or nests a note with another on the staff', () => {
    const b = build(run([72, 74, 76, 77, 79, 81], 0, 1));
    const byId = new Map(b.notes.map((n) => [n.id, n]));
    expect(disjointSlurs([{ from: 0, to: 3 }, { from: 2, to: 5 }], byId)).toEqual({ slurs: [{ from: 0, to: 3 }], dropped: 1 });
    expect(disjointSlurs([{ from: 0, to: 3 }, { from: 3, to: 5 }], byId)).toEqual({ slurs: [{ from: 0, to: 3 }], dropped: 1 });
    expect(disjointSlurs([{ from: 0, to: 2 }, { from: 3, to: 5 }], byId).dropped).toBe(0);
    expect(disjointSlurs([{ from: 3, to: 0 }, { from: 0, to: 9 }], byId)).toEqual({ slurs: [], dropped: 2 });
  });

  it('melody and sweep slurs together never cover a note twice', () => {
    const melody = [...run([72, 74, 76, 77, 79, 77, 76], 0, 0.5), { p: 74, s: 3.5, d: 2.5 }, ...run([76, 77, 79, 81], 6, 0.5)];
    const b = build([...melody, ...[0, 4].flatMap((from) => lh([36, 43, 48, 52, 55, 60, 64, 67], from, 0.5))]);
    const r = go(b);
    expect(onStaff(b, r.slurs, 1)).toEqual([{ from: 0, to: 7 }, { from: 8, to: 11 }]);
    expect(onStaff(b, r.slurs, 2)).toEqual([{ from: 12, to: 19 }, { from: 20, to: 27 }]);
    expect(slurViolations(b.notes, r.slurs)).toBe(0);
  });
});
