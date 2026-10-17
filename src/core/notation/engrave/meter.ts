import { TPQ } from '../../contracts.ts';

export type NoteType = 'breve' | 'whole' | 'half' | 'quarter' | 'eighth' | '16th' | '32nd' | '64th' | '128th';

const WHOLE = TPQ * 4;
// 128th note
export const MIN_UNIT = TPQ / 32;

const BASES: [NoteType, number][] = [
  ['breve', WHOLE * 2],
  ['whole', WHOLE],
  ['half', WHOLE / 2],
  ['quarter', WHOLE / 4],
  ['eighth', WHOLE / 8],
  ['16th', WHOLE / 16],
  ['32nd', WHOLE / 32],
  ['64th', WHOLE / 64],
  ['128th', WHOLE / 128],
];

export const BEAMS: Record<NoteType, number> = {
  breve: 0, whole: 0, half: 0, quarter: 0, eighth: 1, '16th': 2, '32nd': 3, '64th': 4, '128th': 5,
};

export function typeTicks(type: NoteType): number {
  for (const [t, v] of BASES) if (t === type) return v;
  return 0;
}

export interface NoteValue {
  type: NoteType;
  dots: 0 | 1;
}

export function noteValue(d: number): NoteValue | null {
  for (const [type, v] of BASES) {
    if (d === v) return { type, dots: 0 };
    if (d * 2 === v * 3) return { type, dots: 1 };
  }
  return null;
}

export function symbolCount(d: number): number {
  if (d <= 0) return 0;
  let n = 0;
  let rest = d;
  while (rest > 0) {
    let step = 0;
    for (const [, v] of BASES) {
      if (v * 1.5 <= rest && Number.isInteger(v * 1.5)) {
        step = v * 1.5;
        break;
      }
      if (v <= rest) {
        step = v;
        break;
      }
    }
    if (!step) return n + 99;
    rest -= step;
    n++;
  }
  return n;
}

export function decompose(d: number): NoteValue[] {
  const out: NoteValue[] = [];
  let rest = d;
  while (rest > 0) {
    let hit: NoteValue | null = null;
    let used = 0;
    for (const [type, v] of BASES) {
      if (v * 1.5 <= rest && Number.isInteger(v * 1.5)) {
        hit = { type, dots: 1 };
        used = v * 1.5;
        break;
      }
      if (v <= rest) {
        hit = { type, dots: 0 };
        used = v;
        break;
      }
    }
    if (!hit) break;
    out.push(hit);
    rest -= used;
  }
  return out;
}

export interface Meter {
  num: number;
  den: number;
  bar: number;
  beat: number;
  beats: number;
  compound: boolean;
  levels: number[];
  beatLevel: number;
}

export function makeMeter(num: number, den: number): Meter {
  const unit = WHOLE / den;
  const pow2 = Number.isInteger(den) && den > 0 && (den & (den - 1)) === 0;
  if (!(num > 0) || !Number.isInteger(num) || !pow2 || unit < MIN_UNIT) return makeMeter(4, 4);
  const bar = num * unit;
  const compound = den >= 8 && num % 3 === 0 && num > 3;
  const beat = compound ? 3 * unit : unit;
  const beats = bar / beat;
  const levels = [bar];
  if (beats >= 4 && beats % 2 === 0) levels.push(bar / 2);
  else if (beats >= 6 && beats % 3 === 0) levels.push(bar / 3);
  if (beat < bar) levels.push(beat);
  const beatLevel = levels.length - 1;
  let d = beat;
  if (compound) {
    d = unit;
    levels.push(d);
  }
  while (d / 2 >= MIN_UNIT && Number.isInteger(d / 2)) {
    d /= 2;
    levels.push(d);
  }
  return { num, den, bar, beat, beats, compound, levels, beatLevel };
}

function levelOf(pos: number, levels: number[]): number {
  for (let i = 0; i < levels.length; i++) if (pos % levels[i] === 0) return -i;
  return -levels.length;
}

function strongestInside(a: number, b: number, levels: number[]): { pos: number; level: number; count: number } | null {
  for (let i = 0; i < levels.length; i++) {
    const d = levels[i];
    const first = Math.floor(a / d) * d + d;
    if (first < b) return { pos: first, level: -i, count: Math.ceil((b - first) / d) };
  }
  return null;
}

export interface SplitRules {
  levels: number[];
  // 1 lets a note syncopate one level, rests get 0
  tolerance: number;
  strictLevel?: number;
  count?: (d: number) => number;
}

// the beat-hierarchy splitting MuseScore documents, reimplemented
export function splitPoints(a: number, b: number, rules: SplitRules): number[] {
  const { levels, tolerance } = rules;
  const count = rules.count ?? symbolCount;
  const lv = new Map<number, number>([
    [a, levelOf(a, levels)],
    [b, levelOf(b, levels)],
  ]);
  const queue: [number, number][] = [[a, b]];
  while (queue.length) {
    const [x, y] = queue.pop()!;
    const m = strongestInside(x, y, levels);
    if (!m) continue;
    const eff = m.level + m.count - 1;
    if (eff > lv.get(x)! || eff > lv.get(y)!) {
      lv.set(m.pos, m.level);
      queue.push([x, m.pos], [m.pos, y]);
    }
  }
  const pts = [...lv.keys()].sort((p, q) => p - q);
  for (let changed = true; changed; ) {
    changed = false;
    for (let i = 1; i + 1 < pts.length; i++) {
      const [p1, p2, p3] = [pts[i - 1], pts[i], pts[i + 1]];
      const l2 = lv.get(p2)!;
      const tol = rules.strictLevel !== undefined && l2 === -rules.strictLevel ? 0 : tolerance;
      if (l2 - lv.get(p1)! <= tol && l2 - lv.get(p3)! <= tol && count(p3 - p1) < count(p2 - p1) + count(p3 - p2)) {
        pts.splice(i, 1);
        changed = true;
        break;
      }
    }
  }
  return pts;
}

export function restPoints(a: number, b: number, meter: Meter): number[] {
  const pts = new Set(splitPoints(a, b, { levels: meter.levels, tolerance: 0 }));
  const { beat } = meter;
  if (meter.beats === 3) {
    for (let p = Math.floor(a / beat) * beat + beat; p < b; p += beat) pts.add(p);
  }
  if (meter.compound) {
    const sub = beat / 3;
    const beatStart = Math.floor(a / beat) * beat;
    if (a % sub !== 0 || a !== beatStart) {
      const beatEnd = beatStart + beat;
      for (let p = Math.floor(a / sub) * sub + sub; p < Math.min(b, beatEnd); p += sub) pts.add(p);
    }
  }
  return [...pts].sort((p, q) => p - q);
}

export function notePoints(a: number, b: number, meter: Meter): number[] {
  return splitPoints(a, b, {
    levels: meter.levels,
    tolerance: 1,
    strictLevel: meter.compound ? meter.beatLevel : undefined,
  });
}

export function beamWindows(meter: Meter): { size: number; mergePairs: boolean } {
  if (meter.compound) return { size: meter.beat, mergePairs: false };
  if (meter.den === 8 && meter.num === 3) return { size: meter.bar, mergePairs: false };
  if (meter.den >= 8) return { size: Math.min(meter.bar, TPQ), mergePairs: false };
  if (meter.den === 4) return { size: meter.beat, mergePairs: meter.num === 4 };
  return { size: Math.min(meter.beat / 2, meter.bar), mergePairs: true };
}

export function gcd(a: number, b: number): number {
  a = Math.abs(a);
  b = Math.abs(b);
  while (b) [a, b] = [b, a % b];
  return a;
}
