import { TPQ } from '../../../../src/core/contracts.ts';
import type { ArrangeContext, ArrangeNote, ChordKind, ChordSymbol } from '../../../../src/core/contracts.ts';
import { CHORD_TONES } from '../../../../src/core/notation/harmony/templates.ts';

export interface Truth {
  start: number;
  end: number;
  root: number;
  kind: ChordKind;
  // -1 = root position
  bass: number;
}

export type Texture = 'block' | 'alberti' | 'broken' | 'bass-chord' | 'arpeggio' | 'pop';
export const TEXTURES: Texture[] = ['block', 'alberti', 'broken', 'bass-chord', 'arpeggio', 'pop'];

export interface GenOptions {
  seed?: number;
  transpose?: number;
  mode?: 'major' | 'minor';
  ts?: [number, number];
  texture?: Texture;
  melody?: boolean;
  passing?: number;
}

export interface Generated {
  notes: ArrangeNote[];
  ctx: ArrangeContext;
  truth: Truth[];
}

const SUFFIX: Record<string, ChordKind> = {
  '': 'major',
  m: 'minor',
  aug: 'augmented',
  dim: 'diminished',
  '7': 'dominant',
  maj7: 'major-seventh',
  m7: 'minor-seventh',
  dim7: 'diminished-seventh',
  m7b5: 'half-diminished',
  '6': 'major-sixth',
  m6: 'minor-sixth',
  '9': 'dominant-ninth',
  maj9: 'major-ninth',
  m9: 'minor-ninth',
  sus2: 'suspended-second',
  sus4: 'suspended-fourth',
  '5': 'power',
};
const LETTER: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const mod12 = (x: number) => ((x % 12) + 12) % 12;
const pcOf = (letter: string, acc: string) => mod12(LETTER[letter] + (acc === '#' ? 1 : acc === 'b' ? -1 : 0));

