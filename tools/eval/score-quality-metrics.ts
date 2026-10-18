import { TPQ } from '../../src/core/contracts.ts';
import type { DetectedNote, RhythmResult, ScoreModel, ScoreResult } from '../../src/core/contracts.ts';
import { engrave as ownEngrave } from '../../src/core/notation/engrave/index.ts';
import type { EngravedScore } from '../../src/core/notation/engrave/index.ts';
import { alignNotes, applyAlignment } from './align.ts';

const SIXTEENTH = TPQ / 4;
const SHORT_TYPES = new Set(['32nd', '64th', '128th']);

export interface Readability {
  tempo: number;
  tempos: number;
  timeSignature: string;
  pickupQuarters: number;
  measures: number;
  regime: string;
  quantizeErrorMs: number;
  notes: number;
  onsets16: number;
  notesUnder16: number;
  chordsUnder16: number;
  tuplets: number;
  ties: number;
  voice2: number;
  rests32: number;
  rests: number;
  elementsPerBar: number;
  twoVoiceBars: number;
  raggedChords: number;
  twoVoiceRH: number;
  twoVoiceLH: number;
  fragments: number;
  merged: number;
  redundant: number;
  cutHalf: number;
}

export function readability(r: ScoreResult, engrave: (m: ScoreModel) => EngravedScore = ownEngrave, rhythm?: RhythmResult): Readability {
  const m = r.model;
  const score = engrave(m);
  const onsetTicks = new Set(m.notes.map((n) => n.start));
  const on16 = [...onsetTicks].filter((t) => ((t % SIXTEENTH) + SIXTEENTH) % SIXTEENTH === 0).length;
  const counts = countEvents(score);
  const groups = new Map<string, Set<number>>();
  for (const n of m.notes) {
    const k = `${n.staff}:${n.voice}:${n.start}`;
    const g = groups.get(k) ?? new Set<number>();
    g.add(n.end);
    groups.set(k, g);
  }
  const tex = voiceTexture(m);
  const before = new Map(rhythm?.notes.map((n) => [n.id, n.end - n.start]) ?? []);
  const cutHalf = m.notes.filter((n) => {
    const d = before.get(n.id);
    return d !== undefined && n.end - n.start <= 0.5 * d && d - (n.end - n.start) >= 2 * SIXTEENTH;
  }).length;
  return {
    tempo: r.summary.tempo,
    tempos: m.tempos.length,
    timeSignature: m.timeSignature.join('/'),
    pickupQuarters: m.pickupTicks / TPQ,
    measures: m.measures,
    regime: r.summary.regime,
    quantizeErrorMs: r.summary.quantizeErrorMs,
    notes: m.notes.length,
    onsets16: on16 / Math.max(1, onsetTicks.size),
    notesUnder16: m.notes.filter((n) => n.end - n.start < SIXTEENTH).length / Math.max(1, m.notes.length),
    chordsUnder16: counts.chordsUnder16 / Math.max(1, counts.chords),
    tuplets: counts.tuplets,
    ties: counts.ties,
    voice2: m.notes.filter((n) => n.voice === 2).length / Math.max(1, m.notes.length),
    rests32: counts.rests32,
    rests: counts.rests,
    elementsPerBar: (counts.chords + counts.rests) / Math.max(1, score.measures.length),
    twoVoiceBars: counts.twoVoiceBars,
    raggedChords: [...groups.values()].filter((g) => g.size > 1).length,
    ...tex,
    cutHalf,
  };
}

