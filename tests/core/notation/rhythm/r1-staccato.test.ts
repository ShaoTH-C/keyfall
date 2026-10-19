import { describe, expect, it } from 'vitest';
import { TPQ } from '../../../../src/core/contracts.ts';
import type { NoteInput } from '../../../../src/core/contracts.ts';
import { analyzeRhythm } from '../../../../src/core/notation/rhythm/index.ts';
import { rng } from './degrade.ts';

const SPQ = 0.75;
const PROG = [
  [60, 64, 67],
  [55, 59, 62],
  [57, 60, 64],
  [53, 57, 60],
];
const OPENING = 4;
const HALF = 0.45;
const WRITTEN = 0.95;

interface Texture {
  figure: number;
  chord: number;
  bassRests?: boolean;
  dyads?: boolean;
  breaths?: boolean;
  seed?: number;
}

function play(t: Texture, bars = 15): { input: NoteInput[]; role: string[] } {
  const r = rng(t.seed ?? 1);
  const input: NoteInput[] = [];
  const role: string[] = [];
  const add = (pitch: number, hand: 'L' | 'R', beat: number, dur: number, share: number, what: string) => {
    const on = beat * SPQ + 0.015 * (2 * r() - 1);
    input.push({ pitch, onset: on, offset: on + dur * SPQ * share, hand, onsetSigma: 0.002 });
    role.push(what);
  };
  for (let bar = 0; bar < OPENING; bar++) {
    const ch = PROG[bar % 4];
    for (const p of ch) add(p + 12, 'R', 4 * bar, 4, WRITTEN, 'opening');
    for (let k = 0; k < 4; k++) {
      const b = 4 * bar + k;
      for (const p of [ch[0] - 12, ch[2] - 12]) add(p, 'L', b, 0.25, t.figure, 'figure');
      add(ch[0] - 24, 'L', b + 0.25, 0.5, WRITTEN, 'opening');
      add(ch[1] - 12, 'L', b + 0.75, 0.25, WRITTEN, 'opening');
    }
  }
  const melody = [76, 74, 72, 74, 76, 79];
  for (let k = 0; k < bars; k++) {
    const bar = OPENING + k;
    const ch = PROG[bar % 4];
    const b0 = 4 * bar;
    for (const p of ch) add(p + 12, 'R', b0, 1, t.chord, 'chord');
    if (t.breaths && k % 2) {
      for (let j = 0; j < 2; j++) add(melody[j], 'R', b0 + 1 + j, 1, WRITTEN, j === 1 ? 'breath' : 'melody');
    } else if (t.dyads) {
      for (let j = 0; j < 12; j++) add(melody[j % 6], 'R', b0 + 1 + j / 4, 0.25, WRITTEN, 'melody');
    } else {
      for (let j = 0; j < 6; j++) add(melody[j], 'R', b0 + 1 + j / 2, 0.5, WRITTEN, 'melody');
    }
    if (t.bassRests) {
      add(ch[0] - 24, 'L', b0, 1, WRITTEN, 'bass');
      add(ch[2] - 24, 'L', b0 + 2, 1, WRITTEN, 'bass');
    } else if (t.dyads) {
      for (const j of [0, 2]) add(ch[0] - 24, 'L', b0 + j, 1, WRITTEN, 'root');
      for (const j of [1, 3]) {
        for (const p of [ch[1] - 12, ch[2] - 12]) add(p, 'L', b0 + j, 0.25, WRITTEN, 'dyad');
        add(ch[0] - 12, 'L', b0 + j + 0.5, 0.5, WRITTEN, 'root');
      }
    } else {
      add(ch[0] - 24, 'L', b0, 2, WRITTEN, 'root');
      add(ch[2] - 24, 'L', b0 + 2, 2, WRITTEN, 'root');
    }
  }
  for (const p of [36, 48, 64, 67, 72]) add(p, p < 60 ? 'L' : 'R', 4 * (OPENING + bars), 4, WRITTEN, 'final');
  return { input, role };
}

function written(t: Texture, what: string): number[] {
  const { input, role } = play(t);
  const r = analyzeRhythm(input, { title: 't' });
  expect(r.tempos[0].bpm).toBe(80);
  expect(r.timeSignature).toEqual([4, 4]);
  return r.notes.filter((n) => role[n.id] === what).map((n) => n.end - n.start);
}

describe('notes played short within a beat, by a playback that gives short notes half their value', () => {
  it('a chord sounding half of its quarter is a quarter', () => {
    for (const chord of [0.42, 0.5, 0.55]) {
      const v = written({ figure: HALF, chord }, 'chord');
      expect(v.length).toBe(45);
      expect(v.every((d) => d === TPQ)).toBe(true);
    }
  });

  it('a sixteenth dyad an eighth before the next note is an eighth, not a sixteenth and a sixteenth rest', () => {
    const v = written({ figure: HALF, chord: WRITTEN, dyads: true, seed: 2 }, 'dyad');
    expect(v.length).toBe(60);
    expect(v.every((d) => d === TPQ / 2)).toBe(true);
  });

  it('chords played clearly short keep their rests', () => {
    for (const chord of [0.25, 0.33]) {
      const v = written({ figure: HALF, chord, seed: 3 }, 'chord');
      expect(v.length).toBe(45);
      expect(v.every((d) => d < TPQ)).toBe(true);
    }
  });

  it('bass notes a half note apart played a quarter keep the quarter rest between them', () => {
    const v = written({ figure: HALF, chord: WRITTEN, bassRests: true, seed: 4 }, 'bass');
    expect(v.length).toBe(30);
    expect(v.every((d) => d === TPQ)).toBe(true);
  });

  it('a breath before the next phrase stays a rest', () => {
    const v = written({ figure: HALF, chord: WRITTEN, breaths: true, seed: 5 }, 'breath');
    expect(v.length).toBe(7);
    expect(v.every((d) => d === TPQ)).toBe(true);
  });

  it('reaches a quarter in 2/2 too: the half-note beat does not widen it to the bass notes a half note apart', () => {
    const { input, role } = play({ figure: HALF, chord: 0.5, bassRests: true, seed: 8 });
    const r = analyzeRhythm(input, { title: 't', timeSignature: [2, 2] });
    expect(r.timeSignature).toEqual([2, 2]);
    const of = (what: string) => r.notes.filter((n) => role[n.id] === what).map((n) => n.end - n.start);
    expect(of('chord').every((d) => d === TPQ)).toBe(true);
    expect(of('bass').length).toBe(30);
    expect(of('bass').every((d) => d === TPQ)).toBe(true);
  });
});

describe('notes played short within a beat, by a playback at written values', () => {
  it('a chord sounding half of its quarter is an eighth and an eighth rest', () => {
    const v = written({ figure: WRITTEN, chord: 0.5, seed: 6 }, 'chord');
    expect(v.length).toBe(45);
    expect(v.every((d) => d === TPQ / 2)).toBe(true);
  });

  it('a sixteenth dyad an eighth before the next note keeps its sixteenth rest', () => {
    const v = written({ figure: WRITTEN, chord: WRITTEN, dyads: true, seed: 7 }, 'dyad');
    expect(v.length).toBe(60);
    expect(v.every((d) => d === TPQ / 4)).toBe(true);
  });
});
