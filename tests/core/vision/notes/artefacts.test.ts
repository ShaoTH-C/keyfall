import { describe, expect, it } from 'vitest';
import { buildNotes } from '../../../../src/core/vision/notes/index.ts';
import type { DetectedNote } from '../../../../src/core/contracts.ts';
import type { BarRun } from '../../../../src/core/vision/types.ts';
import { matchNotes } from '../../../../tools/eval/metrics.ts';
import { bar, barsFrom, dropFrames, isBlack, makeCalibration, makeRoll, synthKeys, twoHandPiece, type SynthNote } from './synth.ts';

const cal = makeCalibration();
const fps = 30;
const frame = 1 / fps;
const keyIndex = (m: number) => cal.keys.findIndex((k) => k.midi === m);
const on = (notes: DetectedNote[], pitch: number) => notes.filter((n) => n.pitch === pitch);

function build(notes: SynthNote[], bars: BarRun[], o: { occluded?: number[]; keys?: Parameters<typeof synthKeys>[2] } = {}) {
  const keys = synthKeys(cal, notes, { fps, ...o.keys });
  return buildNotes({ calibration: cal, keys, roll: makeRoll(cal, bars, o.occluded) });
}

describe('false bars', () => {
  it('rejects lane bleed on a key that is never played', () => {
    const e6: SynthNote[] = Array.from({ length: 10 }, (_, i) => ({ pitch: 88, onset: 1 + i, offset: 1.4 + i, hand: 'R' as const }));
    const notes = [...twoHandPiece(11).filter((n) => Math.abs(n.pitch - 88) > 2), ...e6];
    const bleed = e6.map((n) => bar(cal, 87, n.onset + 0.01, n.offset - 0.014, { coverage: 0.86 }));
    const out = build(notes, [...barsFrom(cal, notes), ...bleed]);
    expect(on(out.notes, 87)).toEqual([]);
    expect(on(out.notes, 88).length).toBe(10);
  });

  it('rejects false black-key bars in a piece without black-key notes', () => {
    const notes = twoHandPiece(20).filter((n) => !isBlack(n.pitch));
    const fake = [49, 54, 58, 66, 70, 75].map((m, i) => bar(cal, m, 21 + 0.5 * i, 21.4 + 0.5 * i, { coverage: 0.9, lab: [0.33, 0.02, -0.01] }));
    const out = build(notes, [...barsFrom(cal, notes), ...fake], { keys: { duration: 25 } });
    expect(out.notes.filter((n) => isBlack(n.pitch))).toEqual([]);
    expect(matchNotes(notes, out.notes, { onsetTol: 0.01 }).f1).toBe(1);
  });

  it("rejects bars in the gaps between a key's own notes and takes those notes from the keys", () => {
    const held: SynthNote[] = [2, 3.2, 4.4, 7].map((t) => ({ pitch: 46, onset: t, offset: t + 1.14, hand: 'L' as const }));
    const notes = [...twoHandPiece(9).filter((n) => Math.abs(n.pitch - 46) > 2), ...held];
    const gaps = held.slice(0, -1).map((n, i) => bar(cal, 46, n.offset - 0.005, held[i + 1].onset - 0.008, { coverage: 0.93, observations: 40 }));
    const out = build(notes, [...barsFrom(cal, notes).filter((b) => b.key !== keyIndex(46)), ...gaps]);
    const got = on(out.notes, 46);
    expect(got.length).toBe(4);
    got.forEach((n, i) => {
      expect(Math.abs(n.onset - held[i].onset)).toBeLessThanOrEqual(frame);
      expect(Math.abs(n.offset - held[i].offset)).toBeLessThanOrEqual(frame);
    });
  });

  it('rejects weak bars that never reached the keys and keeps clearly drawn ones', () => {
    const notes = twoHandPiece(8);
    const late = [bar(cal, 100, 9.5, 9.9, { coverage: 0.55, observations: 9 }), bar(cal, 102, 9.6, 10.2, { coverage: 0.9, observations: 20, clippedEnd: true })];
    const out = build(notes, [...barsFrom(cal, notes), ...late], { keys: { duration: 9 } });
    expect(on(out.notes, 100)).toEqual([]);
    expect(on(out.notes, 102).length).toBe(1);
  });

  it('drops a strong bar first seen during the closing fade, keeps one past the end of the frames', () => {
    const notes = twoHandPiece(4);
    const fade = [bar(cal, 66, 4.6, 4.9, { coverage: 0.9, observations: 20 }), bar(cal, 70, 5.3, 5.6, { coverage: 0.9, observations: 20 })];
    const out = build(notes, [...barsFrom(cal, notes), ...fade], { keys: { duration: 5, fade: [Math.round(4.5 * fps), Math.round(5 * fps)] } });
    expect(on(out.notes, 66).filter((n) => n.onset > 4.5)).toEqual([]);
    expect(on(out.notes, 70).filter((n) => n.onset > 5).length).toBe(1);
  });

  it('drops a core-less sub-2-frame bar at the end of a long held note, keeps it with a core', () => {
    const held: SynthNote = { pitch: 60, onset: 1, offset: 4.6, hand: 'R' };
    const big = bar(cal, 60, 1, 4.5, { coverage: 0.95, observations: 147 });
    const makeOut = (sliverLab: [number, number, number]) => build([held], [big, bar(cal, 60, 4.52, 4.54, { coverage: 0.77, observations: 147, lab: sliverLab })], { keys: { duration: 5 } });
    const dropped = on(makeOut([NaN, NaN, NaN]).notes, 60);
    expect(dropped.length).toBe(1);
    expect(Math.abs(dropped[0].offset - 4.5)).toBeLessThanOrEqual(frame);
    expect(on(makeOut([0.8, -0.05, -0.05]).notes, 60).length).toBe(2);
  });
});

