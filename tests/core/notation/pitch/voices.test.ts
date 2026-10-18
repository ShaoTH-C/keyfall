import { describe, expect, it } from 'vitest';
import type { QNote, ScoreModel } from '../../../../src/core/contracts.ts';
import { assignPitch } from '../../../../src/core/notation/pitch/index.ts';
import { DEFAULT_VOICE_PARAMS, assignVoices } from '../../../../src/core/notation/pitch/voices.ts';
import type { VoiceNote } from '../../../../src/core/notation/pitch/voices.ts';
import { texture } from '../../../../tools/eval/score-quality-voices.ts';
import { rhythm, voiceViolations } from './build.ts';
import type { N } from './build.ts';
import { REAL, at, barNotes, noteAt, realModel, voicesIn } from './real-bars.ts';

const Q = 960;
const v = (pitch: number, s: number, e: number): VoiceNote => ({ pitch, start: s * Q, end: e * Q });
const d = (spec: [number, number, number][]): VoiceNote[] => spec.map(([pitch, s, len]) => ({ pitch, start: Math.round(s * Q), end: Math.round((s + len) * Q) }));
const bar4 = (t: number) => Math.floor(t / (4 * Q));

function sharedChords(notes: VoiceNote[], r: ReturnType<typeof assignVoices>): number {
  let n = 0;
  const starts = new Set(notes.map((x) => x.start));
  for (const s of starts) {
    const one = notes.map((_, i) => i).filter((i) => notes[i].start === s && r.voice[i] === 1);
    const two = notes.map((_, i) => i).filter((i) => notes[i].start === s && r.voice[i] === 2);
    if (one.length && two.length && r.end[one[0]] === r.end[two[0]]) n++;
  }
  return n;
}

function violations(notes: VoiceNote[], r: ReturnType<typeof assignVoices>): number {
  let bad = 0;
  for (const voice of [1, 2]) {
    const idx = notes.map((_, i) => i).filter((i) => !r.dropped[i] && r.voice[i] === voice);
    idx.sort((a, b) => notes[a].start - notes[b].start);
    for (let k = 1; k < idx.length; k++) {
      const a = idx[k - 1];
      const b = idx[k];
      if (notes[a].start === notes[b].start ? r.end[a] !== r.end[b] : r.end[a] > notes[b].start) bad++;
    }
  }
  for (let i = 0; i < notes.length; i++) if (r.end[i] <= notes[i].start) bad++;
  return bad;
}

