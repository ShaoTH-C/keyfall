import { describe, expect, it } from 'vitest';
import { buildNotes } from '../../../../src/core/vision/notes/index.ts';
import { analyzeKeyLight, KEY_LIGHT, litColour } from '../../../../src/core/vision/notes/keylight.ts';
import { corroboration } from '../../../../src/core/vision/notes/fuse.ts';
import { rgbToOklab } from '../../../../src/core/color.ts';
import type { KeySeries } from '../../../../src/core/vision/types.ts';
import { otsu } from '../../../../src/core/vision/notes/stats.ts';
import type { DetectedNote } from '../../../../src/core/contracts.ts';
import type { BarRun } from '../../../../src/core/vision/types.ts';
import { matchNotes } from '../../../../tools/eval/metrics.ts';
import { bar, barsFrom, makeCalibration, makeRoll, synthKeys, twoHandPiece, type SynthNote } from './synth.ts';

const cal = makeCalibration();
const fps = 30;
const frame = 1 / fps;
const keyIndex = (m: number) => cal.keys.findIndex((k) => k.midi === m);
const on = (notes: DetectedNote[], pitch: number) => notes.filter((n) => n.pitch === pitch);
const pitches = (notes: DetectedNote[]) => notes.map((n) => n.pitch).sort((a, b) => a - b);

function build(notes: SynthNote[], o: { bars?: BarRun[]; occluded?: number[]; keys?: Parameters<typeof synthKeys>[2] } = {}) {
  const keys = synthKeys(cal, notes, { fps, ...o.keys });
  return buildNotes({ calibration: cal, keys, roll: makeRoll(cal, o.bars ?? [], o.occluded) });
}

describe('key light', () => {
  it('splits Otsu ties in the middle of the empty run', () => {
    const h = new Array(100).fill(0);
    h[10] = 500;
    h[11] = 300;
    h[80] = 40;
    expect(otsu(h)).toBeGreaterThan(40);
    expect(otsu(h)).toBeLessThan(52);
  });

  it('learns the idle colour of a key that is held most of the time', () => {
    const notes: SynthNote[] = [
      { pitch: 46, onset: 0.2, offset: 7.2, hand: 'L' },
      { pitch: 70, onset: 1, offset: 1.5, hand: 'R' },
      { pitch: 46, onset: 8, offset: 8.5, hand: 'L' },
    ];
    const keys = synthKeys(cal, notes, { fps, duration: 10 });
    const kl = analyzeKeyLight(cal, keys);
    expect(kl.idle[keyIndex(46) * 3]).toBeLessThan(0.3);
    const out = buildNotes({ calibration: cal, keys, roll: makeRoll(cal, []) });
    const bb = on(out.notes, 46);
    expect(bb.length).toBe(2);
    expect(Math.abs(bb[0].onset - 0.2)).toBeLessThanOrEqual(frame);
    expect(Math.abs(bb[0].offset - 7.2)).toBeLessThanOrEqual(frame);
  });

  it('keeps its own idle colour under a static overlay', () => {
    const notes: SynthNote[] = [
      { pitch: 99, onset: 1, offset: 2, hand: 'R' },
      { pitch: 100, onset: 3, offset: 3.6, hand: 'R' },
      { pitch: 60, onset: 1, offset: 2, hand: 'R' },
    ];
    const overlay = new Map([
      [98, 0.6],
      [99, 0.6],
      [100, 0.6],
    ]);
    const out = build(notes, { keys: { overlay, duration: 6 } });
    expect(pitches(out.notes)).toEqual([60, 99, 100]);
    const n99 = on(out.notes, 99)[0];
    expect(Math.abs(n99.onset - 1)).toBeLessThanOrEqual(frame);
    expect(Math.abs(n99.offset - 2)).toBeLessThanOrEqual(frame);
  });

  it('ignores frames where most keys change colour at once', () => {
    const notes: SynthNote[] = [{ pitch: 60, onset: 1, offset: 4, hand: 'R' }];
    const out = build(notes, { keys: { fade: [60, 66], duration: 5 } });
    expect(out.notes.length).toBe(1);
    expect(out.warnings.some((w) => w.includes('changed colour at once'))).toBe(true);
  });

  it('skips invalid frames', () => {
    const notes: SynthNote[] = [
      { pitch: 60, onset: 0.8, offset: 2, hand: 'R' },
      { pitch: 40, onset: 3, offset: 3.5, hand: 'L' },
    ];
    const out = build(notes, { keys: { invalid: [[30, 36]], duration: 5 } });
    expect(pitches(out.notes)).toEqual([40, 60]);
    expect(Math.abs(on(out.notes, 60)[0].offset - 2)).toBeLessThanOrEqual(frame);
  });
});

