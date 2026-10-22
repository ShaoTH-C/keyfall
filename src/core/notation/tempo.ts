import { TPQ } from '../contracts.ts';
import type { RhythmResult, ScoreSource } from '../contracts.ts';

export function withTempo(source: ScoreSource, bpm: number): ScoreSource {
  const rhythm = source.rhythm;
  if (!rhythm || !(bpm > 0) || !rhythm.tempos.length) return source;
  const tempos = [...rhythm.tempos].sort((a, b) => a.tick - b.tick);
  const t0 = tempos[0].tick;
  const starts: number[] = [0];
  for (let i = 1; i < tempos.length; i++) {
    starts.push(starts[i - 1] + ((tempos[i].tick - tempos[i - 1].tick) * 60) / (tempos[i - 1].bpm * TPQ));
  }
  const rel = (tick: number): number => {
    let i = 0;
    while (i + 1 < tempos.length && tempos[i + 1].tick <= tick) i++;
    return starts[i] + ((tick - tempos[i].tick) * 60) / (tempos[i].bpm * TPQ);
  };
  const lags = rhythm.notes.map((n) => n.srcOnset - rel(n.start)).sort((a, b) => a - b);
  const origin = lags.length ? lags[lags.length >> 1] : 0;
  const tickAt = (sec: number): number => {
    const s = sec - origin;
    let i = 0;
    while (i + 1 < tempos.length && starts[i + 1] <= s) i++;
    return tempos[i].tick + ((s - starts[i]) * tempos[i].bpm * TPQ) / 60;
  };
  const at = (tick: number): number => origin + ((tick - t0) * 60) / (bpm * TPQ);
  const move = (sec: number): number => (Number.isFinite(sec) ? at(tickAt(sec)) : sec);

  const next: RhythmResult = {
    ...rhythm,
    tempos: [{ tick: t0, bpm }],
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