describe('assignVoices', () => {
  it('keeps block chords and a plain melody in one voice', () => {
    const ns = [v(60, 0, 1), v(64, 0, 1), v(67, 0, 1), v(62, 1, 2), v(65, 1, 2), v(71, 2, 4)];
    const r = assignVoices(ns, 2, Q);
    expect(r.voice).toEqual([1, 1, 1, 1, 1, 1]);
    expect(r.end).toEqual(ns.map((n) => n.end));
  });

  it('writes a held melody note over a moving inner part as two voices, upper first', () => {
    const ns = [v(76, 0, 2), v(67, 0, 1), v(69, 1, 2), v(72, 2, 4), v(64, 2, 4)];
    const r = assignVoices(ns, 2, Q);
    expect(r.voice.slice(0, 3)).toEqual([1, 2, 2]);
    expect(r.end).toEqual(ns.map((n) => n.end));
    const later = [v(76, 2, 4), v(67, 2, 3), v(69, 3, 4), v(72, 4, 6), v(64, 4, 6)];
    const r2 = assignVoices(later, 2, Q, undefined, (t) => Math.floor(t / (4 * Q)));
    expect(r2.voice).toEqual([1, 2, 2, 1, 1]);
    expect(r2.end).toEqual(later.map((n) => n.end));
  });

  it('puts a bass pedal under a moving figure into voice 2', () => {
    const ns = [v(36, 0, 4), v(48, 0, 1), v(52, 1, 2), v(55, 2, 3), v(52, 3, 4)];
    const r = assignVoices(ns, 2, Q);
    expect(r.voice).toEqual([2, 1, 1, 1, 1]);
  });

  it('trims legato overlaps instead of opening a second voice', () => {
    const ns = [60, 62, 64, 65].map((p, i) => ({ pitch: p, start: i * Q, end: (i + 1) * Q + 120 }));
    const r = assignVoices(ns, 2, Q);
    expect(r.voice).toEqual([1, 1, 1, 1]);
    expect(r.end).toEqual([Q, 2 * Q, 3 * Q, 4 * Q + 120]);
  });

  it('an accompaniment line stays in voice 2 under the melody; a chord in the melody\'s rhythm is one chord', () => {
    const ns = [v(66, 0, 0.5), v(61, 0, 1), v(66, 0.5, 1), v(68, 0.5, 1), v(61, 1, 2), v(66, 1, 2), v(61, 2, 4), v(66, 2, 4), v(71, 3.5, 4)];
    const r = assignVoices(ns, 2, Q);
    expect([r.voice[1], r.voice[4], r.voice[6]]).toEqual([2, 1, 2]);
    expect(r.end).toEqual(ns.map((n) => n.end));
    const unmerged = assignVoices(ns, 2, Q, { ...DEFAULT_VOICE_PARAMS, mergeMax: 0 });
    expect([unmerged.voice[1], unmerged.voice[4], unmerged.voice[6]]).toEqual([2, 2, 2]);
  });

  it('keeps a held melody octave whole over inner chords instead of cutting its top note', () => {
    const s = Q / 4;
    const ns = [
      { pitch: 73, start: 0, end: 3 * s },
      { pitch: 85, start: 0, end: 3 * s },
      { pitch: 78, start: s, end: 3 * s },
      { pitch: 80, start: s, end: 3 * s },
      { pitch: 73, start: 3 * s, end: 4 * s },
      { pitch: 85, start: 3 * s, end: 4 * s },
    ];
    const r = assignVoices(ns, 2, Q);
    expect(r.end).toEqual(ns.map((n) => n.end));
    expect([r.voice[0], r.voice[1]]).toEqual([1, 1]);
    expect([r.voice[2], r.voice[3]]).toEqual([2, 2]);
  });

  it('a voice-2 part does not go on alone under a silent voice 1', () => {
    const s = Q / 4;
    const ns = [[85, 7, 9], [80, 8, 9], [73, 10, 14], [68, 14, 18], [73, 16, 18]].map(([pitch, a, b]) => ({ pitch, start: a * s, end: b * s }));
    const r = assignVoices(ns, 2, Q, undefined, (t) => Math.floor(t / (4 * Q)));
    expect(r.voice).toEqual([1, 2, 1, 2, 1]);
    expect(r.end).toEqual([9 * s, 9 * s, 14 * s, 16 * s, 18 * s]);
  });

  it('voice 2 ending with its bar does not claim its register in the next bar', () => {
    const s = Q / 4;
    const ns = [[78, 14, 16], [74, 15, 15.5], [76, 15.5, 16], [69, 20, 24]].map(([pitch, a, b]) => ({ pitch, start: a * s, end: b * s }));
    const r = assignVoices(ns, 2, Q, undefined, (t) => Math.floor(t / (4 * Q)));
    expect(r.voice.slice(0, 3)).toEqual([1, 2, 2]);
    expect(r.end).toEqual(ns.map((n) => n.end));
  });

  it('a lone voice-2 chord under a note tied over the bar line goes to voice 1 and cuts the tie', () => {
    const s = Q / 4;
    const bar = (t: number) => Math.floor(t / (4 * Q));
    const ns = [
      [84, 0, 4], [67, 0, 8], [86, 4, 8], [88, 8, 12], [86, 12, 15], [77, 15, 18], [89, 15, 18],
      [79, 16, 18], [81, 16, 18], [88, 20, 23], [91, 23, 25], [89, 25, 26], [88, 26, 30], [86, 30, 32],
    ].map(([pitch, a, b]) => ({ pitch, start: a * s, end: b * s }));
    const r = assignVoices(ns, 2, Q, undefined, bar);
    expect(ns.filter((_, i) => r.voice[i] === 2 && r.end[i] > 16 * s)).toEqual([]);
    expect([r.voice[7], r.voice[8], r.end[5], r.end[6]]).toEqual([1, 1, 16 * s, 16 * s]);
    expect(r.voice[1]).toBe(2);
    expect(violations(ns, r)).toBe(0);
    const before = assignVoices(ns, 2, Q, { ...DEFAULT_VOICE_PARAMS, fold: 0 }, bar);
    expect([before.voice[7], before.voice[8], before.end[5]]).toEqual([2, 2, 18 * s]);
  });

  it('a short voice-2 chord that continues an inner line from the bar before stays in voice 2', () => {
    const s = Q / 4;
    const ns = [
      [84, 0, 4], [67, 0, 8], [86, 4, 8], [69, 8, 16], [88, 8, 12], [86, 12, 15], [77, 15, 18], [89, 15, 18],
      [79, 16, 18], [81, 16, 18], [88, 20, 23], [91, 23, 25], [89, 25, 26], [88, 26, 30], [86, 30, 32],
    ].map(([pitch, a, b]) => ({ pitch, start: a * s, end: b * s }));
    const r = assignVoices(ns, 2, Q, undefined, (t) => Math.floor(t / (4 * Q)));
    expect([r.voice[8], r.voice[9], r.end[6], r.end[7]]).toEqual([2, 2, 18 * s, 18 * s]);
  });

  it('does not fold voice 2 under a note held two beats or more', () => {
    const bar = (t: number) => Math.floor(t / (4 * Q));
    const held = [v(84, 0, 2), v(76, 1 / 8, 1 / 2), v(83, 2, 3), v(81, 3, 4)];
    const r = assignVoices(held, 2, Q, undefined, bar);
    expect(r.voice).toEqual([1, 2, 1, 1]);
    expect(r.end).toEqual(held.map((n) => n.end));
    const tied = [v(79, 0, 1), v(81, 1, 2), v(83, 2, 3), v(84, 3.5, 5.5), v(72, 4, 4.5), v(83, 5.5, 6), v(81, 6, 7), v(79, 7, 8)];
    const t = assignVoices(tied, 2, Q, undefined, bar);
    expect(t.voice[4]).toBe(2);
    expect(t.end).toEqual(tied.map((n) => n.end));
  });

  it('folding a bar leaves the voice-2 line of the bar before as it was', () => {
    const bar = (t: number) => Math.floor(t / (4 * Q));
    const head = [v(84, 0, 2), v(83, 2, 4.25), v(76, 0, 0.5), v(74, 0.5, 1), v(72, 1, 1.5), v(71, 1.5, 2), v(72, 2, 3), v(74, 3, 4.25)];
    const tail = [v(86, 4.25, 4.5), v(84, 4.5, 5), v(83, 5, 5.5), v(81, 5.5, 6), v(79, 6, 6.75), v(72, 6.25, 6.75), v(77, 6.75, 7), v(76, 7, 8)];
    for (const ns of [[...head, ...tail], [...head, v(71, 3.5, 4), ...tail]]) {
      const r = assignVoices(ns, 2, Q, undefined, bar);
      const off = assignVoices(ns, 2, Q, { ...DEFAULT_VOICE_PARAMS, fold: 0 }, bar);
      const inBar0 = ns.map((_, i) => i).filter((i) => ns[i].start < 4 * Q);
      expect(inBar0.map((i) => [r.voice[i], r.end[i]])).toEqual(inBar0.map((i) => [off.voice[i], off.end[i]]));
      expect(violations(ns, r)).toBe(0);
    }
  });

  it('folds voice 2 under a held dotted eighth', () => {
    const ns = [v(80, 0, 0.5), v(82, 0.5, 1), v(85, 1, 1.75), v(76, 1.25, 1.75), v(83, 1.75, 2), v(80, 2, 3), v(78, 3, 4)];
    const r = assignVoices(ns, 2, Q, undefined, (t) => Math.floor(t / (4 * Q)));
    expect(r.voice).toEqual([1, 1, 1, 1, 1, 1, 1]);
    expect(r.end[2]).toBe(1.25 * Q);
    expect(violations(ns, r)).toBe(0);
  });

  it('the fold leaves no overlaps or empty notes on random input over bar lines', () => {
    let seed = 11;
    const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    for (let trial = 0; trial < 200; trial++) {
      const barLen = [4, 3, 1.5, 6][trial % 4] * Q;
      const pickup = [0, Q / 2, barLen + Q / 4][trial % 3];
      const step = [Q / 4, Q / 3, Q / 8][trial % 3];
      const bar = (t: number) => Math.ceil(pickup / barLen) + Math.floor(t / barLen);
      const ns: VoiceNote[] = [];
      for (let k = 0; k < 40; k++) {
        const s = -pickup + Math.floor((rand() * (4 * barLen + pickup)) / step) * step;
        ns.push({ pitch: 55 + Math.floor(rand() * 30), start: s, end: s + [1, 2, 3, 4, 6, 8, 16][Math.floor(rand() * 7)] * step });
      }
      expect(violations(ns, assignVoices(ns, 2, Q, undefined, bar))).toBe(0);
    }
  });

  it('merges a voice-2 chord that starts and ends with a voice-1 chord into it', () => {
    const ns = d([
      [74, -0.25, 0.75], [86, -0.25, 0.75], [77, 0, 0.5], [80, 0, 0.5], [70, 0.5, 0.5], [82, 0.5, 0.5],
      [68, 1, 0.5], [74, 1, 0.5], [77, 1, 0.5], [80, 1, 0.5], [70, 1.5, 0.25], [82, 1.5, 0.25], [68, 1.75, 0.75], [80, 1.75, 0.75],
      [70, 2, 0.5], [73, 2, 0.5], [66, 2.5, 0.5], [78, 2.5, 0.5], [70, 3, 0.5], [78, 3, 0.5], [82, 3, 0.5],
      [77, 3.5, 0.5], [80, 3.5, 1], [68, 3.5, 1], [70, 3.5, 1],
      [77, 4, 0.5], [66, 4.5, 0.5], [78, 4.5, 0.5], [66, 5, 0.5], [71, 5, 0.5], [75, 5, 0.5], [78, 5, 0.5], [64, 5.5, 0.5], [76, 5.5, 0.5],
    ]);
    const r = assignVoices(ns, 2, Q, undefined, bar4);
    expect(violations(ns, r)).toBe(0);
    expect(sharedChords(ns, r)).toBe(0);
    expect([21, 22, 23, 24].map((i) => [r.voice[i], r.end[i]])).toEqual([[1, 4 * Q], [1, 4 * Q], [1, 4 * Q], [1, 4 * Q]]);
    expect(ns.filter((_, i) => r.voice[i] === 2 && ns[i].start >= 4 * Q)).toEqual([]);
    const off = assignVoices(ns, 2, Q, { ...DEFAULT_VOICE_PARAMS, mergeMax: 0 }, bar4);
    expect(sharedChords(ns, off)).toBeGreaterThan(0);
  });

  it('lengthens a melody note to the chord struck with it when only a rest would follow', () => {
    const ns = d([
      [78, 0, 0.5], [61, 0, 1], [66, 0, 1], [78, 1, 0.5], [80, 1.5, 0.25], [85, 1.75, 0.5],
      [56, 2, 1], [61, 2, 1], [66, 2, 1], [85, 2.25, 0.25], [85, 2.5, 0.25], [85, 2.75, 0.25], [87, 3, 0.25], [82, 3.25, 0.75],
    ]);
    const r = assignVoices(ns, 2, Q, undefined, bar4);
    expect(violations(ns, r)).toBe(0);
    expect([r.voice[0], r.voice[1], r.voice[2], r.end[0]]).toEqual([1, 1, 1, Q]);
    expect([r.voice[6], r.voice[7], r.voice[8]]).toEqual([2, 2, 2]);
    const full = assignVoices(ns, 2, Q, { ...DEFAULT_VOICE_PARAMS, lengthen: 1 }, bar4);
    expect([full.voice[1], full.voice[2], full.end[0]]).toEqual([2, 2, Q / 2]);
  });

  it('keeps a stepwise run of sixteenths that leads into the melody in voice 1', () => {
    const ns = d([
      [58, 0, 1], [61, 0, 1], [70, 0, 1], [66, 0.5, 0.25], [68, 0.75, 0.25], [68, 1, 0.75], [58, 1, 1], [61, 1, 1],
      [66, 1.75, 0.25], [66, 2, 0.25], [61, 2, 1], [68, 2.25, 0.25], [68, 2.5, 0.5], [58, 3, 1], [61, 3, 1], [66, 3, 1], [68, 3.5, 0.25], [70, 3.75, 0.5],
    ]);
    const r = assignVoices(ns, 2, Q, undefined, bar4);
    expect(violations(ns, r)).toBe(0);
    expect([r.voice[3], r.voice[4], r.voice[5]]).toEqual([1, 1, 1]);
    const off = assignVoices(ns, 2, Q, { ...DEFAULT_VOICE_PARAMS, lead: 0 }, bar4);
    expect([off.voice[3], off.voice[4]]).toEqual([2, 2]);
  });

  it('ends a voice-2 note tied into a bar with no other voice 2 at the bar line', () => {
    const ns = d([[88, 0, 3], [73, 1, 0.5], [71, 1.5, 0.5], [85, 3, 1], [68, 3.5, 1], [70, 4, 1], [73, 4, 1], [66, 5, 1], [70, 5, 1], [68, 6, 2]]);
    const r = assignVoices(ns, 2, Q, undefined, bar4);
    expect(violations(ns, r)).toBe(0);
    expect([r.voice[4], r.end[4]]).toEqual([2, 4 * Q]);
    expect(ns.filter((_, i) => r.voice[i] === 2 && ns[i].start >= 4 * Q)).toEqual([]);
    const off = assignVoices(ns, 2, Q, { ...DEFAULT_VOICE_PARAMS, fold: 0 }, bar4);
    expect([off.voice[4], off.end[4]]).toEqual([2, 4.5 * Q]);
  });

  it('folds a quarter chord under a melody note tied in from the bar before, cutting the tie at the bar line', () => {
    const ns = d([
      [78, 1, 0.75], [85, 1.75, 0.5], [61, 2, 1], [66, 2, 1], [82, 2.25, 0.25], [80, 2.5, 1], [80, 3.5, 1],
      [61, 4, 1], [66, 4, 1], [82, 4.5, 2.25], [78, 6.75, 0.25], [80, 7, 0.75], [78, 7.75, 0.25],
    ]);
    const r = assignVoices(ns, 2, Q, undefined, bar4);
    expect(violations(ns, r)).toBe(0);
    expect(ns.filter((_, i) => r.voice[i] === 2 && ns[i].start >= 4 * Q)).toEqual([]);
    expect([r.end[6], r.end[7], r.end[8]]).toEqual([4 * Q, 4.5 * Q, 4.5 * Q]);
  });

  it('folds a quarter chord struck in a voice-1 rest when the next melody note leaves it half its value', () => {
    const ns = d([[61, 0, 0.5], [66, 0, 0.5], [61, 0.5, 0.5], [66, 0.5, 0.5], [61, 1, 1], [66, 1, 1], [61, 2, 1], [66, 2, 1], [61, 3, 1], [66, 3, 1], [71, 3.5, 0.5]]);
    const r = assignVoices(ns, 2, Q, undefined, bar4);
    expect(violations(ns, r)).toBe(0);
    expect(r.voice).toEqual(ns.map(() => 1));
    expect([r.end[8], r.end[9]]).toEqual([3.5 * Q, 3.5 * Q]);
  });

  it('truncates when only one voice is allowed', () => {
    const ns = [48, 55, 60, 64].map((p, i) => ({ pitch: p, start: i * 480, end: 4 * Q }));
    const r = assignVoices(ns, 1, Q);
    expect(r.voice).toEqual([1, 1, 1, 1]);
    expect(r.end).toEqual([480, 960, 1440, 4 * Q]);
  });

  it('drops same-pitch duplicates and cuts same-pitch overlaps', () => {
    const ns = [v(60, 0, 2), v(60, 0, 1), v(60, 1, 3)];
    const r = assignVoices(ns, 2, Q);
    expect(r.dropped).toEqual([false, true, false]);
    expect(r.end[0]).toBe(Q);
    expect(violations(ns, r)).toBe(0);
  });

  it('never leaves overlaps inside a voice on random dense input', () => {
    let seed = 7;
    const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    for (let trial = 0; trial < 30; trial++) {
      const ns: VoiceNote[] = [];
      for (let k = 0; k < 40; k++) {
        const s = Math.floor(rand() * 32) * 240;
        ns.push({ pitch: 48 + Math.floor(rand() * 30), start: s, end: s + (1 + Math.floor(rand() * 8)) * 240 });
      }
      for (const mv of [1, 2] as const) expect(violations(ns, assignVoices(ns, mv, Q))).toBe(0);
    }
  });
});

