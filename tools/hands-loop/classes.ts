export interface TruthNote {
  pitch: number;
  onset: number;
  offset: number;
  hand: 'L' | 'R';
  bar?: number;
}

export type ClassName = 'close' | 'crossing' | 'alternating' | 'lhMelody';
export const CLASS_NAMES: ClassName[] = ['close', 'crossing', 'alternating', 'lhMelody'];

export type NoteFlags = Record<ClassName, boolean>;

export interface BarStat {
  bar: number;
  L: number;
  R: number;
  pitchesL: number;
  pitchesR: number;
  lhMelody: boolean;
}

const LH_MELODY_MIN_PITCHES = 4;

const EPS = 1e-6;
// a quarter at 100 bpm
const ALTERNATE_S = 0.6;
const WINDOW_S = 2;

export function classify(notes: TruthNote[]): { flags: NoteFlags[]; bars: BarStat[] } {
  const n = notes.length;
  const order = notes.map((_, i) => i).sort((a, b) => notes[a].onset - notes[b].onset || notes[a].pitch - notes[b].pitch);
  const flags: NoteFlags[] = notes.map(() => ({ close: false, crossing: false, alternating: false, lhMelody: false }));

  const active: number[] = [];
  let k = 0;
  for (const i of order) {
    const t = notes[i].onset;
    while (k < n && notes[order[k]].onset <= t + EPS) active.push(order[k++]);
    for (let a = active.length - 1; a >= 0; a--) if (notes[active[a]].offset <= t + EPS && notes[active[a]].onset < t - EPS) active.splice(a, 1);
    const me = notes[i];
    for (const j of active) {
      const o = notes[j];
      if (j === i || o.hand === me.hand) continue;
      if (Math.abs(o.pitch - me.pitch) <= 12) flags[i].close = true;
      if (me.hand === 'L' ? me.pitch > o.pitch : me.pitch < o.pitch) flags[i].crossing = true;
    }
  }

  const lastByPitch = new Map<number, number>();
  for (const i of order) {
    const me = notes[i];
    const p = lastByPitch.get(me.pitch);
    if (p !== undefined && notes[p].hand !== me.hand && me.onset - notes[p].onset <= ALTERNATE_S) {
      flags[i].alternating = true;
      flags[p].alternating = true;
    }
    lastByPitch.set(me.pitch, i);
  }

  const barOf = (x: TruthNote) => (x.bar === undefined ? Math.floor(x.onset / WINDOW_S) : x.bar);
  const stats = new Map<number, BarStat>();
  const pitches = new Map<number, { L: Set<number>; R: Set<number> }>();
  for (const x of notes) {
    const b = barOf(x);
    let s = stats.get(b);
    if (!s) {
      stats.set(b, (s = { bar: b, L: 0, R: 0, pitchesL: 0, pitchesR: 0, lhMelody: false }));
      pitches.set(b, { L: new Set(), R: new Set() });
    }
    s[x.hand]++;
    pitches.get(b)![x.hand].add(x.pitch);
  }
  for (const s of stats.values()) {
    const p = pitches.get(s.bar)!;
    s.pitchesL = p.L.size;
    s.pitchesR = p.R.size;
    s.lhMelody = s.pitchesL > s.pitchesR && s.pitchesL >= LH_MELODY_MIN_PITCHES;
  }
  notes.forEach((x, i) => {
    if (stats.get(barOf(x))!.lhMelody) flags[i].lhMelody = true;
  });
  return { flags, bars: [...stats.values()].sort((a, b) => a.bar - b.bar) };
}

export function countClasses(flags: NoteFlags[]): Record<ClassName, number> {
  const out = { close: 0, crossing: 0, alternating: 0, lhMelody: 0 };
  for (const f of flags) for (const c of CLASS_NAMES) if (f[c]) out[c]++;
  return out;
}
