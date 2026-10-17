import { TPQ } from '../contracts.ts';
import type { NoteInput, ScoreOptions, ScoreResult } from '../contracts.ts';
import { toRawMidi, toScoreMidi } from '../midi/index.ts';
import { toMusicXml } from './engrave/index.ts';
import { assignPitch } from './pitch/index.ts';
import { analyzeRhythm } from './rhythm/index.ts';

export function buildScore(notes: NoteInput[], opts: ScoreOptions): ScoreResult {
  const rhythm = analyzeRhythm(notes, opts);
  const model = assignPitch(rhythm, opts);
  const key = model.keys[0] ?? { tick: 0, fifths: 0, mode: 'major' as const };
  return {
    model,
    musicxml: toMusicXml(model),
    midi: toScoreMidi(model),
    midiRaw: toRawMidi(notes, opts.title),
    summary: {
      tempo: rhythm.tempos[0]?.bpm ?? 120,
      timeSignature: rhythm.timeSignature,
      keyFifths: key.fifths,
      mode: key.mode,
      pickupQuarters: rhythm.pickupTicks / TPQ,
      measures: model.measures,
      notes: model.notes.length,
      regime: rhythm.regime,
      quantizeErrorMs: rhythm.quantizeErrorMs,
    },
    alternatives: rhythm.alternatives,
    warnings: rhythm.warnings,
  };
}