// "C G/B Am:2 F:2", the number is beats
export function parseProgression(text: string): { root: number; kind: ChordKind; bass: number; beats?: number }[] {
  return text
    .trim()
    .split(/\s+/)
    .map((tok) => {
      const m = /^([A-G])([#b]?)([a-z0-9]*?)(?:\/([A-G])([#b]?))?(?::(\d+(?:\.\d+)?))?$/.exec(tok);
      if (!m || !(m[3] in SUFFIX)) throw new Error(`bad chord ${tok}`);
      const root = pcOf(m[1], m[2]);
      return { root, kind: SUFFIX[m[3]], bass: m[4] ? pcOf(m[4], m[5]) : -1, beats: m[6] ? Number(m[6]) : undefined };
    });
}

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function contextOf(ts: [number, number]): ArrangeContext {
  const [num, den] = ts;
  const compound = den === 8 && num % 3 === 0 && num >= 6;
  return {
    beatTicks: compound ? 1.5 * TPQ : (4 / den) * TPQ,
    barTicks: (num * 4 * TPQ) / den,
    pickupTicks: 0,
    timeSignature: ts,
    tempos: [{ tick: 0, bpm: 96 }],
  };
}

const MAJOR = [0, 2, 4, 5, 7, 9, 11];
const MINOR = [0, 2, 3, 5, 7, 8, 10];

const nearestPc = (pcs: number[], around: number, lo: number, hi: number): number => {
  let best = -1;
  for (let p = lo; p <= hi; p++) if (pcs.includes(mod12(p)) && (best < 0 || Math.abs(p - around) < Math.abs(best - around))) best = p;
  return best;
};

export function generate(progression: string, o: GenOptions = {}): Generated {
  const r = rng(o.seed ?? 1);
  const ts = o.ts ?? [4, 4];
  const ctx = contextOf(ts);
  const beat = ctx.beatTicks;
  const bar = ctx.barTicks;
  const beatsPerBar = Math.round(bar / beat);
  const compound = beat === 1.5 * TPQ;
  const sub = compound ? beat / 3 : beat / 2;
  const split = compound ? (2 * beat) / 3 : beat / 2;
  const shift = o.transpose ?? 0;
  const texture = o.texture ?? 'block';
  const tonic = mod12(shift + (o.mode === 'minor' ? 9 : 0));
  const scale = (o.mode === 'minor' ? MINOR : MAJOR).map((x) => mod12(x + tonic));
  const notes: ArrangeNote[] = [];
  const truth: Truth[] = [];
  const add = (pitch: number, start: number, end: number, staff: 1 | 2) => {
    if (end > start) notes.push({ id: notes.length, pitch, start: Math.round(start), end: Math.round(end), staff, velocity: 70 });
  };
  let t = 0;
  let mel = 72 + tonic - (tonic > 6 ? 12 : 0);
  for (const c of parseProgression(progression)) {
    const len = (c.beats ?? beatsPerBar) * beat;
    const root = mod12(c.root + shift);
    const bassPc = c.bass >= 0 ? mod12(c.bass + shift) : root;
    const pcs = CHORD_TONES[c.kind].map((x) => mod12(root + x.iv));
    truth.push({ start: t, end: t + len, root, kind: c.kind, bass: c.bass >= 0 ? bassPc : -1 });

    const bass = 36 + bassPc;
    const uppers = pcs.filter((pc, i) => pc !== bassPc && !(pcs.length === 5 && i === 2));
    const up: number[] = [];
    let p = bass + 2;
    for (const pc of [...uppers].sort((a, b) => mod12(a - bassPc) - mod12(b - bassPc))) {
      while (mod12(p) !== pc) p++;
      up.push(p);
    }
    const lh = (seq: number[], step: number) => {
      for (let k = 0, x = t; x < t + len - 1e-9; k++, x += step) add(seq[k % seq.length], x, Math.min(x + step, t + len), 2);
    };
    if (texture === 'block') {
      const hit = beatsPerBar % 2 === 0 && len >= 2 * beat ? len / 2 : len;
      for (let x = t; x < t + len - 1e-9; x += hit) for (const q of [bass, ...up]) add(q, x, x + hit, 2);
    } else if (texture === 'alberti') {
      const top = up[up.length - 1];
      lh([bass, top, up[0], top, bass, top, up[Math.min(1, up.length - 1)], top], sub);
    } else if (texture === 'broken') {
      lh([bass, ...up, bass + 12, ...[...up].reverse().slice(1, -1)], sub);
    } else if (texture === 'arpeggio') {
      const asc = [bass, ...up, ...up.map((q) => q + 12)];
      lh([...asc, ...asc.slice(1, -1).reverse()], sub / 2);
    } else if (texture === 'bass-chord') {
      add(bass, t, t + beat, 2);
      for (let x = t + beat; x < t + len - 1e-9; x += beat) for (const q of up) add(q + 12, x, x + beat, 2);
    } else {
      add(bass, t, t + len / 2, 2);
      add(bass + 12, t + len / 2, t + len, 2);
      for (let x = t + beat; x < t + len - 1e-9; x += 2 * beat) for (const q of up) add(q + 12, x, x + beat, 1);
    }

    if (o.melody !== false) {
      const foreign = pcs.filter((q) => !scale.includes(q));
      const chordScale = [...scale.filter((s) => !foreign.some((q) => mod12(q - s) === 1 || mod12(s - q) === 1)), ...foreign];
      for (let x = t; x < t + len - 1e-9; ) {
        const target = nearestPc(pcs, mel + (r() < 0.5 ? 2 : -2), 64, 86);
        const hold = r() < 0.15 && x + 2 * beat <= t + len ? 2 * beat : beat;
        if (hold === beat && r() < (o.passing ?? 0.4)) {
          add(target, x, x + split, 1);
          const dir = r() < 0.5 ? 1 : -1;
          let q = target + dir;
          while (!chordScale.includes(mod12(q))) q += dir;
          add(q, x + split, x + beat, 1);
          mel = q;
        } else {
          add(target, x, x + hold, 1);
          mel = target;
        }
        x += hold;
      }
    }
    t += len;
  }
  return { notes, ctx, truth };
}

const STEP_PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 } as const;
export const namePc = (n: ChordSymbol['root']): number => mod12(STEP_PC[n.step] + n.alter);

export interface Accuracy {
  exact: number;
  rootKind: number;
  root: number;
}

export function accuracy(symbols: ChordSymbol[], truth: Truth[]): Accuracy {
  const syms = [...symbols].sort((a, b) => a.tick - b.tick);
  let total = 0;
  const hit = { exact: 0, rootKind: 0, root: 0 };
  for (const tr of truth) {
    total += tr.end - tr.start;
    for (let i = 0; i < syms.length; i++) {
      const s = syms[i];
      const a = Math.max(tr.start, s.tick);
      const b = Math.min(tr.end, i + 1 < syms.length ? syms[i + 1].tick : Infinity);
      if (b <= a) continue;
      const root = namePc(s.root) === tr.root;
      const kind = s.kind === tr.kind;
      const bass = (s.bass ? namePc(s.bass) : -1) === tr.bass;
      if (root) hit.root += b - a;
      if (root && kind) hit.rootKind += b - a;
      if (root && kind && bass) hit.exact += b - a;
    }
  }
  return { exact: hit.exact / total, rootKind: hit.rootKind / total, root: hit.root / total };
}
