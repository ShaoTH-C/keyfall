import { describe, expect, it } from 'vitest';
import type { QNote, ScoreModel } from '../../../../src/core/contracts.ts';
import { assignPitch } from '../../../../src/core/notation/pitch/index.ts';
import { DEFAULT_VOICE_PARAMS, assignVoices } from '../../../../src/core/notation/pitch/voices.ts';
import type { VoiceNote } from '../../../../src/core/notation/pitch/voices.ts';
import { texture } from '../../../../tools/eval/score-quality-voices.ts';
import { rhythm, voiceViolations } from './build.ts';
import type { N } from './build.ts';

const Q = 960;
const v = (pitch: number, s: number, e: number): VoiceNote => ({ pitch, start: s * Q, end: e * Q });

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

  it('an accompaniment line stays in voice 2 through a beat where it moves with the melody', () => {
    const ns = [v(66, 0, 0.5), v(61, 0, 1), v(66, 0.5, 1), v(68, 0.5, 1), v(61, 1, 2), v(66, 1, 2), v(61, 2, 4), v(66, 2, 4), v(71, 3.5, 4)];
    const r = assignVoices(ns, 2, Q);
    expect([r.voice[1], r.voice[4], r.voice[6]]).toEqual([2, 2, 2]);
    expect(r.end).toEqual(ns.map((n) => n.end));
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
    expect(r.voice.slice(0, 3)).toEqual([1, 2, 1]);
    expect(r.end).toEqual(ns.map((n) => n.end));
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
