import type { Arrange, ArrangeEdit, ArrangeNote, AssessDifficulty, DifficultyReport } from '../contracts.ts';
export { DEFAULT_ARRANGE_RULES } from '../contracts.ts';

export const assessDifficulty: AssessDifficulty = (notes, ctx) => {
  const bars = Math.max(1, Math.ceil((Math.max(0, ...notes.map((n) => n.end)) + ctx.pickupTicks) / ctx.barTicks));
  const report: DifficultyReport = {
    level: 3,
    score: 50,
    features: {
      notesPerSecond: 0,
      peakNotesPerSecond: 0,
      maxChord: [0, 0],
      maxSpan: [0, 0],
      leapsPerBar: [0, 0],
      polyphony: 0,
      fastestValue: 4,
      accidentalsPerBar: 0,
      syncopation: 0,
      tempoBpm: ctx.tempos[0]?.bpm ?? 120,
      bars,
    },
    perBar: new Array<number>(bars).fill(0.5),
    reasons: [],
  };
  return report;
};

export const arrange: Arrange = (notes, ctx, opts) => {
  const before = assessDifficulty(notes, ctx);
  const edits: ArrangeEdit[] = [];
  const omitted = new Set<number>();
  const octave = new Map<number, number>();
  const moved = new Map<number, 1 | 2>();
  for (const u of opts.user ?? []) {
    if (u.op === 'omit') omitted.add(u.id);
    else if (u.op === 'restore') omitted.delete(u.id);
    else if (u.op === 'octave' && u.value) octave.set(u.id, u.value);
    else if (u.op === 'move' && (u.value === 1 || u.value === 2)) moved.set(u.id, u.value);
  }
  const out: ArrangeNote[] = [];
  for (const n of notes) {
    if (omitted.has(n.id)) {
      edits.push({ id: n.id, op: 'omit', reason: 'user' });
      continue;
    }
    let m = n;
    const o = octave.get(n.id);
    if (o) {
      m = { ...m, pitch: m.pitch + o };
      edits.push({ id: n.id, op: 'octave', value: o, reason: 'user' });
    }
    const s = moved.get(n.id);
    if (s && s !== n.staff) {
      m = { ...m, staff: s };
      edits.push({ id: n.id, op: 'move', value: s, reason: 'user' });
    }
    out.push(m);
  }
  return { notes: out, edits, before, after: assessDifficulty(out, ctx) };
};
