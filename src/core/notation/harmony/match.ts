import type { ChordKind } from '../../contracts.ts';
import { mod, pcOf, tonicOf } from '../pitch/theory.ts';
import type { Mode } from '../pitch/theory.ts';
import { CHORD_KINDS, CHORD_TONES } from './templates.ts';
import type { ToneRole } from './templates.ts';

export interface Metric {
  bar: number;
  half: number;
  beat: number;
  sub: number;
  off: number;
}

export interface HarmonyParams {
  nonChord: number;
  toneWeight: Record<ToneRole, number>;
  kindPrior: Record<ChordKind, number>;
  chromatic: number;
  chromaticRoot: number;
  secondaryDominant: number;
  rootBass: number;
  foreignBass: number;
  bassWeight: number;
  melodyWeight: number;
  metric: Metric;
  accompanimentMetric: Metric;
  boundary: { bar: number; half: number; beat: number };
  beatChanges: boolean;
  maxSegmentBars: number;
  susPassing: number;
  powerTriad: boolean;
  minPolyphony: number;
  minSegmentPolyphony: number;
  minPcShare: number;
  minShortPcs: number;
  minFit: number;
  maxThird: number;
  susInversion: number;
  restateBars: number;
  confidenceScale: number;
}

export const DEFAULT_HARMONY_PARAMS: HarmonyParams = {
  nonChord: 0.2,
  toneWeight: { root: 1, third: 1, fifth: 0.7, altered: 1, seventh: 0.5, ninthSeventh: 1, sixth: 0.5, ninth: 0.4, sus: 1 },
  kindPrior: {
    major: 0,
    minor: 0,
    dominant: 0,
    'minor-seventh': 0,
    'major-seventh': 0,
    diminished: -0.1,
    'half-diminished': -0.1,
    'diminished-seventh': -0.12,
    augmented: -0.25,
    'major-sixth': -0.12,
    'minor-sixth': -0.15,
    'dominant-ninth': -0.12,
    'major-ninth': -0.14,
    'minor-ninth': -0.14,
    'suspended-fourth': -0.15,
    'suspended-second': -0.2,
    power: -0.35,
  },
  chromatic: 0.12,
  chromaticRoot: 0.08,
  secondaryDominant: 0.3,
  rootBass: 0.15,
  foreignBass: 0.1,
  bassWeight: 2,
  melodyWeight: 1,
  metric: { bar: 1, half: 0.9, beat: 0.8, sub: 0.4, off: 0.3 },
  accompanimentMetric: { bar: 1, half: 0.95, beat: 0.9, sub: 0.8, off: 0.7 },
  boundary: { bar: 0.2, half: 0.45, beat: 0.7 },
  beatChanges: false,
  maxSegmentBars: 4,
  susPassing: 1,
  powerTriad: true,
  minPolyphony: 0.1,
  minSegmentPolyphony: 0.25,
  minPcShare: 0.02,
  minShortPcs: 3,
  minFit: 0.5,
  maxThird: 0.05,
  susInversion: 0.3,
  restateBars: 4,
  confidenceScale: 0.25,
};

export interface KeyRef {
  fifths: number;
  mode: Mode;
}

export interface ChordFit {
  root: number;
  kind: ChordKind;
  score: number;
  fit: number;
}

// by interval above the tonic, 0.5 for tones borrowed from minor
const MAJOR_COST = [0, 1, 0, 0.5, 0, 0, 1, 0, 0.5, 0, 0.5, 0];
// natural minor plus the raised 6th and 7th
const MINOR_COST = [0, 1, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0];
const DOMINANT_LIKE = new Set<ChordKind>(['major', 'dominant', 'dominant-ninth']);

const MAJOR_SCALE = [0, 2, 4, 5, 7, 9, 11];
const NATURAL_MINOR = [0, 2, 3, 5, 7, 8, 10];

// with the raised degrees A minor would get F minor and B minor
export function diatonicTriad(root: number, key: KeyRef): ChordKind | null {
  const tonic = pcOf(tonicOf(key.fifths, key.mode));
  const scale = key.mode === 'minor' ? NATURAL_MINOR : MAJOR_SCALE;
  const inKey = (pc: number) => scale.includes(mod(pc - tonic, 12));
  if (!inKey(root) || !inKey(root + 7)) return null;
  if (inKey(root + 4)) return 'major';
  return inKey(root + 3) ? 'minor' : null;
}

