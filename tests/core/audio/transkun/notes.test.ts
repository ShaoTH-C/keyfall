import { describe, expect, it } from 'vitest';
import type { NoteInput, TranscribedAudio } from '../../../../src/core/contracts.ts';
import { audioToSource } from '../../../../src/core/audio/transkun/notes.ts';

const note = (pitch: number, onset: number, offset: number, velocity = 70): NoteInput => ({ pitch, onset, offset, velocity, hand: null });
const audio = (notes: NoteInput[], pedal: { on: number; off: number }[]): TranscribedAudio => ({ notes, pedal, soft: [], backend: 'native', ms: 1, segments: 2 });

describe('audioToSource', () => {
  it('holds a note released under the pedal until the pedal comes up', () => {
    const src = audioToSource(audio([note(60, 0, 0.4), note(64, 0.1, 0.3)], [{ on: 0.2, off: 1.5 }]));
    expect(src.notes.map((n) => n.offset)).toEqual([1.5, 1.5]);
    expect(src.pedal).toEqual([{ on: 0.2, off: 1.5 }]);
  });

  it('stops at the next strike of the same key', () => {
    const src = audioToSource(audio([note(60, 1, 1.2), note(60, 0, 0.3), note(62, 0, 0.3)], [{ on: 0, off: 2 }]));
    expect(src.notes.map((n) => [n.onset, n.offset])).toEqual([
      [1, 2],
      [0, 1],
      [0, 2],
    ]);
  });

  it('leaves keys released with the pedal up, or before it went down', () => {
    const src = audioToSource(audio([note(60, 0, 0.5), note(62, 1, 1.4), note(64, 2, 2.5)], [{ on: 0.6, off: 1.2 }, { on: 2.5, off: 3 }]));
    expect(src.notes.map((n) => n.offset)).toEqual([0.5, 1.4, 3]);
  });

  it('keeps the heard velocity, no hand, and marks the onsets as sharp', () => {
    const [n] = audioToSource(audio([note(60, 0, 0.5, 97)], [])).notes;
    expect(n).toEqual({ pitch: 60, onset: 0, offset: 0.5, velocity: 97, hand: null, onsetSigma: 0.005, confidence: 1 });
  });
});
