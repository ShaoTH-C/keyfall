import type { AnalyzeSections, QNote, Section } from '../../contracts.ts';
import { TPQ } from '../../contracts.ts';

export interface SectionParams {
  minBars: number;
  edge: number;
  spacing: number;
  maxLetters: number;
  blocks: number[];
  minBlockSim: number;
  minBarSim: number;
  edgeRatio: number;
  jaccardWeight: number;
  minLoopPeriod: number;
  minSpanBars: number;
  densityRatio: number;
  registerShift: number;
}

export const DEFAULT_SECTION_PARAMS: SectionParams = {
  minBars: 16,
  edge: 4,
  spacing: 8,
  maxLetters: 8,
  blocks: [8, 4],
  // varied verses score 0.61-0.67, at 0.55 chance returns get in
  minBlockSim: 0.6,
  minBarSim: 0.5,
  edgeRatio: 0.8,
  jaccardWeight: 0.6,
  minLoopPeriod: 16,
  minSpanBars: 8,
  densityRatio: 2,
  registerShift: 10,
};

export interface BarPrint {
  // pitch class * 64 + position in eighths
  keys: Set<number>;
  contour: Int8Array;
  count: number;
  lh: number;
}

export interface RepeatRegion {
  lag: number;
  from: number;
  to: number;
  sim: number;
  block: number;
  lead: number;
  tail: number;
}

export type SectionCue = 'return' | 'departure' | 'contrast' | 'echo';

export interface SectionCandidate {
  bar: number;
  cue: SectionCue;
  strength: number;
}

export interface SectionAnalysis {
  bars: number;
  // [0] is the unused pickup bar
  prints: BarPrint[];
  regions: RepeatRegion[];
  candidates: SectionCandidate[];
  sections: Section[];
  warnings: string[];
}

const CONTRAST_WINDOW = 4;
const CONTRAST_MIN_BARS = 3;

const sign = (x: number): number => (x > 0 ? 1 : x < 0 ? -1 : 0);

export function barPrints(notes: QNote[], bars: number, barTicks: number, beatTicks: number): BarPrint[] {
  const compound = ((beatTicks * 4) / TPQ) % 3 === 0;
  const sub = compound ? beatTicks / 3 : beatTicks / 2;
  const keys = Array.from({ length: bars + 1 }, () => new Set<number>());
  const tops = Array.from({ length: bars + 1 }, () => new Map<number, number>());
  const count = new Int32Array(bars + 1);
  const lhSum = new Float64Array(bars + 1);
  const lhN = new Int32Array(bars + 1);
  for (const n of notes) {
    if (!Number.isFinite(n.start) || !Number.isFinite(n.pitch) || n.start < 0) continue;
    const bar = Math.floor(n.start / barTicks) + 1;
    if (bar > bars) continue;
    const off = n.start - (bar - 1) * barTicks;
    const pc = ((Math.round(n.pitch) % 12) + 12) % 12;
    keys[bar].add(pc * 64 + Math.min(63, Math.floor(off / sub)));
    count[bar]++;
    if (n.staff === 2) {
      lhSum[bar] += n.pitch;
      lhN[bar]++;
    } else {
      const t = tops[bar].get(off);
      if (t === undefined || n.pitch > t) tops[bar].set(off, n.pitch);
    }
  }
  const out: BarPrint[] = [];
  let prev = NaN;
  for (let b = 0; b <= bars; b++) {
    const line = [...tops[b].entries()].sort((x, y) => x[0] - y[0]).map((e) => e[1]);
    const contour: number[] = [];
    for (const p of line) {
      if (!Number.isNaN(prev)) contour.push(sign(p - prev));
      prev = p;
    }
    out.push({ keys: keys[b], contour: Int8Array.from(contour), count: count[b], lh: lhN[b] ? lhSum[b] / lhN[b] : NaN });
  }
  return out;
}

export function barSimilarity(a: BarPrint, b: BarPrint, jaccardWeight: number): number {
  const [small, large] = a.keys.size <= b.keys.size ? [a.keys, b.keys] : [b.keys, a.keys];
  let inter = 0;
  for (const k of small) if (large.has(k)) inter++;
  const union = a.keys.size + b.keys.size - inter;
  const jaccard = union ? inter / union : 1;
  const la = a.contour.length;
  const lb = b.contour.length;
  let contour: number;
  if (!la && !lb) contour = 1;
  else if (!la || !lb) contour = 0;
  else {
    // from the end, the first bar of a piece has one sign less
    let same = 0;
    for (let i = 1; i <= Math.min(la, lb); i++) if (a.contour[la - i] === b.contour[lb - i]) same++;
    contour = same / Math.max(la, lb);
  }
  return jaccardWeight * jaccard + (1 - jaccardWeight) * contour;
}

type Sim = (i: number, j: number) => number;