describe('corroboration for the hybrid', () => {
  it('lists roll seams and dips, key blinks and half blinks per pitch on the bar timeline', () => {
    const notes: SynthNote[] = [
      { pitch: 60, onset: 1, offset: 2, hand: 'R' },
      { pitch: 64, onset: 1, offset: 1.5, hand: 'R' },
      { pitch: 64, onset: 1.55, offset: 2, hand: 'R' },
      { pitch: 48, onset: 1, offset: 2, hand: 'L' },
    ];
    const bars = barsFrom(cal, notes, { jitter: 0 }).map((b) => (cal.keys[b.key].midi === 60 ? { ...b, dips: [{ t: 1.4, depth: 0.85, obs: 30 }] } : b));
    const ks = synthKeys(cal, notes, { fps, duration: 3 });
    const k48 = keyIndex(48);
    const i = Math.round(1.5 * fps);
    const first = analyzeKeyLight(cal, ks);
    const o = (i * ks.nKeys + k48) * 3;
    const idle = [first.idle[k48 * 3], first.idle[k48 * 3 + 1], first.idle[k48 * 3 + 2]];
    const lit = [ks.lab[o], ks.lab[o + 1], ks.lab[o + 2]];
    const dist = Math.hypot(lit[0] - idle[0], lit[1] - idle[1], lit[2] - idle[2]);
    const f = (0.5 * (1 + KEY_LIGHT.offRatio) * first.tOn[k48]) / dist;
    for (let ch = 0; ch < 3; ch++) ks.lab[o + ch] = idle[ch] + (lit[ch] - idle[ch]) * f;
    const kl = analyzeKeyLight(cal, ks);
    const corr = corroboration(cal, ks, makeRoll(cal, bars), kl);
    const near = (p: number, t: number) => (corr.get(p) ?? []).some((x) => Math.abs(x - t) <= 0.05);
    expect(near(60, 1.4)).toBe(true);
    expect(near(64, 1.52)).toBe(true);
    expect(near(48, 1.5)).toBe(true);
    expect(corr.get(60)?.some((x) => Math.abs(x - 1.5) <= 0.05)).toBeFalsy();
  });
});

describe('lit colour', () => {
  it("takes a long note's colour from the per-channel median, not the outlier-pulled mean", () => {
    const nKeys = cal.keys.length;
    const k = keyIndex(60);
    const n = 120;
    const white = rgbToOklab(233, 233, 233);
    const black = rgbToOklab(18, 18, 22);
    const times = new Float64Array(n);
    const lab = new Float32Array(n * nKeys * 3);
    for (let i = 0; i < n; i++) {
      times[i] = i / 30;
      for (let q = 0; q < nKeys; q++) {
        const base = cal.keys[q].black ? black : white;
        const o = (i * nKeys + q) * 3;
        lab[o] = base[0];
        lab[o + 1] = base[1];
        lab[o + 2] = base[2];
      }
      if (i >= 30 && i < 75) {
        const o = (i * nKeys + k) * 3;
        lab[o] = i < 62 ? 0.9 : 0.4;
        lab[o + 1] = white[1] + 0.12;
        lab[o + 2] = white[2];
      }
    }
    const ks: KeySeries = { nKeys, n, times, lab, invalid: new Uint8Array(n) };
    const kl = analyzeKeyLight(cal, ks);
    const was = KEY_LIGHT.medianColourSeconds;
    KEY_LIGHT.medianColourSeconds = 1;
    const med = litColour(ks, kl, k, 30, 74) as [number, number, number];
    KEY_LIGHT.medianColourSeconds = Infinity;
    const mean = litColour(ks, kl, k, 30, 74) as [number, number, number];
    KEY_LIGHT.medianColourSeconds = was;
    expect(med[0]).toBeGreaterThan(0.85);
    expect(mean[0]).toBeLessThan(0.82);
    expect(med[1]).toBeGreaterThan(0.1);
  });
});

