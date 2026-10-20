import { describe, expect, it } from 'vitest';
import type { NoteInput } from '../../../../src/core/contracts.ts';
import { readMidi, type MidiFile } from '../../../../src/core/midi/index.ts';
import { buildScore } from '../../../../src/core/notation/index.ts';
import { buildTimeline } from '../../../../src/web/player/timeline.ts';
import { degrade } from './degrade.ts';
import { makePiece } from './fixtures.ts';

const seconds = (midi: MidiFile, tick: number) => {
  let s = 0;
  let at = 0;
  let us = 500000;
  for (const t of midi.tempos) {
    if (t.tick >= tick) break;
    s += ((t.tick - at) * us) / (midi.ppq * 1e6);
    at = t.tick;
    us = t.usPerQuarter;
  }
  return s + ((tick - at) * us) / (midi.ppq * 1e6);
};

function score(seed: number) {
  const piece = makePiece({ tempo: 80, time: [4, 4], bars: 16, seed });
  const d = degrade(piece, { seed, jitterMs: 15, gate: [0.85, 1] });
  const input: NoteInput[] = d.input.map((n) => ({ ...n, onsetSigma: 0.002 }));
  const lastBeat = Math.max(...piece.notes.map((n) => n.beat));
  input.forEach((n, i) => {
    if (Math.abs(piece.notes[d.truth[i]].beat - lastBeat) < 1e-9) n.offset = n.onset + 6;
  });
  return buildScore(input, { title: 't' });
}

describe('the final chord held 6 s', () => {
  it('carries the fermata on its notes, and the score MIDI holds them 6 s', () => {
    for (const seed of [1, 2, 3]) {
      const out = score(seed);
      const last = Math.max(...out.model.notes.map((n) => n.start));
      const written = out.model.notes.filter((n) => n.start === last);
      expect(written.length).toBe(5);
      expect(written.every((n) => n.fermata && Math.abs(n.fermata.seconds - 6) < 0.1)).toBe(true);
      const midi = readMidi(out.midi);
      const notes = midi.tracks.flatMap((t) => t.notes);
      const lastOn = Math.max(...notes.map((n) => n.start));
      const chord = notes.filter((n) => n.start === lastOn);
      expect(chord.length).toBe(5);
      for (const n of chord) expect(Math.abs(seconds(midi, n.end) - seconds(midi, n.start) - 6)).toBeLessThan(0.1);
    }
  });

  it('sounds 6 s in the app player too', () => {
    for (const seed of [1, 2, 3]) {
      const tl = buildTimeline(score(seed).model);
      const last = Math.max(...tl.notes.map((n) => n.start));
      const chord = tl.notes.filter((n) => Math.abs(n.start - last) < 1e-6);
      expect(chord.length).toBe(5);
      for (const n of chord) expect(Math.abs(n.end - n.start - 6)).toBeLessThan(0.1);
    }
  });
});