function repeatRegions(sim: Sim, prints: BarPrint[], bars: number, p: SectionParams): RepeatRegion[] {
  const out: RepeatRegion[] = [];
  const covered = new Int32Array(bars + 2);
  const anchor = (b: number, lag: number) => prints[b].count > 0 && prints[b - lag].count > 0 && sim(b, b - lag) >= p.minBarSim;
  for (let lag = 4; lag <= bars - 4; lag++) {
    covered.fill(0);
    for (const block of p.blocks) {
      for (let s = lag + 1; s + block - 1 <= bars; s++) {
        if (!anchor(s, lag) || !anchor(s + block - 1, lag)) continue;
        let sum = 0;
        for (let k = 0; k < block; k++) sum += sim(s + k, s + k - lag);
        if (sum / block >= p.minBlockSim) for (let k = 0; k < block; k++) covered[s + k] = Math.max(covered[s + k], block);
      }
    }
    for (let b = lag + 1; b <= bars; b++) {
      if (!covered[b]) continue;
      let e = b;
      let block = 0;
      let sum = 0;
      while (e <= bars && covered[e]) {
        block = Math.max(block, covered[e]);
        sum += sim(e, e - lag);
        e++;
      }
      const mean = sum / (e - b);
      let from = b;
      let to = e - 1;
      while (from < to && (!prints[from].count || sim(from, from - lag) < p.edgeRatio * mean)) from++;
      while (to > from && (!prints[to].count || sim(to, to - lag) < p.edgeRatio * mean)) to--;
      out.push({ lag, from, to, sim: mean, block, lead: from - b, tail: e - 1 - to });
      b = e;
    }
  }
  return out;
}

const regionQuality = (r: RepeatRegion): number => r.sim * Math.min(1, (r.to - r.from + 1) / 8);

function contrastAt(prints: BarPrint[], g: number, p: SectionParams): number {
  const w = CONTRAST_WINDOW;
  const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
  const before = prints.slice(g - w, g);
  const after = prints.slice(g, g + w);
  let strength = 0;
  const dB = mean(before.map((x) => x.count));
  const dA = mean(after.map((x) => x.count));
  if (dA !== dB) {
    const up = dA > dB;
    const ratio = up ? (dA + 1) / (dB + 1) : (dB + 1) / (dA + 1);
    const held = after.filter((x) => (up ? x.count + 1 >= 1.5 * (dB + 1) : x.count + 1 <= (dB + 1) / 1.5)).length;
    if (ratio >= p.densityRatio && held >= CONTRAST_MIN_BARS) strength = 0.6 + 0.4 * Math.min(1, (ratio - p.densityRatio) / p.densityRatio);
  }
  const lhB = before.filter((x) => !Number.isNaN(x.lh));
  const lhA = after.filter((x) => !Number.isNaN(x.lh));
  if (lhB.length >= CONTRAST_MIN_BARS && lhA.length >= CONTRAST_MIN_BARS) {
    const mB = mean(lhB.map((x) => x.lh));
    const shift = mean(lhA.map((x) => x.lh)) - mB;
    const held = lhA.filter((x) => Math.abs(x.lh - mB) >= 0.75 * p.registerShift && sign(x.lh - mB) === sign(shift)).length;
    if (Math.abs(shift) >= p.registerShift && held >= CONTRAST_MIN_BARS) {
      const s = 0.6 + 0.4 * Math.min(1, (Math.abs(shift) - p.registerShift) / p.registerShift);
      strength = strength ? Math.max(strength, s) + 0.1 : s;
    }
  }
  return strength;
}

function contrastCues(prints: BarPrint[], bars: number, p: SectionParams): SectionCandidate[] {
  const w = CONTRAST_WINDOW;
  const strength = new Float64Array(bars + 3);
  for (let b = 1 + w; b + w - 1 <= bars; b++) strength[b] = contrastAt(prints, b, p);
  const onGrid = (b: number) => ((b - 1) % w === 0 ? 0 : 1);
  const beats = (x: number, y: number) => strength[x] > strength[y] || (strength[x] === strength[y] && (onGrid(x) < onGrid(y) || (onGrid(x) === onGrid(y) && x < y)));
  const out: SectionCandidate[] = [];
  for (let b = 1 + w; b + w - 1 <= bars; b++) {
    if (!strength[b] || (b - 1) % w === 2) continue;
    let top = true;
    for (let k = Math.max(1 + w, b - 2); k <= Math.min(bars - w + 1, b + 2) && top; k++) if (k !== b && beats(k, b)) top = false;
    if (top) out.push({ bar: b, cue: 'contrast', strength: strength[b] });
  }
  return out;
}

const letter = (i: number): string => String.fromCharCode(65 + i);

