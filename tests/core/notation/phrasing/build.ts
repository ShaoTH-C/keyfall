import { TPQ } from '../../../../src/core/contracts.ts';
import type { QNote, Slur, Spelling, TimedNote } from '../../../../src/core/contracts.ts';

const STEPS: [Spelling['step'], Spelling['alter']][] = [
  ['C', 0], ['C', 1], ['D', 0], ['D', 1], ['E', 0], ['F', 0], ['F', 1], ['G', 0], ['G', 1], ['A', 0], ['A', 1], ['B', 0],
];

const spell = (pitch: number): Spelling => {
  const [step, alter] = STEPS[((pitch % 12) + 12) % 12];
  return { step, alter, octave: Math.floor(pitch / 12) - 1 };
};

export interface Spec {
  p: number | number[];
  // start and length in quarters
  s: number;
  d: number;
  staff?: 1 | 2;
  voice?: 1 | 2;
  vel?: number | number[];
  late?: number | number[];
  gate?: number;
}

export interface Built {
  notes: QNote[];
  timed: TimedNote[];
  grid: { beatTicks: number; barTicks: number; pickupTicks: number };
}

export interface BuildOptions {
  bpm?: number;
  ts?: [number, number];
  pickupQ?: number;
  sec?: (q: number) => number;
}

export function build(specs: Spec[], o: BuildOptions = {}): Built {
  const ts = o.ts ?? [4, 4];
  const pickupQ = o.pickupQ ?? 0;
  const sec = o.sec ?? ((q: number) => ((q + pickupQ) * 60) / (o.bpm ?? 120));
  const notes: QNote[] = [];
  const timed: TimedNote[] = [];
  for (const sp of specs) {
    const pitches = Array.isArray(sp.p) ? sp.p : [sp.p];
    pitches.forEach((pitch, k) => {
      const id = notes.length;
      const start = Math.round(sp.s * TPQ);
      const end = Math.round((sp.s + sp.d) * TPQ);
      const staff = sp.staff ?? (pitch >= 60 ? 1 : 2);
      const velocity = Array.isArray(sp.vel) ? sp.vel[k] : (sp.vel ?? 64);
      const late = Array.isArray(sp.late) ? sp.late[k] : (sp.late ?? 0);
      const onset = sec(sp.s) + late;
      const offset = onset + (sec(sp.s + sp.d) - sec(sp.s)) * (sp.gate ?? 0.95);
      notes.push({ id, pitch, start, end, staff, voice: sp.voice ?? 1, velocity, spelling: spell(pitch) });
      timed.push({ id, pitch, start, end, hand: staff === 1 ? 'R' : 'L', velocity, srcOnset: onset, srcOffset: offset });
    });
  }
  const compound = ts[1] === 8 && ts[0] % 3 === 0 && ts[0] >= 6;
  return {
    notes,
    timed,
    grid: { beatTicks: compound ? 1.5 * TPQ : (4 / ts[1]) * TPQ, barTicks: (ts[0] * 4 * TPQ) / ts[1], pickupTicks: Math.round(pickupQ * TPQ) },
  };
}

export function run(pitches: number[], from: number, dur: number, extra: Partial<Spec> = {}): Spec[] {
  return pitches.map((p, i) => ({ p, s: from + i * dur, d: dur, ...extra }));
}

export function slurViolations(notes: QNote[], slurs: Slur[]): number {
  const byId = new Map(notes.map((n) => [n.id, n]));
  let bad = 0;
  for (const staff of [1, 2] as const) {
    const spans = slurs
      .map((s) => ({ a: byId.get(s.from)!, b: byId.get(s.to)! }))
      .filter((x) => x.a.staff === staff)
      .sort((x, y) => x.a.start - y.a.start);
    let to = -Infinity;
    for (const { a, b } of spans) {
      if (a.staff !== b.staff || a.voice !== b.voice || a.start >= b.start) bad++;
      if (a.start <= to) bad++;
      to = b.start;
    }
  }
  return bad;
}
