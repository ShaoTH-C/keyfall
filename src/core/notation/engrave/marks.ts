import type { Articulation, DynamicLevel, ScoreModel } from '../../contracts.ts';
import type { EngravedDirection, EngravedEvent, EngravedMeasure, Head } from './types.ts';

const LEVELS: DynamicLevel[] = ['pp', 'p', 'mp', 'mf', 'f', 'ff'];
const ARTICULATIONS: Articulation[] = ['accent', 'staccato', 'tenuto'];
export const MAX_NUMBER = 6;

export interface Attack {
  head: Head;
  event: EngravedEvent;
  staff: 1 | 2;
  voice: 1 | 2;
  seq: number;
}

export function attacks(measures: EngravedMeasure[]): Map<number, Attack> {
  const out = new Map<number, Attack>();
  let seq = 0;
  for (const m of measures) {
    for (const st of m.staves) {
      // writeMeasure puts voice 2 first in these bars
      for (const v of st.voice2First ? [...st.voices].reverse() : st.voices) {
        for (const e of v.events) {
          for (const h of e.heads) {
            seq++;
            if (!out.has(h.qid)) out.set(h.qid, { head: h, event: e, staff: st.staff, voice: v.voice, seq });
          }
        }
      }
    }
  }
  return out;
}

interface Span {
  start: number;
  end: number;
}

// both staves share the numbers: Verovio pairs a stop with the latest open span of that number
export function assignNumbers(spans: Span[], max: number): (number | undefined)[] {
  const open = new Map<number, number>();
  return spans.map((s) => {
    const pick = (free: (end: number) => boolean) => {
      for (let n = 1; n <= max; n++) if (!open.has(n) || free(open.get(n)!)) return n;
      return undefined;
    };
    const n = pick((end) => end < s.start) ?? pick((end) => end <= s.start);
    if (n !== undefined) open.set(n, s.end);
    return n;
  });
}

const finite = (...xs: number[]) => xs.every((x) => Number.isFinite(x));

