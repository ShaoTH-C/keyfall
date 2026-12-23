import { TPQ } from '../contracts.ts';
import type {
  ArrangeContext,
  ArrangeEdit,
  ArrangeNote,
  ArrangeOptions,
  ArrangementReport,
  DynamicsResult,
  NoteInput,
  PedalSpan,
  PrepareScore,
  RenderDraft,
  ScoreDraft,
  ScoreOptions,
  ScoreResult,
  StaffedNote,
  TimedNote,
} from '../contracts.ts';
import { arrange, rhythmContext } from '../arrange/index.ts';
import { toRawMidi, toScoreMidi } from '../midi/index.ts';
import { analyzeDynamics, loudnessFromVelocities, velocitiesKnown } from './dynamics/index.ts';
import { toMusicXml } from './engrave/index.ts';
import { detectChords } from './harmony/index.ts';
import { analyzePhrasing } from './phrasing/index.ts';
import { finishPitch, splitStaves } from './pitch/index.ts';
import { analyzeRhythm } from './rhythm/index.ts';
import { analyzeSections } from './sections/index.ts';
import { withTempo } from './tempo.ts';

const OMITTED = '#9AA0A6';
const CHANGED = '#2F6FED';
const NO_ARRANGE: ArrangeOptions = { level: 0 };

export const prepareScore: PrepareScore = (given, opts) => {
  const source = given.rhythm && opts.tempoBpm ? withTempo(given, opts.tempoBpm) : given;
  const rhythm = source.rhythm ?? analyzeRhythm(source.notes, opts);
  if (source.rhythm && rhythm.notes.length && rhythm.notes.every((n) => n.hand)) {
    const notes = rhythm.notes
      .filter((n) => n.end > n.start)
      .map((n): StaffedNote => ({ ...n, staff: (n.hand === 'R') !== !!opts.swapHands ? 1 : 2 }));
    return { opts, source, rhythm, notes, staffSource: 'hands', warnings: [...rhythm.warnings] };
  }
  const split = splitStaves(rhythm, opts, undefined, source.handPrior);
  return { opts, source, rhythm, notes: split.notes, staffSource: split.source, warnings: [...rhythm.warnings, ...split.warnings] };
};

export function transposedFifths(fifths: number, semis: number): number {
  let f = ((((fifths + 7 * semis) % 12) + 12) % 12);
  if (f > 6) f -= 12;
  if (f === 6 && fifths < 0) f = -6;
  return f;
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
  const ctx: ArrangeContext = { ...rhythmContext(draft.rhythm), staffSource: draft.staffSource };
  const ar = arrange(
    base.map((n) => toArrange(n, draft.source.notes[n.id]?.confidence ?? undefined)),
    ctx,
    arrangeOpts,
  );
  const byId = new Map(base.map((n) => [n.id, n]));
  const retimed = retimedNotes(ar.edits, byId, draft.rhythm.notes);
  const kept: StaffedNote[] = ar.notes.map((n) => ({ ...(retimed.get(n.id) ?? byId.get(n.id)!), pitch: n.pitch, start: n.start, end: n.end, staff: n.staff }));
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
  const dyn = dynamicsOf(draft, opts, ctx);
  if (dyn) {
    for (const m of diff === model ? [model] : [model, diff]) {
      if (dyn.marks.length) m.dynamics = dyn.marks;
      if (dyn.wedges.length) m.wedges = dyn.wedges;
    }
  }
  // must run before the heard velocities land on the notes
  if (opts.marks !== 'off') {
    const grid = { beatTicks: ctx.beatTicks, barTicks: ctx.barTicks, pickupTicks: ctx.pickupTicks };
    const pedals = pedalTicks(draft, ctx);
    const played = draft.source.rhythm ? undefined : draft.source.pedal;
    for (const m of diff === model ? [model] : [model, diff]) {
      const ph = analyzePhrasing(m.notes, m === model ? draft.rhythm.notes.map((n) => retimed.get(n.id) ?? n) : draft.rhythm.notes, grid, played);
      if (ph.slurs.length) m.slurs = ph.slurs;
      if (ph.articulations.length) m.articulations = ph.articulations;
      if (ph.arpeggios.length) m.arpeggios = ph.arpeggios;
      const sec = analyzeSections(m.notes, { ...grid, measures: m.measures });
      if (sec.sections.length) m.sections = sec.sections;
      if (pedals.length) m.pedals = pedals;
    }
  }
  if (dyn?.heard) {
    for (const n of model.notes) {
      const v = dyn.velocities.get(n.id);
      if (v !== undefined) n.velocity = v;
    }
  }
  const engraved: string[] = [];
  const arrangement: ArrangementReport = {
    options: arrangeOpts,
    before: ar.before,
    after: ar.after,
    edits,
    omitted,
    diffMusicxml: colors.size ? toMusicXml(diff) : '',
  };

  const key = model.keys[0] ?? { tick: 0, fifths: 0, mode: 'major' as const };
  const raw: NoteInput[] = edits.length || shift ? rawNotes(draft.source.notes, new Set(omitted), shift, ar.notes, retimed) : draft.source.notes;
  const rhythm = draft.rhythm;
  const result: ScoreResult = {
    model,
    musicxml: toMusicXml(model, { warnings: engraved }),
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
      dynamics: dyn ? (dyn.heard ? 'audio' : 'velocity') : 'none',
    },
    alternatives: rhythm.alternatives,
    warnings: [...draft.warnings, ...pitch.warnings, ...(dyn?.warnings ?? []), ...engraved],
    arrangement,
  };
  return result;
};

