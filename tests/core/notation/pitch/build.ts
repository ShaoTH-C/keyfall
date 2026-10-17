import { TPQ } from '../../../../src/core/contracts.ts';
import type { Hand, QNote, RhythmResult, ScoreModel, TimedNote } from '../../../../src/core/contracts.ts';

// pitch, start and duration in quarters, hand
export type N = [number, number, number, (Hand | null)?];

export function rhythm(notes: N[], opts: { ts?: [number, number]; pickupQ?: number; bpm?: number; hands?: boolean } = {}): RhythmResult {
  const ts = opts.ts ?? [4, 4];
  const pickupTicks = Math.round((opts.pickupQ ?? 0) * TPQ);
  const bar = (ts[0] * 4 * TPQ) / ts[1];
  const timed: TimedNote[] = notes.map(([pitch, s, d, hand], id) => ({
    id,
    pitch,
    start: Math.round(s * TPQ),
    end: Math.round((s + d) * TPQ),
    hand: opts.hands === false ? null : (hand ?? null),
    velocity: 80,
    srcOnset: s / 2,
    srcOffset: (s + d) / 2,
  }));
  const last = timed.reduce((m, n) => Math.max(m, n.end), 0);
  return {
    regime: 'quantised',
    beats: [],
    beatTicks: ts[1] === 8 && ts[0] % 3 === 0 && ts[0] >= 6 ? 1.5 * TPQ : (4 / ts[1]) * TPQ,
    timeSignature: ts,
    pickupTicks,
    tempos: [{ tick: -pickupTicks, bpm: opts.bpm ?? 100 }],
    notes: timed,
    quantizeErrorMs: 0,
    measures: Math.max(1, Math.ceil(last / bar)) + (pickupTicks ? 1 : 0),
    alternatives: [],
    warnings: [],
  };
}

export function chords(seq: number[][], dur: number, hand: Hand, from = 0): N[] {
  const out: N[] = [];
  seq.forEach((ps, i) => ps.forEach((p) => out.push([p, from + i * dur, dur, hand])));
  return out;
}

export const name = (q: QNote): string => q.spelling.step + { '-2': 'bb', '-1': 'b', '0': '', '1': '#', '2': '##' }[String(q.spelling.alter)] + q.spelling.octave;

export function names(m: ScoreModel, filter: (q: QNote) => boolean = () => true): string[] {
  return m.notes.filter(filter).map(name);
}

export function voiceViolations(m: ScoreModel): number {
  let bad = 0;
  for (const staff of [1, 2] as const) {
    for (const voice of [1, 2] as const) {
      const ns = m.notes.filter((n) => n.staff === staff && n.voice === voice).sort((a, b) => a.start - b.start);
      for (let i = 1; i < ns.length; i++) {
        const a = ns[i - 1];
        const b = ns[i];
        if (a.start === b.start ? a.end !== b.end : a.end > b.start) bad++;
      }
    }
  }
  return bad;
}