export function placeMarks(model: ScoreModel, measures: EngravedMeasure[], barAt: (tick: number) => number): string[] {
  const warnings: string[] = [];
  const first = measures[0].start;
  const last = measures[measures.length - 1].end;
  const byId = attacks(measures);

  const slurs: { from: Attack; to: Attack }[] = [];
  const seen = new Set<string>();
  for (const s of model.slurs ?? []) {
    const key = `${s.from}>${s.to}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const from = byId.get(s.from);
    const to = byId.get(s.to);
    if (!from || !to) warnings.push(`slur ${s.from}-${s.to} dropped: note not written`);
    else if (from.staff !== to.staff || from.voice !== to.voice) warnings.push(`slur ${s.from}-${s.to} dropped: notes in different voices`);
    else if (!(from.event.start < to.event.start)) warnings.push(`slur ${s.from}-${s.to} dropped: notes not in order`);
    else slurs.push({ from, to });
  }
  slurs.sort((a, b) => a.from.seq - b.from.seq || a.to.seq - b.to.seq);
  assignNumbers(slurs.map((s) => ({ start: s.from.seq, end: s.to.seq })), MAX_NUMBER).forEach((n, i) => {
    const { from, to } = slurs[i];
    if (n === undefined) {
      warnings.push(`slur ${from.head.qid}-${to.head.qid} dropped: more than ${MAX_NUMBER} slurs open`);
      return;
    }
    (from.head.slurStarts ??= []).push(n);
    (to.head.slurStops ??= []).push(n);
  });

  const articulated = new Set<EngravedEvent>();
  for (const a of model.articulations ?? []) {
    const at = byId.get(a.id);
    if (!at || !ARTICULATIONS.includes(a.kind)) continue;
    const list = (at.event.articulations ??= []);
    if (!list.includes(a.kind)) list.push(a.kind);
    articulated.add(at.event);
  }
  for (const e of articulated) e.articulations!.sort((a, b) => ARTICULATIONS.indexOf(a) - ARTICULATIONS.indexOf(b));

  const lastPiece = new Map<number, { e: EngravedEvent; staff: 1 | 2 }>();
  for (const m of measures) for (const st of m.staves) for (const v of st.voices) for (const e of v.events) for (const h of e.heads) lastPiece.set(h.qid, { e, staff: st.staff });
  const held = new Map<1 | 2, EngravedEvent>();
  for (const n of model.notes) {
    const at = n.fermata ? lastPiece.get(n.id) : undefined;
    if (!at) continue;
    const cur = held.get(at.staff);
    if (!cur || at.e.start < cur.start || (at.e.start === cur.start && at.e.end > cur.end)) held.set(at.staff, at.e);
  }
  for (const e of held.values()) e.fermata = true;

  for (const a of model.arpeggios ?? []) {
    const chords = new Map<EngravedEvent, Head[]>();
    for (const id of a.ids ?? []) {
      const at = byId.get(id);
      if (!at) continue;
      let list = chords.get(at.event);
      if (!list) chords.set(at.event, (list = []));
      list.push(at.head);
    }
    for (const list of chords.values()) if (list.length > 1) for (const h of list) h.arpeggiate = true;
  }

  const dirs: { staff: 1 | 2; rank: number; d: EngravedDirection }[] = [];
  let lastTick: number | undefined;
  const marks = (model.dynamics ?? [])
    .filter((d) => finite(d.tick) && LEVELS.includes(d.level))
    .map((d) => ({ tick: Math.max(first, Math.round(d.tick)), level: d.level }))
    .filter((d) => d.tick < last)
    .sort((a, b) => a.tick - b.tick);
  for (const d of marks) {
    if (d.tick === lastTick) continue;
    lastTick = d.tick;
    dirs.push({ staff: 1, rank: 1, d: { kind: 'dynamic', tick: d.tick, level: d.level } });
  }

  const clip = <T extends Span>(xs: T[]): T[] =>
    xs
      .filter((s) => finite(s.start, s.end))
      .map((s) => ({ ...s, start: Math.max(first, Math.round(s.start)), end: Math.min(last, Math.round(s.end)) }))
      .filter((s) => s.end > s.start)
      .sort((a, b) => a.start - b.start || a.end - b.end);
  const wedges = clip((model.wedges ?? []).filter((w) => w.kind === 'crescendo' || w.kind === 'diminuendo')).filter(
    (w, i, all) => !i || w.start !== all[i - 1].start || w.end !== all[i - 1].end || w.kind !== all[i - 1].kind,
  );
  assignNumbers(wedges, MAX_NUMBER).forEach((n, i) => {
    const w = wedges[i];
    if (n === undefined) {
      warnings.push(`hairpin at ${w.start} dropped: more than ${MAX_NUMBER} hairpins open`);
      return;
    }
    dirs.push({ staff: 1, rank: 3, d: { kind: 'wedge', tick: w.start, type: w.kind, number: n } });
    dirs.push({ staff: 1, rank: 2, d: { kind: 'wedge', tick: w.end, type: 'stop', number: n } });
  });

  // stop then start, never type="change": Verovio pairs the pedal after it wrongly
  const pedals: Span[] = [];
  for (const p of clip(model.pedals ?? [])) {
    const prev = pedals[pedals.length - 1];
    if (prev && p.start < prev.end) {
      if (p.end <= prev.end) continue;
      if (p.start > prev.start) prev.end = p.start;
      else pedals.pop();
    }
    pedals.push({ start: p.start, end: p.end });
  }
  for (const p of pedals) {
    dirs.push({ staff: 2, rank: 5, d: { kind: 'pedal', tick: p.start, type: 'start' } });
    dirs.push({ staff: 2, rank: 4, d: { kind: 'pedal', tick: p.end, type: 'stop' } });
  }

  dirs.sort((a, b) => a.d.tick - b.d.tick || a.rank - b.rank);
  // a stop on a bar line goes into the bar before, or a new system starts with a stub
  for (const { staff, d } of dirs) {
    const stop = d.kind !== 'dynamic' && d.type === 'stop';
    measures[barAt(stop ? d.tick - 1 : d.tick)].staves[staff - 1].directions.push(d);
  }

  const sections = (model.sections ?? [])
    .filter((s) => finite(s.tick) && typeof s.label === 'string' && s.label.trim() && s.tick < last)
    .sort((a, b) => a.tick - b.tick);
  for (const s of sections) {
    const m = measures[barAt(Math.round(s.tick))];
    m.rehearsal ??= s.label.trim();
  }
  return warnings;
}