export function voiceTexture(m: ScoreModel) {
  const bar = (m.timeSignature[0] * 4 * TPQ) / m.timeSignature[1];
  const barOf = (t: number) => Math.ceil(m.pickupTicks / bar) + Math.floor(t / bar);
  const cells = new Map<string, { v1: Map<number, number[]>; v2: Map<number, number[]> }>();
  for (const n of m.notes) {
    const k = `${n.staff}:${barOf(n.start)}`;
    const c = cells.get(k) ?? { v1: new Map(), v2: new Map() };
    const v = n.voice === 2 ? c.v2 : c.v1;
    v.set(n.start, [...(v.get(n.start) ?? []), n.pitch, n.end]);
    cells.set(k, c);
  }
  let twoVoiceRH = 0;
  let twoVoiceLH = 0;
  let fragments = 0;
  let merged = 0;
  let redundant = 0;
  for (const [k, c] of cells) {
    if (!c.v2.size) continue;
    if (k.startsWith('1:')) twoVoiceRH++;
    else twoVoiceLH++;
    if (c.v2.size <= 2 && c.v1.size >= 3) fragments++;
    let top2 = -Infinity;
    for (const l of c.v2.values()) for (let i = 0; i < l.length; i += 2) top2 = Math.max(top2, l[i]);
    for (const l of c.v1.values()) {
      let low = Infinity;
      for (let i = 0; i < l.length; i += 2) low = Math.min(low, l[i]);
      if (low <= top2) merged++;
    }
    for (const [t, l] of c.v2) {
      const v1 = c.v1.get(t);
      if (!v1) continue;
      const end2 = Math.max(...l.filter((_, i) => i % 2 === 1));
      const end1 = Math.max(...v1.filter((_, i) => i % 2 === 1));
      if (end1 === end2) redundant++;
    }
  }
  return { twoVoiceRH, twoVoiceLH, fragments, merged, redundant };
}

export interface WrittenAgreement {
  bars: number;
  identical: number;
  values: number;
  content: number;
}

export function writtenAgreement(a: ScoreModel, b: ScoreModel): WrittenAgreement {
  const bar = (m: ScoreModel) => (m.timeSignature[0] * 4 * TPQ) / m.timeSignature[1];
  const cells = (m: ScoreModel) => {
    const out = new Map<string, { on: string[]; full: string[] }>();
    const len = bar(m);
    for (const n of m.notes) {
      const b0 = Math.floor((n.start + m.pickupTicks) / len);
      const k = `${n.staff}:${b0}`;
      const c = out.get(k) ?? { on: [], full: [] };
      const rel = n.start + m.pickupTicks - b0 * len;
      c.on.push(`${rel}:${n.pitch}`);
      c.full.push(`${rel}:${n.pitch}:${n.end - n.start}:${n.voice}`);
      out.set(k, c);
    }
    for (const c of out.values()) {
      c.on.sort();
      c.full.sort();
    }
    return out;
  };
  const ca = cells(a);
  const cb = cells(b);
  let bars = 0;
  let identical = 0;
  let values = 0;
  let content = 0;
  for (const [k, x] of ca) {
    const y = cb.get(k);
    if (!y) continue;
    bars++;
    if (x.full.join() === y.full.join()) identical++;
    else if (x.on.join() === y.on.join()) values++;
    else content++;
  }
  return { bars, identical, values, content };
}

function countEvents(score: EngravedScore) {
  let chords = 0;
  let chordsUnder16 = 0;
  let tuplets = 0;
  let ties = 0;
  let rests = 0;
  let rests32 = 0;
  let twoVoiceBars = 0;
  for (const meas of score.measures) {
    if (meas.staves.some((s) => s.voices.length > 1)) twoVoiceBars++;
    for (const st of meas.staves) {
      for (const v of st.voices) {
        for (const e of v.events) {
          if (e.kind === 'chord') {
            chords++;
            if (e.end - e.start < SIXTEENTH) chordsUnder16++;
            ties += e.heads.filter((h) => h.tieStart).length;
          } else if (e.kind === 'rest') {
            rests++;
            if (e.type && SHORT_TYPES.has(e.type)) rests32++;
          } else if (e.kind === 'mrest') rests++;
          if (e.tuplet?.first) tuplets++;
        }
      }
    }
  }
  return { chords, chordsUnder16, tuplets, ties, rests, rests32, twoVoiceBars };
}

export interface BarAgreement {
  matched: number;
  exact: number;
  inBar: number;
  barShift: number;
  sameTick: number;
}

interface Placed {
  pitch: number;
  onset: number;
  tick: number;
}

function placed(notes: DetectedNote[], m: ScoreModel): Placed[] {
  return m.notes.flatMap((q) => {
    const n = notes[q.id];
    return n ? [{ pitch: q.pitch, onset: n.onset, tick: q.start }] : [];
  });
}