describe('broken bars', () => {
  const held: SynthNote = { pitch: 48, onset: 2, offset: 3.245, hand: 'L' };
  const notes = [...twoHandPiece(8).filter((n) => Math.abs(n.pitch - 48) > 0), held];
  const pieces = [bar(cal, 48, 2, 2.65, { coverage: 0.62 })];
  for (let t = 2.655; t < 3.24; t += 0.034) pieces.push(bar(cal, 48, t, Math.min(t + 0.022, 3.245), { coverage: 0.53 }));

  it('joins sub-frame pieces back into one note, with and without key light', () => {
    for (const lit of [true, false]) {
      const out = build(notes, [...barsFrom(cal, notes).filter((b) => b.key !== keyIndex(48)), ...pieces], { keys: { lit } });
      const got = on(out.notes, 48);
      expect(got.length).toBe(1);
      expect(Math.abs(got[0].onset - 2)).toBeLessThan(0.01);
      expect(Math.abs(got[0].offset - 3.245)).toBeLessThan(0.01);
      expect(out.warnings.some((w) => w.includes('short bar pieces joined'))).toBe(true);
    }
  });

  it('closes a long hole in a bar that the key stayed lit across', () => {
    const holed = [bar(cal, 48, 2, 2.6), bar(cal, 48, 2.85, 3.245)];
    const got = on(build(notes, [...barsFrom(cal, notes).filter((b) => b.key !== keyIndex(48)), ...holed]).notes, 48);
    expect(got.length).toBe(1);
    expect(Math.abs(got[0].offset - 3.245)).toBeLessThan(0.01);
  });

  it('joins weak pieces of a held note but keeps strong repeats without a blink apart', () => {
    const weak = [bar(cal, 48, 2, 2.3, { coverage: 0.55 }), bar(cal, 48, 2.31, 2.75, { coverage: 0.57 }), bar(cal, 48, 2.76, 3.245, { coverage: 0.56 })];
    const got = on(build(notes, [...barsFrom(cal, notes).filter((b) => b.key !== keyIndex(48)), ...weak]).notes, 48);
    expect(got.length).toBe(1);
    const rep: SynthNote[] = [
      { pitch: 48, onset: 2, offset: 2.6, hand: 'L' },
      { pitch: 48, onset: 2.6, offset: 3.245, hand: 'L' },
    ];
    const both = [...notes.filter((n) => n.pitch !== 48), ...rep];
    const split = on(build(both, barsFrom(cal, both)).notes, 48);
    expect(split.map((n) => Math.round(n.onset * 100) / 100)).toEqual([2, 2.6]);
  });

  it('extends a weak bar that covers only part of its note to the key edges', () => {
    const part = bar(cal, 48, 2.3, 2.9, { coverage: 0.6 });
    const got = on(build(notes, [...barsFrom(cal, notes).filter((b) => b.key !== keyIndex(48)), part]).notes, 48);
    expect(got.length).toBe(1);
    expect(Math.abs(got[0].onset - 2)).toBeLessThanOrEqual(frame);
    expect(Math.abs(got[0].offset - 3.245)).toBeLessThanOrEqual(frame);
    expect(got[0].flags).toEqual(expect.arrayContaining(['onset-from-keys', 'offset-from-keys']));
  });

  it('takes the note from the keys when only a sliver of its bar is left', () => {
    const sliver = bar(cal, 48, 3.24, 3.244, { coverage: 0.55, observations: 24 });
    const out = build(notes, [...barsFrom(cal, notes).filter((b) => b.key !== keyIndex(48)), sliver]);
    const got = on(out.notes, 48);
    expect(got.length).toBe(1);
    expect(Math.abs(got[0].onset - 2)).toBeLessThanOrEqual(frame);
    expect(Math.abs(got[0].offset - 3.245)).toBeLessThanOrEqual(frame);
  });
});

