import { TPQ } from '../contracts.ts';
import type {
  ArrangeContext,
  ArrangeEdit,
  ArrangeNote,
  ArrangeOptions,
  ArrangementReport,
  NoteInput,
  PrepareScore,
  RenderDraft,
  ScoreDraft,
  ScoreOptions,
  ScoreResult,
  StaffedNote,
} from '../contracts.ts';
import { arrange, rhythmContext } from '../arrange/index.ts';
import { toRawMidi, toScoreMidi } from '../midi/index.ts';
import { toMusicXml } from './engrave/index.ts';
import { detectChords } from './harmony/index.ts';
import { finishPitch, splitStaves } from './pitch/index.ts';
import { analyzeRhythm } from './rhythm/index.ts';

const OMITTED = '#9AA0A6';
const CHANGED = '#2F6FED';
const NO_ARRANGE: ArrangeOptions = { level: 0 };

export const prepareScore: PrepareScore = (source, opts) => {
  const rhythm = source.rhythm ?? analyzeRhythm(source.notes, opts);
  if (source.rhythm && rhythm.notes.length && rhythm.notes.every((n) => n.hand)) {
    const notes = rhythm.notes
      .filter((n) => n.end > n.start)
      .map((n): StaffedNote => ({ ...n, staff: (n.hand === 'R') !== !!opts.swapHands ? 1 : 2 }));
    return { opts, source, rhythm, notes, staffSource: 'hands', warnings: [...rhythm.warnings] };
  }
  const split = splitStaves(rhythm, opts);
  return { opts, source, rhythm, notes: split.notes, staffSource: split.source, warnings: [...rhythm.warnings, ...split.warnings] };
};

export function transposedFifths(fifths: number, semis: number): number {
  let f = ((((fifths + 7 * semis) % 12) + 12) % 12);
  if (f > 6) f -= 12;
  if (f === 6 && fifths < 0) f = -6;
  return f;
}

function context(draft: ScoreDraft): ArrangeContext {
  return { ...rhythmContext(draft.rhythm), staffSource: draft.staffSource };
}

const toArrange = (n: StaffedNote, confidence?: number): ArrangeNote => ({
  id: n.id,
  pitch: n.pitch,
  start: n.start,
  end: n.end,
  staff: n.staff,
  velocity: n.velocity,
  ...(typeof confidence === 'number' ? { confidence } : {}),
});

export const renderDraft: RenderDraft = (draft, arrangeOpts = NO_ARRANGE) => {
  const shift = arrangeOpts.transpose ?? 0;
  const opts = shift && draft.opts.keyFifths !== undefined ? { ...draft.opts, keyFifths: transposedFifths(draft.opts.keyFifths, shift) } : draft.opts;
  const base = shift ? draft.notes.map((n) => ({ ...n, pitch: n.pitch + shift })) : draft.notes;
  const ctx = context(draft);
  const ar = arrange(
    base.map((n) => toArrange(n, draft.source.notes[n.id]?.confidence ?? undefined)),
    ctx,
    arrangeOpts,
  );
  const byId = new Map(base.map((n) => [n.id, n]));
  const kept: StaffedNote[] = ar.notes.map((n) => ({ ...byId.get(n.id)!, pitch: n.pitch, start: n.start, end: n.end, staff: n.staff }));
  // from the full texture, so every level shows the same symbols
  const forcedKey = opts.keyFifths !== undefined ? { fifths: opts.keyFifths, mode: opts.mode ?? ('major' as const) } : undefined;
  const harmony = opts.chordSymbols === 'off' ? [] : detectChords(base.map((n) => toArrange(n)), ctx, forcedKey);
  const pitch = finishPitch(kept, draft.rhythm, opts, undefined, { harmony });
  const model = pitch.model;

  const edits = [...ar.edits, ...pitch.dropped.map((id): ArrangeEdit => ({ id, op: 'omit', reason: 'duplicate' }))];
  const omitted = [...new Set(edits.filter((e) => e.op === 'omit').map((e) => e.id))];
  const colors = new Map<number, string>();
  for (const e of edits) colors.set(e.id, e.op === 'omit' ? OMITTED : CHANGED);
  const diff = colors.size ? finishPitch(base, draft.rhythm, opts, undefined, { colors, harmony }).model : model;
  const arrangement: ArrangementReport = {
    options: arrangeOpts,
    before: ar.before,
    after: ar.after,
    edits,
    omitted,
    diffMusicxml: colors.size ? toMusicXml(diff) : '',
  };

  const key = model.keys[0] ?? { tick: 0, fifths: 0, mode: 'major' as const };
  const raw: NoteInput[] = edits.length || shift ? rawNotes(draft.source.notes, new Set(omitted), shift, ar.notes) : draft.source.notes;
  const rhythm = draft.rhythm;
  const result: ScoreResult = {
    model,
    musicxml: toMusicXml(model),
    midi: toScoreMidi(model),
    midiRaw: toRawMidi(raw, opts.title),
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
    warnings: [...draft.warnings, ...pitch.warnings],
    arrangement,
  };
  return result;
};

function rawNotes(notes: NoteInput[], omitted: Set<number>, shift: number, kept: ArrangeNote[]): NoteInput[] {
  const byId = new Map(kept.map((n) => [n.id, n]));
  const out: NoteInput[] = [];
  notes.forEach((n, i) => {
    if (omitted.has(i)) return;
    const k = byId.get(i);
    const pitch = k ? k.pitch : n.pitch + shift;
    const hand = k ? (k.staff === 1 ? 'R' : 'L') : n.hand;
    out.push(pitch === n.pitch && hand === n.hand ? n : { ...n, pitch, hand });
  });
  return out;
}

export function buildScore(notes: NoteInput[], opts: ScoreOptions): ScoreResult {
  return renderDraft(prepareScore({ notes }, opts));
}
