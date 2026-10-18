import { expect } from 'vitest';
import { TPQ, type RhythmResult } from '../../../src/core/contracts.ts';

function seconds(tempos: RhythmResult['tempos'], origin: number, tick: number): number {
  let s = 0;
  let at = origin;
  let bpm = tempos[0].bpm;
  for (const t of tempos.slice(1)) {
    if (t.tick >= tick) break;
    s += ((t.tick - at) * 60) / (bpm * TPQ);
    at = t.tick;
    bpm = t.bpm;
  }
  return s + ((tick - at) * 60) / (bpm * TPQ);
}

export function expectConsistent(r: RhythmResult, o: { onsets?: boolean; endTick?: number } = {}): void {
  const bar = (r.timeSignature[0] * 4 * TPQ) / r.timeSignature[1];
  const origin = r.pickupTicks ? -r.pickupTicks : 0;
  expect(r.notes.map((n) => n.id)).toEqual(r.notes.map((_, i) => i));
  expect(r.notes.every((n, i) => i === 0 || n.start > r.notes[i - 1].start || (n.start === r.notes[i - 1].start && n.pitch >= r.notes[i - 1].pitch))).toBe(true);
  expect(r.notes.every((n) => n.start >= origin && n.end > n.start && Number.isInteger(n.start) && Number.isInteger(n.end))).toBe(true);
  expect(r.pickupTicks).toBeLessThan(bar);
  expect(r.tempos[0].tick).toBe(origin);

  const last = Math.max(o.endTick ?? 0, ...r.notes.map((n) => n.end));
  expect(r.measures).toBe((r.pickupTicks ? 1 : 0) + Math.max(1, Math.ceil(last / bar - 1e-9)));

  const maxEnd = Math.max(0, ...r.notes.map((n) => n.end));
  const first = Math.floor(-r.pickupTicks / r.beatTicks);
  expect(r.beats.length).toBe(Math.floor(maxEnd / r.beatTicks) - first + 1);
  r.beats.forEach((b, i) => expect(b).toBeCloseTo(seconds(r.tempos, origin, (first + i) * r.beatTicks), 6));
  if (o.onsets === false) return;
  for (const n of r.notes) {
    expect(n.srcOnset).toBeCloseTo(seconds(r.tempos, origin, n.start), 6);
    expect(n.srcOffset).toBeCloseTo(seconds(r.tempos, origin, n.end), 6);
  }
}