describe('fusion', () => {
  it('keeps repeated notes apart with and without a key blink', () => {
    const notes: SynthNote[] = [
      { pitch: 64, onset: 1, offset: 1.5, hand: 'R' },
      { pitch: 64, onset: 1.52, offset: 2, hand: 'R' },
      { pitch: 67, onset: 1, offset: 1.5, hand: 'R' },
      { pitch: 67, onset: 1.5, offset: 2, hand: 'R' },
    ];
    const out = build(notes, { bars: barsFrom(cal, notes), keys: { duration: 3 } });
    expect(out.notes.length).toBe(4);
    const e = on(out.notes, 64);
    const g = on(out.notes, 67);
    expect(Math.abs(e[1].onset - 1.52)).toBeLessThan(0.01);
    expect(Math.abs(g[1].onset - 1.5)).toBeLessThan(0.01);
    expect(g[1].flags).toContain('restrike');
    for (const n of out.notes) expect(n.evidence).toEqual({ bar: true, keys: true, audio: false });
  });

  it('splits a bar at a clean key blink when the roll missed the junction', () => {
    const notes: SynthNote[] = [
      { pitch: 64, onset: 1, offset: 1.5, hand: 'R' },
      { pitch: 64, onset: 1.55, offset: 2, hand: 'R' },
    ];
    const merged: BarRun = { ...barsFrom(cal, notes, { jitter: 0 })[0], offset: 2 };
    const out = build(notes, { bars: [merged], keys: { duration: 3 } });
    expect(out.notes.length).toBe(2);
    expect(Math.abs(out.notes[0].offset - 1.5)).toBeLessThanOrEqual(frame);
    expect(Math.abs(out.notes[1].onset - 1.55)).toBeLessThanOrEqual(frame);
    expect(out.notes[1].flags).toEqual(expect.arrayContaining(['restrike', 'onset-from-keys']));
    expect(out.notes[0].flags).toContain('offset-from-keys');
  });

  it('takes notes from the keys where the lane was occluded', () => {
    const notes = twoHandPiece(10);
    const hidden = 72;
    const own: SynthNote[] = [
      { pitch: hidden, onset: 1.1, offset: 1.6, hand: 'R' },
      { pitch: hidden, onset: 2.3, offset: 2.9, hand: 'R' },
    ];
    const all = [...notes.filter((n) => n.pitch !== hidden), ...own];
    const bars = barsFrom(cal, all).filter((b) => b.key !== keyIndex(hidden));
    const out = build(all, { bars, occluded: [hidden] });
    const got = on(out.notes, hidden);
    expect(got.length).toBe(2);
    got.forEach((n, i) => {
      expect(Math.abs(n.onset - own[i].onset)).toBeLessThanOrEqual(frame);
      expect(Math.abs(n.offset - own[i].offset)).toBeLessThanOrEqual(frame);
      expect(n.flags).toContain('onset-from-keys');
      expect(n.evidence.bar).toBe(false);
    });
    expect(matchNotes(all, out.notes).f1).toBeGreaterThan(0.99);
  });

  it('relies on bars when the keys never light', () => {
    const notes = twoHandPiece(10);
    const out = build(notes, { bars: barsFrom(cal, notes), keys: { lit: false } });
    expect(out.notes.length).toBe(notes.length);
    expect(out.notes.every((n) => n.evidence.bar && !n.evidence.keys)).toBe(true);
    expect(out.warnings.some((w) => w.startsWith('keys do not light up'))).toBe(true);
    expect(matchNotes(notes, out.notes, { onsetTol: 0.01 }).f1).toBe(1);
  });

  it('builds notes from the keys alone when there are no bars', () => {
    const notes = twoHandPiece(12);
    const out = build(notes);
    expect(out.warnings[0]).toMatch(/no waterfall bars/);
    const m = matchNotes(notes, out.notes, { onsetTol: frame * 1.01 });
    expect(m.precision).toBe(1);
    expect(m.recall).toBeGreaterThan(0.95);
    expect(out.notes.every((n) => n.flags.includes('onset-from-keys') && n.onsetSigma <= frame)).toBe(true);
  });

  it('vetoes weak and strong bars on a key that stays dark in a lit style', () => {
    const notes = twoHandPiece(10);
    const bars = barsFrom(cal, notes);
    const free = (m: number, t0: number, t1: number) => !notes.some((n) => n.pitch === m && n.onset < t1 + 0.1 && n.offset > t0 - 0.1);
    const weakKey = [70, 71, 73, 75, 77].find((m) => free(m, 3, 3.3)) as number;
    const strongKey = [90, 91, 93, 95].find((m) => free(m, 5, 5.4)) as number;
    const extra = (m: number, t0: number, t1: number, coverage: number, observations: number): BarRun => ({ ...bars[0], key: keyIndex(m), onset: t0, offset: t1, coverage, observations, junctionBefore: false });
    const out = build(notes, { bars: [...bars, extra(weakKey, 3, 3.3, 0.5, 4), extra(strongKey, 5, 5.4, 0.9, 20)] });
    expect(on(out.notes, weakKey).filter((n) => n.onset > 2.9 && n.onset < 3.1)).toEqual([]);
    expect(on(out.notes, strongKey).filter((n) => Math.abs(n.onset - 5) < 0.01)).toEqual([]);
    expect(out.warnings.some((w) => w.includes('bars rejected'))).toBe(true);
    expect(matchNotes(notes, out.notes, { onsetTol: 0.01 }).f1).toBe(1);
  });

  it('keeps strong dark bars at low confidence when a whole hand does not light the keys', () => {
    const notes = twoHandPiece(12);
    const keys = synthKeys(cal, notes.filter((n) => n.hand === 'R'), { fps, duration: 13 });
    const out = buildNotes({ calibration: cal, keys, roll: makeRoll(cal, barsFrom(cal, notes)) });
    const left = notes.filter((n) => n.hand === 'L');
    const m = matchNotes(left, out.notes, { onsetTol: 0.01 });
    expect(m.recall).toBe(1);
    const leftOut = out.notes.filter((n) => left.some((l) => l.pitch === n.pitch && Math.abs(l.onset - n.onset) < 0.01));
    expect(leftOut.every((n) => n.confidence < 0.5 && !n.evidence.keys)).toBe(true);
    expect(matchNotes(notes, out.notes, { onsetTol: 0.01 }).f1).toBe(1);
  });

  it('rescues a clear key-only note in a healthy lane at low confidence', () => {
    const notes = twoHandPiece(10);
    const missing = notes.find((n) => n.hand === 'R' && n.onset > 3 && n.offset - n.onset > 0.3) as SynthNote;
    const bars = barsFrom(cal, notes).filter((b) => !(b.key === keyIndex(missing.pitch) && Math.abs(b.onset - missing.onset) < 0.01));
    const out = build(notes, { bars });
    const got = on(out.notes, missing.pitch).filter((n) => Math.abs(n.onset - missing.onset) <= frame);
    expect(got.length).toBe(1);
    expect(got[0].confidence).toBeLessThanOrEqual(0.5);
    expect(got[0].evidence.bar).toBe(false);
  });

  it('recovers a repeated note whose bar was missed while the key stayed lit', () => {
    const rep: SynthNote[] = [
      { pitch: 58, onset: 4, offset: 4.5, hand: 'R' },
      { pitch: 58, onset: 4.5, offset: 5.2, hand: 'R' },
    ];
    const notes = [...twoHandPiece(10).filter((n) => n.pitch !== 58), ...rep];
    const bars = barsFrom(cal, notes).filter((b) => !(b.key === keyIndex(58) && b.onset > 4.4));
    const got = on(build(notes, { bars }).notes, 58);
    expect(got.length).toBe(2);
    expect(Math.abs(got[1].onset - 4.5)).toBeLessThan(0.01);
    expect(Math.abs(got[1].offset - 5.2)).toBeLessThanOrEqual(frame);
    expect(got[1].flags).toEqual(expect.arrayContaining(['restrike', 'onset-from-keys']));
    expect(got[1].confidence).toBeLessThanOrEqual(0.5);
  });

  it('at 60 fps grows a bar over the lit stretch the roll lost, unless the key blinked or the roll dipped', () => {
    const held: SynthNote[] = [{ pitch: 58, onset: 4, offset: 5.2, hand: 'R' }];
    const rest = twoHandPiece(10).filter((n) => n.pitch !== 58);
    const whole = barsFrom(cal, [...rest, ...held]).filter((b) => b.key !== keyIndex(58));
    const lost = { ...bar(cal, 58, 4, 4.5), dips: undefined };
    const grown = on(build([...rest, ...held], { bars: [...whole, lost], keys: { fps: 60 } }).notes, 58);
    expect(grown.length).toBe(1);
    expect(Math.abs(grown[0].offset - 5.2)).toBeLessThanOrEqual(1 / 60);
    expect(grown[0].flags).toContain('offset-from-keys');
    const rep: SynthNote[] = [
      { pitch: 58, onset: 4, offset: 4.5, hand: 'R' },
      { pitch: 58, onset: 4.52, offset: 5.2, hand: 'R' },
    ];
    const blinked = on(build([...rest, ...rep], { bars: [...whole, bar(cal, 58, 4, 4.5)], keys: { fps: 60 } }).notes, 58);
    expect(blinked.length).toBe(2);
    expect(Math.abs(blinked[1].onset - 4.52)).toBeLessThanOrEqual(1 / 60);
    const dipped = { ...bar(cal, 58, 4, 4.5), dips: [{ t: 4.49, depth: 0.85, obs: 40 }] };
    expect(on(build([...rest, ...held], { bars: [...whole, dipped], keys: { fps: 60 } }).notes, 58).length).toBe(2);
  });

  it('ignores glow bleed into neighbours but keeps semitone chords', () => {
    const notes: SynthNote[] = [
      { pitch: 60, onset: 1, offset: 2, hand: 'R' },
      { pitch: 64, onset: 3, offset: 4, hand: 'R' },
      { pitch: 65, onset: 3, offset: 4, hand: 'R' },
      ...[78, 80, 82, 85, 87, 90].map((pitch, i) => ({ pitch, onset: 5 + 0.5 * i, offset: 5.4 + 0.5 * i, hand: 'R' as const })),
    ];
    for (const bars of [[], barsFrom(cal, notes)]) {
      const out = build(notes, { bars, keys: { bleed: 0.2, duration: 9 } });
      expect(pitches(out.notes)).toEqual([60, 64, 65, 78, 80, 82, 85, 87, 90]);
    }
  });

  it('drops strong glow that lights the dark neighbours in step with a note', () => {
    const notes: SynthNote[] = [
      ...[60, 62, 65, 67, 69].map((pitch, i) => ({ pitch, onset: 1 + 0.6 * i, offset: 1.5 + 0.6 * i, hand: 'R' as const })),
      ...[48, 52, 55].map((pitch, i) => ({ pitch, onset: 1 + 1.2 * i, offset: 2 + 1.2 * i, hand: 'L' as const })),
    ];
    const all = [...notes, { pitch: 66, onset: 2.8, offset: 3.3, hand: 'L' as const }];
    const out = build(all, { bars: barsFrom(cal, all, { colour: true }), keys: { bleed: 0.5, duration: 6 } });
    expect(pitches(out.notes)).toEqual(all.map((n) => n.pitch).sort((a, b) => a - b));
    expect(on(out.notes, 66)[0].evidence.bar).toBe(true);
  });

  it('rescues a co-lit chord note on a key the piece plays, not glow on one it hardly plays', () => {
    const chords: SynthNote[] = [];
    for (let i = 0; i < 10; i++) {
      chords.push({ pitch: 60, onset: 1 + 0.6 * i, offset: 1.5 + 0.6 * i, hand: 'R' });
      chords.push({ pitch: 64, onset: 1 + 0.6 * i, offset: 1.5 + 0.6 * i, hand: 'R' });
    }
    const rare: SynthNote = { pitch: 61, onset: 7.1, offset: 7.4, hand: 'R' };
    const notes = [...chords, rare];
    const bars = barsFrom(cal, notes).filter((b) => !(b.key === keyIndex(64) && Math.abs(b.onset - 4) < 0.05));
    const out = build(notes, { bars, keys: { bleed: 0.5, duration: 8 } });
    expect(on(out.notes, 64).length).toBe(10);
    expect(on(out.notes, 64).filter((n) => Math.abs(n.onset - 4) < 0.05)[0].confidence).toBeLessThanOrEqual(0.5);
    expect(on(out.notes, 61).length).toBe(1);
  });

  it("takes a strong late bar's onset from its own key light, not from a neighbour's glow before it", () => {
    const own: SynthNote[] = [
      { pitch: 60, onset: 2, offset: 2.5, hand: 'R' },
      { pitch: 61, onset: 2.2, offset: 2.7, hand: 'R' },
      ...[48, 52, 55].map((pitch, i) => ({ pitch, onset: 1 + 0.6 * i, offset: 1.5 + 0.6 * i, hand: 'L' as const })),
    ];
    const glow = on(build(own, { bars: barsFrom(cal, own, { jitter: 0 }), keys: { bleed: 0.35, duration: 4 } }).notes, 61);
    expect(glow.length).toBe(1);
    expect(Math.abs(glow[0].onset - 2.2)).toBeLessThanOrEqual(frame);
    const late = own.map((n) => (n.pitch === 61 ? { ...n, onset: 2.1 } : n.pitch === 60 ? { ...n, onset: 1, offset: 1.5 } : n));
    const bars = barsFrom(cal, late, { jitter: 0 }).map((b) => (b.key === keyIndex(61) ? { ...b, onset: 2.2 } : b));
    const fixed = on(build(late, { bars, keys: { bleed: 0.35, duration: 4 } }).notes, 61);
    expect(fixed.length).toBe(1);
    expect(Math.abs(fixed[0].onset - 2.1)).toBeLessThanOrEqual(frame);
    expect(fixed[0].flags).toContain('onset-from-keys');
  });

  it('cuts a bar where the key light fell to a neighbour glow between two strikes, not for one dim frame', () => {
    const two: SynthNote[] = [
      { pitch: 68, onset: 2, offset: 2.3, hand: 'R' },
      { pitch: 68, onset: 2.433, offset: 2.7, hand: 'R' },
      { pitch: 67, onset: 2.3, offset: 2.433, hand: 'R' },
    ];
    const merged = bar(cal, 68, 2, 2.7);
    const got = on(build(two, { bars: [merged, ...barsFrom(cal, two).filter((b) => b.key !== keyIndex(68))], keys: { bleed: 0.25, duration: 4 } }).notes, 68);
    expect(got.length).toBe(2);
    expect(Math.abs(got[1].onset - 2.433)).toBeLessThanOrEqual(frame);
    expect(got[1].flags).toContain('restrike');
    const one: SynthNote[] = [
      { pitch: 68, onset: 2, offset: 2.3, hand: 'R' },
      { pitch: 68, onset: 2.333, offset: 2.7, hand: 'R' },
      { pitch: 67, onset: 2.3, offset: 2.333, hand: 'R' },
    ];
    expect(on(build(one, { bars: [merged, ...barsFrom(cal, one).filter((b) => b.key !== keyIndex(68))], keys: { bleed: 0.25, duration: 4 } }).notes, 68).length).toBe(1);
  });

  it('cuts a bar at a deep roll dip at 30 fps, not at a shallow one and not at 60 fps', () => {
    const held: SynthNote = { pitch: 60, onset: 2, offset: 3, hand: 'R' };
    const rest = twoHandPiece(6).filter((n) => Math.abs(n.pitch - 60) > 2);
    const withDip = (depth: number) => [...barsFrom(cal, rest), { ...bar(cal, 60, 2, 3), dips: [{ t: 2.5, depth, obs: 40 }] }];
    const deep = on(build([...rest, held], { bars: withDip(0.72) }).notes, 60);
    expect(deep.map((n) => Math.round(n.onset * 100) / 100)).toEqual([2, 2.5]);
    expect(deep[1].flags).toContain('restrike');
    expect(deep[1].flags).not.toContain('onset-from-keys');
    expect(on(build([...rest, held], { bars: withDip(0.86) }).notes, 60).length).toBe(1);
    expect(on(build([...rest, held], { bars: withDip(0.72), keys: { fps: 60 } }).notes, 60).length).toBe(1);
  });

  it('keeps a semitone dyad of one hand as bar notes', () => {
    const notes: SynthNote[] = [
      { pitch: 64, onset: 1, offset: 2, hand: 'R' },
      { pitch: 65, onset: 1, offset: 2, hand: 'R' },
      { pitch: 70, onset: 3, offset: 4, hand: 'R' },
      { pitch: 71, onset: 3, offset: 4, hand: 'R' },
      ...[50, 53, 57].map((pitch, i) => ({ pitch, onset: 1 + i, offset: 1.8 + i, hand: 'L' as const })),
    ];
    const out = build(notes, { bars: barsFrom(cal, notes), keys: { bleed: 0.3, duration: 5 } });
    expect(pitches(out.notes)).toEqual(notes.map((n) => n.pitch).sort((a, b) => a - b));
    for (const p of [64, 65, 70, 71]) expect(on(out.notes, p)[0].confidence).toBeGreaterThan(0.6);
  });

  it('keeps a legato repeat apart when only a neighbour glow lights the hole', () => {
    const rep: SynthNote[] = [
      { pitch: 58, onset: 2, offset: 3.4, hand: 'L' },
      { pitch: 58, onset: 3.5, offset: 5, hand: 'L' },
    ];
    const notes = [...rep, { pitch: 59, onset: 2, offset: 5, hand: 'L' as const }, { pitch: 72, onset: 1, offset: 1.5, hand: 'R' as const }];
    const got = on(build(notes, { bars: barsFrom(cal, notes), keys: { bleed: 0.45, duration: 6 } }).notes, 58);
    expect(got.length).toBe(2);
    expect(Math.abs(got[1].onset - 3.5)).toBeLessThan(0.02);
    const held: SynthNote[] = [{ pitch: 58, onset: 2, offset: 5, hand: 'L' }, { pitch: 72, onset: 1, offset: 1.5, hand: 'R' }];
    const pieces = [...barsFrom(cal, held).filter((b) => b.key !== keyIndex(58)), { ...barsFrom(cal, held)[0], offset: 3.3 }, { ...barsFrom(cal, held)[0], onset: 3.45 }];
    expect(on(build(held, { bars: pieces, keys: { duration: 6 } }).notes, 58).length).toBe(1);
  });

  it('starts a bar that began in a neighbour glow where its own key lights', () => {
    const notes: SynthNote[] = [
      { pitch: 82, onset: 2, offset: 2.18, hand: 'R' },
      { pitch: 83, onset: 2.19, offset: 2.37, hand: 'R' },
      { pitch: 82, onset: 2.38, offset: 2.56, hand: 'R' },
      ...[50, 55, 59, 62].map((pitch, i) => ({ pitch, onset: 1 + 0.6 * i, offset: 1.5 + 0.6 * i, hand: 'L' as const })),
    ];
    const bars = barsFrom(cal, notes).filter((b) => !(b.key === keyIndex(82) && b.onset > 2.3));
    bars.push(bar(cal, 82, 2.19, 2.56));
    const got = on(build(notes, { bars, keys: { duration: 4 } }).notes, 82);
    expect(got.length).toBe(2);
    expect(Math.abs(got[1].onset - 2.38)).toBeLessThanOrEqual(frame);
    expect(got[1].flags).toContain('onset-from-keys');
  });

  it('marks notes already sounding when analysis started', () => {
    const notes: SynthNote[] = [
      { pitch: 60, onset: -0.5, offset: 1.2, hand: 'R' },
      { pitch: 48, onset: 2, offset: 2.5, hand: 'L' },
    ];
    const bars = barsFrom(cal, notes).map((b) => (b.onset < 0 ? { ...b, onset: 0, clippedStart: true } : b));
    for (const roll of [[], bars]) {
      const out = build(notes, { bars: roll, keys: { duration: 3 } });
      const n = on(out.notes, 60)[0];
      expect(n.flags).toContain('clipped-start');
      expect(Math.abs(n.offset - 1.2)).toBeLessThanOrEqual(frame);
    }
  });

  it('calibrates key-light lag from confirmed bars', () => {
    const notes = twoHandPiece(12);
    const missing = notes.find((n) => n.hand === 'R' && n.onset > 4 && n.offset - n.onset > 0.3) as SynthNote;
    const bars = barsFrom(cal, notes).filter((b) => !(b.key === keyIndex(missing.pitch) && Math.abs(b.onset - missing.onset) < 0.01));
    const out = build(notes, { bars, keys: { lag: 2 * frame } });
    const got = on(out.notes, missing.pitch).filter((n) => Math.abs(n.onset - missing.onset) < 0.1);
    expect(got.length).toBe(1);
    expect(Math.abs(got[0].onset - missing.onset)).toBeLessThanOrEqual(frame);
    expect(matchNotes(notes, out.notes, { onsetTol: 0.01 }).recall).toBeGreaterThan(0.98);
  });

  it('repairs overlapping bars on one lane', () => {
    const notes: SynthNote[] = [{ pitch: 60, onset: 1, offset: 2.5, hand: 'R' }];
    const [b] = barsFrom(cal, notes, { jitter: 0 });
    const out = build(notes, { bars: [{ ...b, offset: 2 }, { ...b, onset: 1.5, offset: 2.5 }], keys: { duration: 3 } });
    expect(out.notes.map((n) => [n.onset, n.offset])).toEqual([
      [1, 1.5],
      [1.5, 2.5],
    ]);
    expect(out.notes[1].flags).toContain('restrike');
  });

  it('flags weak bars, notes running past the end, and a 0.1 s drawing floor', () => {
    const notes: SynthNote[] = [];
    for (let i = 0; i < 30; i++) notes.push({ pitch: 60 + (i % 12), onset: 0.5 + 0.25 * i, offset: 0.5 + 0.25 * i + 0.1, hand: 'R' });
    for (let i = 0; i < 20; i++) notes.push({ pitch: 40 + (i % 10), onset: 0.5 + 0.4 * i, offset: 0.5 + 0.4 * i + 0.3 + 0.01 * i, hand: 'L' });
    notes.push({ pitch: 90, onset: 9, offset: 12, hand: 'R' });
    const bars = barsFrom(cal, notes, { jitter: 0 }).map((b) => (cal.keys[b.key].midi === 90 ? { ...b, offset: 10, clippedEnd: true } : b));
    bars[3] = { ...bars[3], coverage: 0.5 };
    const out = build(notes, { bars, keys: { lit: false, duration: 10 } });
    expect(out.notes.filter((n) => n.flags.includes('short-clamp')).length).toBe(30);
    expect(out.notes.filter((n) => n.flags.includes('low-coverage')).length).toBe(1);
    expect(on(out.notes, 90)[0].flags).toContain('clipped-end');
    expect(out.warnings.some((w) => w.includes('0.1 s minimum'))).toBe(true);
    const lit = build(notes, { bars, keys: { duration: 10 } });
    expect(lit.notes.some((n) => n.flags.includes('short-clamp'))).toBe(false);
  });

  it('copes with empty inputs', () => {
    const empty = buildNotes({ calibration: cal, keys: { nKeys: cal.keys.length, n: 0, times: new Float64Array(0), lab: new Float32Array(0), invalid: new Uint8Array(0) }, roll: makeRoll(cal, []) });
    expect(empty.notes).toEqual([]);
    expect(empty.colorScheme).toBe('single');
    const notes = twoHandPiece(4);
    const barsOnly = buildNotes({ calibration: cal, keys: { nKeys: cal.keys.length, n: 0, times: new Float64Array(0), lab: new Float32Array(0), invalid: new Uint8Array(0) }, roll: makeRoll(cal, barsFrom(cal, notes)) });
    expect(barsOnly.notes.length).toBe(notes.length);
    expect(() => buildNotes({ calibration: cal, keys: { nKeys: 5, n: 0, times: new Float64Array(0), lab: new Float32Array(0), invalid: new Uint8Array(0) }, roll: makeRoll(cal, []) })).toThrow();
  });

  it('sorts notes by onset, then pitch', () => {
    const notes = twoHandPiece(8);
    const out = build(notes, { bars: barsFrom(cal, notes) });
    for (let i = 1; i < out.notes.length; i++) {
      const a = out.notes[i - 1];
      const b = out.notes[i];
      expect(a.onset < b.onset || (a.onset === b.onset && a.pitch <= b.pitch)).toBe(true);
    }
  });
});

