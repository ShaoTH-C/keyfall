import { TPQ } from '../contracts.ts';
import type { RhythmResult, ScoreSource } from '../contracts.ts';

export function withTempo(source: ScoreSource, bpm: number): ScoreSource {
  const rhythm = source.rhythm;
  if (!rhythm || !(bpm > 0) || !rhythm.tempos.length) return source;
  const tempos = [...rhythm.tempos].sort((a, b) => a.tick - b.tick);
  if (tempos.length === 1 && tempos[0].bpm === bpm) return source;
  const origin = rhythm.pickupTicks ? -rhythm.pickupTicks : 0;
  const starts = [((tempos[0].tick - origin) * 60) / (tempos[0].bpm * TPQ)];
  for (let i = 1; i < tempos.length; i++) starts.push(starts[i - 1] + ((tempos[i].tick - tempos[i - 1].tick) * 60) / (tempos[i - 1].bpm * TPQ));
  const tickAt = (sec: number): number => {
    let lo = 0;
    let hi = tempos.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= sec) lo = mid;
      else hi = mid - 1;
    }
    return tempos[lo].tick + ((sec - starts[lo]) * tempos[lo].bpm * TPQ) / 60;
  };
  const move = (sec: number): number => (Number.isFinite(sec) ? ((tickAt(sec) - origin) * 60) / (bpm * TPQ) : sec);

  const next: RhythmResult = {
    ...rhythm,
    tempos: [{ tick: origin, bpm }],
    beats: rhythm.beats.map(move),
    notes: rhythm.notes.map((n) => ({ ...n, srcOnset: move(n.srcOnset), srcOffset: move(n.srcOffset) })),
  };
  return {
    ...source,
    rhythm: next,
    notes: source.notes.map((n) => ({ ...n, onset: move(n.onset), offset: move(n.offset) })),
    ...(source.pedal ? { pedal: source.pedal.map((p) => ({ on: move(p.on), off: move(p.off) })) } : {}),
  };
}
