import { describe, expect, it } from 'vitest';
import { TPQ } from '../../src/core/contracts.ts';
import type { NoteInput, RhythmResult } from '../../src/core/contracts.ts';
import { prepareScore } from '../../src/core/notation/index.ts';

const SPQ = 0.5;

function piece(hand: (pitch: number) => 'L' | 'R' | null): { notes: NoteInput[]; rhythm: RhythmResult } {
  const notes: NoteInput[] = [];
  const timed: RhythmResult['notes'] = [];
  const add = (pitch: number, beat: number, len: number) => {
    const h = hand(pitch);
    notes.push({ pitch, onset: beat * SPQ, offset: (beat + len) * SPQ, hand: h, velocity: 80 });
    timed.push({ id: timed.length, pitch, start: Math.round(beat * TPQ), end: Math.round((beat + len) * TPQ), hand: h, velocity: 80, srcOnset: beat * SPQ, srcOffset: (beat + len) * SPQ });
  };
  const melody = [67, 65, 64, 62, 60, 59, 57, 59];
  for (let bar = 0; bar < 8; bar++) {
    for (let b = 0; b < 4; b++) add([36, 43, 38, 41][(bar + b) % 4], 4 * bar + b, 1);
    for (let k = 0; k < 8; k++) add(melody[(k + bar) % 8], 4 * bar + k / 2, 0.5);
  }
  const rhythm: RhythmResult = {
    regime: 'quantised',
    beats: Array.from({ length: 33 }, (_, i) => i * SPQ),
    beatTicks: TPQ,
    timeSignature: [4, 4],
    pickupTicks: 0,
    tempos: [{ tick: 0, bpm: 120 }],
    notes: timed,
    quantizeErrorMs: 0,
    measures: 8,
    alternatives: [],
    warnings: [],
  };
  return { notes, rhythm };
}

describe('imported files and the staff split', () => {
  it('splits a file without hands by the staff model, so the melody under middle C stays in the right hand', () => {
    const { notes, rhythm } = piece(() => null);
    const d = prepareScore({ notes, rhythm }, { title: 't' });
    expect(d.staffSource).not.toBe('hands');
    const melody = d.notes.filter((n) => n.pitch >= 57 && n.pitch <= 67);
    expect(melody.filter((n) => n.staff === 1).length / melody.length).toBeGreaterThan(0.9);
  });

  it('lets the learned prior decide a line the rules cannot place: one hand around middle C', () => {
    const notes: NoteInput[] = [];
    const timed: RhythmResult['notes'] = [];
    const line = [60, 62, 64, 62];
    for (let i = 0; i < 32; i++) {
      const pitch = line[i % 4];
      notes.push({ pitch, onset: i * SPQ, offset: (i + 1) * SPQ, hand: null, velocity: 80 });
      timed.push({ id: i, pitch, start: i * TPQ, end: (i + 1) * TPQ, hand: null, velocity: 80, srcOnset: i * SPQ, srcOffset: (i + 1) * SPQ });
    }
    const { rhythm } = piece(() => null);
    const r = { ...rhythm, notes: timed };
    const treble = (p: number) => prepareScore({ notes, rhythm: r, handPrior: new Float32Array(notes.length).fill(p) }, { title: 't' }).notes.filter((n) => n.staff === 1).length;
    expect(treble(0.98)).toBeGreaterThan(treble(0.02));
  });

  it('keeps the hands of a file that gives every note one', () => {
    const { notes, rhythm } = piece((p) => (p >= 48 ? 'R' : 'L'));
    const d = prepareScore({ notes, rhythm, handPrior: new Float32Array(notes.length).fill(0.02) }, { title: 't' });
    expect(d.staffSource).toBe('hands');
    expect(d.notes.every((n) => n.staff === (n.pitch >= 48 ? 1 : 2))).toBe(true);
  });
});