describe('hands end to end', () => {
  it('assigns hands from bar colours', () => {
    const notes = twoHandPiece(16);
    const out = build(notes, { bars: barsFrom(cal, notes, { colour: true }) });
    expect(out.colorScheme).toBe('hands');
    expect(out.clusters.map((c) => c.hand)).toEqual(['L', 'R']);
    const m = matchNotes(notes, out.notes, { onsetTol: 0.01 });
    expect(m.handAgreement).toBe(1);
    const conf = out.notes.map((n) => n.handConfidence).sort((a, b) => a - b);
    expect(conf[conf.length >> 1]).toBeGreaterThan(0.8);
  });

  it('assigns hands from lit keys when there are no bars', () => {
    const notes = twoHandPiece(16);
    const out = build(notes);
    expect(out.colorScheme).toBe('hands');
    expect(matchNotes(notes, out.notes, { onsetTol: 0.05 }).handAgreement).toBeGreaterThan(0.98);
  });

  it('splits a key handed from one hand to the other by its colour', () => {
    const notes: SynthNote[] = [
      { pitch: 60, onset: 1, offset: 1.5, hand: 'L' },
      { pitch: 60, onset: 1.5, offset: 2, hand: 'R' },
      ...twoHandPiece(8).filter((n) => n.pitch !== 60),
    ];
    const out = build(notes);
    const c = on(out.notes, 60).filter((n) => n.onset < 2.5);
    expect(c.map((n) => n.hand)).toEqual(['L', 'R']);
    expect(Math.abs(c[1].onset - 1.5)).toBeLessThanOrEqual(frame);
    expect(c[1].flags).toContain('restrike');
  });
});