interface KindTable {
  kind: ChordKind;
  iv: number[];
  // log p(tone) - log p(non-chord tone)
  gain: number[];
  share: number[];
  mask: number;
  thirdless: boolean;
}

export class ChordScorer {
  readonly params: HarmonyParams;
  readonly kinds: KindTable[];
  private keyTables = new Map<string, Float64Array>();

  constructor(params: HarmonyParams = DEFAULT_HARMONY_PARAMS) {
    this.params = params;
    const nct = params.nonChord / 12;
    this.kinds = CHORD_KINDS.map((kind) => {
      const tones = CHORD_TONES[kind];
      const weight = (t: (typeof tones)[number]) => params.toneWeight[t.role];
      const total = tones.reduce((s, t) => s + weight(t), 0);
      return {
        kind,
        iv: tones.map((t) => t.iv),
        gain: tones.map((t) => Math.log(((1 - params.nonChord) * weight(t)) / total + nct) - Math.log(nct)),
        share: tones.map((t) => weight(t) / total),
        mask: tones.reduce((m, t) => m | (1 << t.iv), 0),
        thirdless: !tones.some((t) => t.role === 'third'),
      };
    });
  }

  keyTable(key: KeyRef | null): Float64Array {
    const id = key ? `${key.fifths}${key.mode}` : '-';
    let t = this.keyTables.get(id);
    if (t) return t;
    const p = this.params;
    t = new Float64Array(12 * this.kinds.length);
    const tonic = key ? pcOf(tonicOf(key.fifths, key.mode)) : 0;
    const cost = key?.mode === 'minor' ? MINOR_COST : MAJOR_COST;
    const inKey = (pc: number) => cost[mod(pc - tonic, 12)] === 0;
    for (let root = 0; root < 12; root++) {
      this.kinds.forEach((k, ki) => {
        let v = p.kindPrior[k.kind];
        if (key) {
          let chrom = 0;
          for (const iv of k.iv) chrom += cost[mod(root + iv - tonic, 12)];
          const target = mod(root + 5, 12);
          if (DOMINANT_LIKE.has(k.kind) && inKey(target) && target !== tonic) chrom *= p.secondaryDominant;
          v -= p.chromatic * chrom + p.chromaticRoot * cost[mod(root - tonic, 12)];
        }
        t![root * this.kinds.length + ki] = v;
      });
    }
    this.keyTables.set(id, t);
    return t;
  }

  score(w: ArrayLike<number>, mass: number, bass: number, table: Float64Array, root: number, ki: number): number {
    const k = this.kinds[ki];
    if (k.thirdless && Math.max(w[(root + 3) % 12], w[(root + 4) % 12]) > this.params.maxThird * mass) return -Infinity;
    let s = 0;
    for (let i = 0; i < k.iv.length; i++) s += w[(root + k.iv[i]) % 12] * k.gain[i];
    let prior = table[root * this.kinds.length + ki];
    if (bass >= 0) {
      const rel = mod(bass - root, 12);
      if (rel === 0) prior += this.params.rootBass;
      else if (!(k.mask & (1 << rel))) prior -= this.params.foreignBass;
      if (rel !== 0 && k.thirdless) prior -= this.params.susInversion;
    }
    return s + mass * prior;
  }

  best(w: ArrayLike<number>, mass: number, bass: number, table: Float64Array): { root: number; ki: number; score: number } {
    let best = { root: 0, ki: 0, score: -Infinity };
    for (let root = 0; root < 12; root++) {
      for (let ki = 0; ki < this.kinds.length; ki++) {
        const s = this.score(w, mass, bass, table, root, ki);
        if (s > best.score) best = { root, ki, score: s };
      }
    }
    return best;
  }
}

export function rankChords(w: ArrayLike<number>, bass = -1, key: KeyRef | null = null, scorer = new ChordScorer()): ChordFit[] {
  let mass = 0;
  for (let pc = 0; pc < 12; pc++) mass += w[pc];
  const table = scorer.keyTable(key);
  const out: ChordFit[] = [];
  for (let root = 0; root < 12; root++) {
    scorer.kinds.forEach((k, ki) => {
      let inside = 0;
      for (const iv of k.iv) inside += w[(root + iv) % 12];
      out.push({ root, kind: k.kind, score: scorer.score(w, mass, bass, table, root, ki), fit: mass > 0 ? inside / mass : 0 });
    });
  }
  return out.sort((a, b) => b.score - a.score);
}