export function barAgreement(refNotes: DetectedNote[], ref: ScoreModel, estNotes: DetectedNote[], est: ScoreModel): BarAgreement {
  const al = alignNotes(refNotes, estNotes);
  const moved = applyAlignment(estNotes, al);
  const a = placed(refNotes, ref);
  const b = placed(moved, est);
  const bar = (m: ScoreModel) => (m.timeSignature[0] * 4 * TPQ) / m.timeSignature[1];
  const barA = bar(ref);
  const barB = bar(est);
  const byPitch = new Map<number, Placed[]>();
  for (const x of b) {
    const l = byPitch.get(x.pitch) ?? [];
    l.push(x);
    byPitch.set(x.pitch, l);
  }
  const used = new Set<Placed>();
  const pairs: [Placed, Placed][] = [];
  for (const x of a) {
    let best: Placed | undefined;
    for (const y of byPitch.get(x.pitch) ?? []) {
      if (used.has(y) || Math.abs(y.onset - x.onset) > 0.05) continue;
      if (!best || Math.abs(y.onset - x.onset) < Math.abs(best.onset - x.onset)) best = y;
    }
    if (best) {
      used.add(best);
      pairs.push([x, best]);
    }
  }
  const shifts = new Map<number, number>();
  for (const [x, y] of pairs) {
    const d = Math.floor(y.tick / barB) - Math.floor(x.tick / barA);
    shifts.set(d, (shifts.get(d) ?? 0) + 1);
  }
  const barShift = [...shifts.entries()].sort((p, q) => q[1] - p[1])[0]?.[0] ?? 0;
  let exact = 0;
  let inBar = 0;
  let sameTick = 0;
  const mod = (v: number, k: number) => ((v % k) + k) % k;
  for (const [x, y] of pairs) {
    const posA = mod(x.tick, barA);
    const posB = mod(y.tick, barB);
    if (barA === barB && posA === posB) {
      inBar++;
      if (Math.floor(x.tick / barA) === Math.floor(y.tick / barB)) exact++;
    }
    if (y.tick - barShift * barB === x.tick) sameTick++;
  }
  const n = Math.max(1, pairs.length);
  return { matched: pairs.length, exact: exact / n, inBar: inBar / n, barShift, sameTick: sameTick / n };
}

export interface JunctionReferee {
  junctions: number;
  restrikeKept: number;
  restrikeJoined: number;
  splitKept: number;
  splitJoined: number;
  unclear: number;
}

export function junctionReferee(notes: DetectedNote[], kept: Set<number>, other: DetectedNote[]): JunctionReferee {
  const order = notes.map((_, i) => i).sort((a, b) => notes[a].onset - notes[b].onset || notes[a].pitch - notes[b].pitch);
  const byPitch = new Map<number, DetectedNote[]>();
  for (const m of other) byPitch.set(m.pitch, [...(byPitch.get(m.pitch) ?? []), m]);
  const out: JunctionReferee = { junctions: 0, restrikeKept: 0, restrikeJoined: 0, splitKept: 0, splitJoined: 0, unclear: 0 };
  const last = new Map<number, number>();
  for (const i of order) {
    const n = notes[i];
    const prevOff = last.get(n.pitch);
    last.set(n.pitch, Math.max(prevOff ?? -Infinity, n.offset));
    if (prevOff === undefined || Math.abs(n.onset - prevOff) > 0.002) continue;
    out.junctions++;
    const same = byPitch.get(n.pitch) ?? [];
    const match = same.filter((m) => Math.abs(m.onset - n.onset) < 0.07);
    const held = same.some((m) => m.onset < n.onset - 0.07 && m.offset > n.onset + 0.07);
    let label = 'unclear';
    if (match.length && !held) {
      const m = match[0];
      const gap = Math.min(...same.filter((x) => x.onset < m.onset - 0.01).map((x) => Math.abs(m.onset - x.offset)));
      if (gap > 0.0021) label = 'restrike';
    } else if (held && !match.length) label = 'split';
    const joined = !kept.has(i);
    if (label === 'restrike') joined ? out.restrikeJoined++ : out.restrikeKept++;
    else if (label === 'split') joined ? out.splitJoined++ : out.splitKept++;
    else out.unclear++;
  }
  return out;
}
