import { TPQ } from '../../../../src/core/contracts.ts';
import type { Loudness, NoteInput, TimedNote } from '../../../../src/core/contracts.ts';
import { DB_PER_VELOCITY, loudnessFromVelocities } from '../../../../src/core/notation/dynamics/index.ts';

export const BPM = 120;
export const SEC_PER_TICK = 60 / BPM / TPQ;

export function gridFor(bars: number): { beatTicks: number; barTicks: number; pickupTicks: number; beats: number[] } {
  return { beatTicks: TPQ, barTicks: 4 * TPQ, pickupTicks: 0, beats: Array.from({ length: bars * 4 + 1 }, (_, i) => i * TPQ * SEC_PER_TICK) };
}

export function quarters(bars: number, chord: (bar: number) => number[] = () => [72], velocity: (bar: number) => number = () => 80): TimedNote[] {
  const out: TimedNote[] = [];
  for (let b = 0; b < bars; b++) {
    for (let q = 0; q < 4; q++) {
      for (const pitch of chord(b)) {
        const start = (b * 4 + q) * TPQ;
        out.push({ id: out.length, pitch, start, end: start + TPQ, hand: 'R', velocity: velocity(b), srcOnset: start * SEC_PER_TICK, srcOffset: (start + TPQ) * SEC_PER_TICK });
      }
    }
  }
  return out;
}

export const toInput = (notes: TimedNote[]): NoteInput[] => notes.map((n) => ({ pitch: n.pitch, onset: n.srcOnset, offset: n.srcOffset, velocity: n.velocity, hand: n.hand }));

// dB, 0 = velocity 127
export function heard(notes: NoteInput[], dbAt: (sec: number) => number): Loudness {
  return { ...loudnessFromVelocities(notes.map((n) => ({ ...n, velocity: 127 + dbAt(n.onset) / DB_PER_VELOCITY }))), source: 'audio' };
}