describe('timing', () => {
  it('starts a note sounding at the start of analysis at the key, not where the roll first saw it', () => {
    const notes: SynthNote[] = [
      { pitch: 60, onset: -0.5, offset: 1.2, hand: 'R' },
      { pitch: 48, onset: 2, offset: 2.5, hand: 'L' },
    ];
    const bars = barsFrom(cal, notes).map((b) => (b.onset < 0 ? { ...b, onset: 0.3, clippedStart: true } : b));
    const got = on(build(notes, bars, { keys: { duration: 3 } }).notes, 60);
    expect(got.length).toBe(1);
    expect(got[0].onset).toBe(0);
    expect(got[0].flags).toEqual(expect.arrayContaining(['clipped-start', 'onset-from-keys']));
    expect(got[0].flags).not.toContain('restrike');
  });

  it('calibrates a key-light lag of five frames without extra notes', () => {
    const notes = twoHandPiece(12);
    const m = matchNotes(notes, build(notes, barsFrom(cal, notes), { keys: { lag: 5 * frame } }).notes, { onsetTol: 0.01 });
    expect(m.precision).toBe(1);
    expect(m.recall).toBe(1);
  });

  it('keeps repeats in an occluded lane apart when the key light lags', () => {
    const rep: SynthNote[] = [
      { pitch: 72, onset: 1, offset: 1.5, hand: 'R' },
      { pitch: 72, onset: 1.53, offset: 2, hand: 'R' },
    ];
    const notes = [...twoHandPiece(8).filter((n) => n.pitch !== 72), ...rep];
    const got = on(build(notes, barsFrom(cal, notes), { occluded: [72], keys: { lag: 2 * frame } }).notes, 72);
    expect(got.length).toBe(2);
    got.forEach((n, i) => expect(Math.abs(n.onset - rep[i].onset)).toBeLessThan(0.01));
  });

  it('does not invent notes at the edges of dropped frames', () => {
    const notes = twoHandPiece(10);
    const long = notes.filter((n) => n.onset > 3 && n.offset - n.onset > 0.6);
    let keys = synthKeys(cal, notes, { fps });
    for (const n of long.slice(0, 3)) keys = dropFrames(keys, n.offset - 0.1, n.offset + 0.4);
    const out = buildNotes({ calibration: cal, keys, roll: makeRoll(cal, barsFrom(cal, notes)) });
    expect(matchNotes(notes, out.notes, { onsetTol: 0.01 }).f1).toBe(1);
  });

  it('treats unmeasured key colours as missing frames', () => {
    const notes: SynthNote[] = [
      { pitch: 60, onset: 1, offset: 2, hand: 'R' },
      { pitch: 60, onset: 6, offset: 7, hand: 'R' },
      { pitch: 40, onset: 6.5, offset: 7.5, hand: 'L' },
    ];
    const keys = synthKeys(cal, notes, { fps, duration: 10 });
    for (const m of [60, 40]) for (let i = 0; i < 150; i++) keys.lab.fill(NaN, (i * keys.nKeys + keyIndex(m)) * 3, (i * keys.nKeys + keyIndex(m)) * 3 + 3);
    const out = buildNotes({ calibration: cal, keys, roll: makeRoll(cal, []) });
    expect(out.notes.map((n) => [n.pitch, Math.round(n.onset * 10) / 10])).toEqual([
      [60, 6],
      [40, 6.5],
    ]);
  });
});