describe('score-quality-voices texture', () => {
  it('counts bars from the pickup bar', () => {
    const note = (id: number, start: number): QNote => ({
      id,
      pitch: 60,
      start,
      end: start + Q / 2,
      staff: 1,
      voice: 2,
      velocity: 80,
      spelling: { step: 'C', alter: 0, octave: 4 },
    });
    const notes = [note(0, -Q), note(1, 0)];
    const m: ScoreModel = { title: 't', timeSignature: [4, 4], pickupTicks: Q, measures: 2, tempos: [], keys: [], notes, clefs: [], ottavas: [] };
    expect(texture(m).barsRH).toBe(2);
  });
});

describe.skipIf(!REAL.length)('real target bars (score review 2026-10-18, findings 2, 3, 4, 16)', () => {
  for (const { name } of REAL) {
    it(`${name}: no voice-2 chord shares a voice-1 chord's onset and end; bars 31, 36, 79, 84, 85 are one voice`, () => {
      const m = realModel(name);
      expect([m.timeSignature, m.pickupTicks]).toEqual([[4, 4], 0]);
      const byStart = new Map<string, { one: QNote[]; two: QNote[] }>();
      for (const n of m.notes) {
        const k = `${n.staff}:${n.start}`;
        const x = byStart.get(k) ?? { one: [], two: [] };
        (n.voice === 1 ? x.one : x.two).push(n);
        byStart.set(k, x);
      }
      const shared = [...byStart.values()].filter((x) => x.one.length && x.two.length && x.one[0].end === x.two[0].end);
      expect(shared).toEqual([]);
      for (const bar of [31, 36, 79, 84, 85]) expect([bar, voicesIn(m, bar, 1)]).toEqual([bar, [1]]);
      const last = barNotes(m, 35, 1).filter((n) => n.start === at(35, 3.5));
      expect(last.length).toBeGreaterThanOrEqual(4);
      expect(new Set(last.map((n) => `${n.voice}:${n.end}`)).size).toBe(1);
    });

    it(`${name}: the melody's sixteenth pair in bars 7 and 15 is voice 1, and bar 80's downbeat chord carries the melody note`, () => {
      const m = realModel(name);
      for (const bar of [7, 15]) {
        expect([bar, noteAt(m, 66, at(bar, 0.5))?.voice, noteAt(m, 68, at(bar, 0.75))?.voice]).toEqual([bar, 1, 1]);
      }
      const chord = [61, 66, 78].map((p) => noteAt(m, p, at(80, 0)));
      expect(chord.map((n) => n?.voice)).toEqual([1, 1, 1]);
      expect(chord.map((n) => n?.end)).toEqual([at(80, 1), at(80, 1), at(80, 1)]);
    });
  }
});

describe('voices in the score model', () => {
  it('gives the engraver non-overlapping chords per voice for pedal-style input', () => {
    const ns: N[] = [];
    for (let bar = 0; bar < 4; bar++) {
      [36, 43, 48, 52, 55, 52, 48, 43].forEach((p, i) => ns.push([p, bar * 4 + i / 2, 4 - i / 2, 'L']));
      [72, 74, 76, 79].forEach((p, i) => ns.push([p, bar * 4 + i, 1.5, 'R']));
    }
    for (const maxVoicesPerStaff of [1, 2] as const) {
      const m = assignPitch(rhythm(ns), { title: 't', maxVoicesPerStaff });
      expect(voiceViolations(m)).toBe(0);
      if (maxVoicesPerStaff === 1) expect(m.notes.every((q) => q.voice === 1)).toBe(true);
    }
  });
});