export function analyzeSectionStructure(
  notes: QNote[],
  grid: { beatTicks: number; barTicks: number; pickupTicks: number; measures: number },
  p: SectionParams = DEFAULT_SECTION_PARAMS,
): SectionAnalysis {
  const warnings: string[] = [];
  const none = (bars: number): SectionAnalysis => ({ bars, prints: [], regions: [], candidates: [], sections: [], warnings });
  const barTicks = grid.barTicks;
  if (!(barTicks > 0) || !Number.isFinite(barTicks)) return none(0);
  const beatTicks = grid.beatTicks > 0 && grid.beatTicks <= barTicks ? grid.beatTicks : Math.min(TPQ, barTicks);
  const pickupBars = grid.pickupTicks > 0 ? Math.ceil(grid.pickupTicks / barTicks) : 0;
  const maxEnd = notes.reduce((m, n) => (Number.isFinite(n.start) && Number.isFinite(n.end) ? Math.max(m, n.end) : m), 0);
  const noteBars = Math.ceil(maxEnd / barTicks - 1e-9);
  const scoreBars = Number.isFinite(grid.measures) ? Math.floor(grid.measures) - pickupBars : 0;
  const bars = Math.max(noteBars, Math.min(scoreBars, noteBars + p.edge));
  if (bars < p.minBars) return none(bars);

  const prints = barPrints(notes, bars, barTicks, beatTicks);
  const simTable = new Float32Array((bars + 1) * (bars + 1)).fill(-1);
  const sim: Sim = (i, j) => {
    const k = i * (bars + 1) + j;
    if (simTable[k] < 0) simTable[k] = simTable[j * (bars + 1) + i] = barSimilarity(prints[i], prints[j], p.jaccardWeight);
    return simTable[k];
  };
  const sounding = (b: number) => b >= 1 && b <= bars && prints[b].count > 0;
  const matches = (b: number, lag: number) => sounding(b) && sounding(b - lag) && sim(b, b - lag) >= p.minBarSim;
  const regions = repeatRegions(sim, prints, bars, p);

  const coveredBy = new Int32Array(bars + 2);
  const interior = new Int32Array(bars + 2);
  for (const r of regions) {
    const long = r.to + r.tail - (r.from - r.lead) + 1 >= p.minSpanBars;
    for (let b = r.from - r.lead; b <= r.to + r.tail; b++) {
      coveredBy[b]++;
      if (long && b > r.from) interior[b]++;
    }
  }

  const cues = new Map<number, SectionCandidate>();
  const agree = new Map<number, number>();
  const offer = (bar: number, cue: SectionCue, strength: number) => {
    const have = cues.get(bar);
    if (!have || strength > have.strength) cues.set(bar, { bar, cue, strength });
    agree.set(bar, (agree.get(bar) ?? 0) + 1);
  };
  for (const r of regions) {
    const q = regionQuality(r);
    const before = r.from - r.lead - 1;
    const len = r.to + r.tail - (r.from - r.lead) + 1;
    const loop = r.lag < p.minLoopPeriod && r.lag - len < 4;
    if (!loop && !interior[r.from] && !matches(before, r.lag)) offer(r.from, 'return', 1 + q);
    let after = r.to + r.tail + 1;
    while (after <= bars && !sounding(after)) after++;
    if (len >= p.minSpanBars && after <= bars && !coveredBy[after] && !matches(after, r.lag) && !matches(after + 1, r.lag)) offer(after, 'departure', 0.8 + q);
  }
  for (const c of contrastCues(prints, bars, p)) offer(c.bar, c.cue, c.strength);

  for (let changed = true, guard = 0; changed && guard < bars; guard++) {
    changed = false;
    for (const [bar, c] of [...cues]) {
      for (const r of regions) {
        if (r.to - r.from + 1 < p.minSpanBars) continue;
        const q = Math.min(c.strength, 1 + regionQuality(r)) - 0.05;
        for (const echo of [bar + r.lag, bar - r.lag]) {
          const inRepeat = echo > bar ? echo : bar;
          if (inRepeat <= r.from || inRepeat > r.to) continue;
          const have = cues.get(echo);
          if (have && have.strength >= q) continue;
          cues.set(echo, { bar: echo, cue: 'echo', strength: q });
          changed = true;
        }
      }
    }
  }

  const candidates = [...cues.values()]
    .filter((c) => c.bar > p.edge && c.bar <= bars - p.edge && sounding(c.bar))
    .map((c) => ({ ...c, strength: c.strength + 0.05 * Math.min(2, (agree.get(c.bar) ?? 1) - 1) }))
    .sort((a, b) => b.strength - a.strength || a.bar - b.bar);
  const chosen: SectionCandidate[] = [];
  for (const c of candidates) if (chosen.every((k) => Math.abs(k.bar - c.bar) >= p.spacing)) chosen.push(c);
  if (chosen.length > p.maxLetters) {
    warnings.push(`${chosen.length} section starts found, the ${p.maxLetters} clearest lettered`);
    chosen.length = p.maxLetters;
  }
  chosen.sort((a, b) => a.bar - b.bar);
  const sections: Section[] = chosen.map((c, i) => ({ tick: (c.bar - 1) * barTicks, label: letter(i) }));
  return { bars, prints, regions, candidates, sections, warnings };
}

export const analyzeSections: AnalyzeSections = (notes, grid) => {
  const a = analyzeSectionStructure(notes, grid);
  return { sections: a.sections, warnings: a.warnings };
};

export const sectionBar = (s: Section, barTicks: number): number => Math.round(s.tick / barTicks) + 1;