function interpolator(points: [number, number][]): ((x: number) => number) | null {
  const pairs = points.filter((p) => p.every(Number.isFinite)).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pairs.length < 2) return null;
  return (x) => {
    let lo = 0;
    let hi = pairs.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (pairs[mid][0] <= x) lo = mid;
      else hi = mid - 1;
    }
    const i = Math.min(lo, pairs.length - 2);
    const [x0, y0] = pairs[i];
    const [x1, y1] = pairs[i + 1];
    return x1 > x0 ? y0 + ((x - x0) / (x1 - x0)) * (y1 - y0) : y0;
  };
}

function retimedNotes(edits: ArrangeEdit[], byId: Map<number, StaffedNote>, timed: TimedNote[]): Map<number, StaffedNote> {
  const out = new Map<number, StaffedNote>();
  const moved = edits.filter((e) => e.op === 'retime');
  const secondsAt = moved.length ? interpolator(timed.map((n) => [n.start, n.srcOnset])) : null;
  if (secondsAt) for (const e of moved) out.set(e.id, { ...byId.get(e.id)!, start: e.value!, srcOnset: secondsAt(e.value!) });
  return out;
}

function pedalTicks(draft: ScoreDraft, ctx: ArrangeContext): PedalSpan[] {
  const spans = draft.source.pedal;
  if (!spans || !spans.length) return [];
  const tickAt = interpolator(draft.rhythm.notes.map((n) => [n.srcOnset, n.start]));
  if (!tickAt) return [];
  const step = TPQ / 4;
  const first = -ctx.pickupTicks;
  const lastEnd = draft.rhythm.notes.reduce((m, n) => Math.max(m, n.end), 0);
  const last = Math.ceil(lastEnd / ctx.barTicks) * ctx.barTicks;
  const out: PedalSpan[] = [];
  for (const p of spans) {
    const a = Math.max(first, Math.round(tickAt(p.on) / step) * step);
    const b = Math.min(last, Math.round(tickAt(p.off) / step) * step);
    if (b - a < step) continue;
    const prev = out[out.length - 1];
    if (prev && a < prev.end) prev.end = Math.max(prev.end, b);
    else out.push({ start: a, end: b });
  }
  return out;
}

function dynamicsOf(draft: ScoreDraft, opts: ScoreOptions, ctx: ArrangeContext): (DynamicsResult & { heard: boolean }) | null {
  if (opts.dynamics === 'off') return null;
  const heard = draft.source.loudness;
  const loudness = heard ?? (velocitiesKnown(draft.source.notes) ? loudnessFromVelocities(draft.source.notes) : undefined);
  if (!loudness) return null;
  const grid = { beatTicks: ctx.beatTicks, barTicks: ctx.barTicks, pickupTicks: ctx.pickupTicks, beats: draft.rhythm.beats };
  return { ...analyzeDynamics(draft.rhythm.notes, loudness, grid), heard: !!heard };
}

function rawNotes(notes: NoteInput[], omitted: Set<number>, shift: number, kept: ArrangeNote[], retimed: Map<number, StaffedNote>): NoteInput[] {
  const byId = new Map(kept.map((n) => [n.id, n]));
  const out: NoteInput[] = [];
  notes.forEach((n, i) => {
    if (omitted.has(i)) return;
    const k = byId.get(i);
    const pitch = k ? k.pitch : n.pitch + shift;
    const hand = k ? (k.staff === 1 ? 'R' : 'L') : n.hand;
    const onset = retimed.get(i)?.srcOnset ?? n.onset;
    const offset = onset < n.offset ? n.offset : onset + n.offset - n.onset;
    out.push(pitch === n.pitch && hand === n.hand && onset === n.onset ? n : { ...n, pitch, hand, onset, offset });
  });
  return out;
}

export function buildScore(notes: NoteInput[], opts: ScoreOptions): ScoreResult {
  return renderDraft(prepareScore({ notes }, opts));
}
