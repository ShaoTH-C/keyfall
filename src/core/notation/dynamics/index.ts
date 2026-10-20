import type { AnalyzeDynamics, DynamicMark, DynamicsResult, Loudness, NoteInput, TimedNote, Wedge } from '../../contracts.ts';
import { DEFAULT_SECTION_PARAMS, sectionMarks, type SectionParams } from './sections.ts';
import { DEFAULT_WRITTEN_PARAMS, repeatShare, writtenDynamics, type WrittenParams } from './written.ts';

export interface DynamicsParams {
  percentile: number;
  // dB per tenfold of notes struck together
  polyphonyDb: number;
  chordSec: number;
  attackSec: number;
  ringSec: number;
  ringFloor: number;
  carryBeats: number;
  smoothBars: number;
  smoothMinBeats: number;
  wedgeDb: number;
  wedgeBars: [number, number];
  flatDb: number;
  wedgeSteps: number;
  wedgeStepShare: number;
  velocity: { mid: number; perDb: number; range: [number, number] };
  minCoverage: number;
  minBars: number;
  minSec: number;
  sections: SectionParams;
  written: WrittenParams;
}

export const DEFAULT_DYNAMICS_PARAMS: DynamicsParams = {
  percentile: 0.9,
  polyphonyDb: 7,
  chordSec: 0.03,
  attackSec: 0.1,
  ringSec: 0.06,
  ringFloor: 0.1,
  carryBeats: 4,
  smoothBars: 1,
  smoothMinBeats: 5,
  wedgeDb: 6,
  wedgeBars: [2, 8],
  flatDb: 0.5,
  wedgeSteps: 4,
  wedgeStepShare: 0.6,
  velocity: { mid: 64, perDb: 3.5, range: [20, 120] },
  minCoverage: 0.5,
  minBars: 8,
  minSec: 16,
  sections: DEFAULT_SECTION_PARAMS,
  written: DEFAULT_WRITTEN_PARAMS,
};

export { LEVELS } from './levels.ts';

// inverse of velocity.perDb
export const DB_PER_VELOCITY = 1 / 3.5;
const SYNTH_DT = 0.02;
const SYNTH_PROMPT = 0.75;
const SYNTH_TAU_PROMPT = 0.15;
const SYNTH_TAU = 1.5;
const SYNTH_TAU_RELEASE = 0.1;
const SYNTH_TAIL = 0.5;

export interface BeatLevel {
  tick: number;
  raw: number;
  level: number;
  struck: number;
}

export interface DynamicsAnalysis extends DynamicsResult {
  beats: BeatLevel[];
  baseline: number;
  coverage: number;
  method: 'written' | 'sections' | 'none';
}

export const analyzeDynamics: AnalyzeDynamics = (notes, loudness, grid) => {
  const a = analyzeDynamicsWith(notes, loudness, grid);
  return { marks: a.marks, wedges: a.wedges, velocities: a.velocities, warnings: a.warnings };
};

// a MusicXML import without dynamics is all 80
export function velocitiesKnown(notes: NoteInput[]): boolean {
  const seen = new Map<string, number>();
  let varied = false;
  for (const n of notes) {
    const v = n.velocity;
    if (typeof v !== 'number' || !Number.isFinite(v)) return false;
    const hand = n.hand ?? '';
    const first = seen.get(hand);
    if (first === undefined) seen.set(hand, v);
    else if (v !== first) varied = true;
  }
  return varied;
}

export function loudnessFromVelocities(notes: NoteInput[]): Loudness {
  const valid = notes.filter((n) => Number.isFinite(n.onset) && Number.isFinite(n.offset) && typeof n.velocity === 'number' && Number.isFinite(n.velocity));
  if (!valid.length) return { t0: 0, dt: SYNTH_DT, db: new Float32Array(0), source: 'velocity' };
  const dt = SYNTH_DT;
  let minOnset = Infinity;
  let maxEnd = -Infinity;
  for (const n of valid) {
    minOnset = Math.min(minOnset, n.onset);
    maxEnd = Math.max(maxEnd, Math.max(n.onset, n.offset) + SYNTH_TAIL);
  }
  const t0 = Math.floor(minOnset / dt) * dt;
  const bins = Math.ceil((maxEnd - t0) / dt) + 1;
  const power = new Float64Array(bins);
  for (const n of valid) {
    const p = Math.pow(10, ((n.velocity! - 127) * DB_PER_VELOCITY) / 10);
    const j0 = Math.max(0, Math.floor((n.onset - t0) / dt));
    const j1 = Math.min(bins, Math.ceil((Math.max(n.onset, n.offset) + SYNTH_TAIL - t0) / dt));
    const held = Math.max(0, n.offset - n.onset);
    for (let j = j0; j < j1; j++) {
      const t = Math.max(0, t0 + (j + 0.5) * dt - n.onset);
      const ring = SYNTH_PROMPT * Math.exp(-t / SYNTH_TAU_PROMPT) + (1 - SYNTH_PROMPT) * Math.exp(-t / SYNTH_TAU);
      power[j] += p * ring * (t > held ? Math.exp(-(t - held) / SYNTH_TAU_RELEASE) : 1);
    }
  }
  const db = new Float32Array(bins);
  for (let j = 0; j < bins; j++) db[j] = power[j] > 0 ? 10 * Math.log10(power[j]) : NaN;
  return { t0, dt, db, source: 'velocity' };
}

export function analyzeDynamicsWith(
  notes: TimedNote[],
  loudness: Loudness,
  grid: { beatTicks: number; barTicks: number; pickupTicks: number; beats: number[] },
  params: DynamicsParams = DEFAULT_DYNAMICS_PARAMS,
): DynamicsAnalysis {
  const empty: DynamicsAnalysis = { marks: [], wedges: [], velocities: new Map(), warnings: [], beats: [], baseline: NaN, coverage: 0, method: 'none' };
  const src = notes.filter((n) => Number.isFinite(n.start) && Number.isFinite(n.end) && Number.isFinite(n.srcOnset) && Number.isFinite(n.srcOffset));
  if (!src.length || !(grid.beatTicks > 0) || !(grid.barTicks > 0)) return empty;

  const minStart = src.reduce((m, n) => Math.min(m, n.start), Infinity);
  const maxEnd = src.reduce((m, n) => Math.max(m, n.end), -Infinity);
  const firstTick = Math.min(Math.floor(-Math.max(0, grid.pickupTicks) / grid.beatTicks), Math.floor(minStart / grid.beatTicks)) * grid.beatTicks;
  const count = Math.max(1, Math.ceil((maxEnd - firstTick) / grid.beatTicks));
  const warnings: string[] = [];
  const fromVelocities = loudness.source === 'velocity';

  const coverage = coverageOf(loudness, src);
  if (coverage < params.minCoverage) warnings.push(`loudness covers ${Math.round(coverage * 100)} % of the piece, dynamics written for that part`);

  const onsets = src.map((n) => n.srcOnset).sort((a, b) => a - b);
  const strike = src.map((n) => (fromVelocities ? (n.velocity - 127) * DB_PER_VELOCITY : strikeLevel(loudness, n.srcOnset, params)));
  const together = src.map((n) => (fromVelocities ? 1 : Math.max(1, lowerBound(onsets, n.srcOnset + params.chordSec + 1e-9) - lowerBound(onsets, n.srcOnset - params.chordSec))));
  const own = strike.map((l, k) => l - params.polyphonyDb * Math.log10(together[k]));
  const touch = strike.map((l, k) => l - 10 * Math.log10(together[k]));

  const perBeat: number[][] = Array.from({ length: count }, () => []);
  src.forEach((n, k) => {
    const i = Math.floor((n.start - firstTick) / grid.beatTicks);
    if (i >= 0 && i < count && Number.isFinite(own[k])) perBeat[i].push(own[k]);
  });
  const beats: BeatLevel[] = [];
  let last = NaN;
  let since = Infinity;
  for (let i = 0; i < count; i++) {
    const struck = perBeat[i].length;
    let raw = NaN;
    if (struck) {
      raw = percentile(perBeat[i], params.percentile);
      last = raw;
      since = 0;
    } else if (++since <= params.carryBeats) raw = last;
    beats.push({ tick: firstTick + i * grid.beatTicks, raw, level: NaN, struck });
  }
  const beatsPerBar = Math.ceil(grid.barTicks / grid.beatTicks);
  const width = Math.max(3, Math.max(params.smoothMinBeats, Math.round(params.smoothBars * beatsPerBar)) | 1);
  const smoothed = medianSmooth(
    beats.map((b) => b.raw),
    width,
  );
  const baseline = median(smoothed.filter(Number.isFinite));
  beats.forEach((b, i) => (b.level = smoothed[i] - baseline));

  const velocities = new Map<number, number>();
  if (fromVelocities) for (const n of src) velocities.set(n.id, n.velocity);
  else if (Number.isFinite(baseline)) {
    const [lo, hi] = params.velocity.range;
    src.forEach((n, k) => {
      if (!Number.isFinite(own[k])) return;
      const v = Math.round(params.velocity.mid + params.velocity.perDb * (own[k] - baseline));
      velocities.set(n.id, Math.max(lo, Math.min(hi, v)));
    });
  }

  const bars = (maxEnd - minStart) / grid.barTicks;
  const seconds = src.reduce((m, n) => Math.max(m, n.srcOffset), -Infinity) - src.reduce((m, n) => Math.min(m, n.srcOnset), Infinity);
  const result = { velocities, warnings, beats, baseline, coverage };
  if (bars < params.minBars || seconds < params.minSec) {
    warnings.push('too short for dynamics');
    return { ...result, marks: [], wedges: [], method: 'none' };
  }
  // bar 0 is the pickup
  const lead = grid.pickupTicks > 0 ? 1 : 0;
  const bar = (tick: number) => (tick < 0 ? 0 : Math.floor(tick / grid.barTicks) + lead);
  const barStart = (b: number) => (lead && b === 0 ? -grid.pickupTicks : (b - lead) * grid.barTicks);
  if (fromVelocities && repeatShare(src) >= params.written.share) {
    return { ...result, ...writtenDynamics(src, grid, bar, params.written), method: 'written' };
  }
  if (!Number.isFinite(baseline)) return { ...result, marks: [], wedges: [], method: 'none' };

  const starts = src.map((n) => n.start).sort((a, b) => a - b);
  const snap = (i: number): number => {
    const tick = firstTick + i * grid.beatTicks;
    const k = lowerBound(starts, tick);
    return k < starts.length && starts[k] < tick + grid.beatTicks ? starts[k] : tick;
  };
  const runs = hairpins(
    beats.map((b) => b.level),
    beats.map((b) => b.raw - baseline),
    grid.beatTicks,
    grid.barTicks,
    params,
  );
  const wedges: Wedge[] = runs.map((r) => ({ start: snap(r.from), end: snap(r.to), kind: r.rise > 0 ? 'crescendo' : 'diminuendo' }));
  const spb = secondsPerBeat(src, grid);
  const window = { before: 1.5 * loudness.dt, after: params.attackSec, chordSec: params.chordSec };
  const marks = sectionMarks(src, loudness, { of: bar, start: barStart }, window, spb > 0 ? (spb * grid.barTicks) / grid.beatTicks : NaN, params.sections, touch);
  return { ...result, marks: alongHairpins(marks, wedges), wedges, method: 'sections' };
}

function alongHairpins(marks: DynamicMark[], wedges: Wedge[]): DynamicMark[] {
  const out: DynamicMark[] = [];
  for (const m of marks) {
    const w = wedges.find((x) => m.tick > x.start && m.tick < x.end);
    const tick = w ? w.end : m.tick;
    const last = out[out.length - 1];
    if (last && last.tick >= tick) out[out.length - 1] = { tick: last.tick, level: m.level };
    else out.push({ tick, level: m.level });
  }
  return out.filter((m, i) => !i || m.level !== out[i - 1].level);
}

function secondsPerBeat(notes: TimedNote[], grid: { beatTicks: number; beats: number[] }): number {
  const gaps: number[] = [];
  for (let i = 1; i < grid.beats.length; i++) {
    const g = grid.beats[i] - grid.beats[i - 1];
    if (Number.isFinite(g) && g > 0) gaps.push(g);
  }
  if (gaps.length) return median(gaps);
  let a = notes[0];
  let b = notes[0];
  for (const n of notes) {
    if (n.start < a.start) a = n;
    if (n.start > b.start) b = n;
  }
  const s = ((b.srcOnset - a.srcOnset) / (b.start - a.start)) * grid.beatTicks;
  return s > 0 ? s : NaN;
}

function lowerBound(a: number[], x: number): number {
  let lo = 0;
  let hi = a.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (a[mid] < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function binRange(l: Loudness, s0: number, s1: number): [number, number] {
  const lo = Math.floor((s0 - l.t0) / l.dt);
  const hi = Math.max(lo + 1, Math.ceil((s1 - l.t0) / l.dt));
  return [Math.max(0, lo), Math.min(l.db.length, hi)];
}

function strikeLevel(l: Loudness, onset: number, p: DynamicsParams): number {
  if (!(l.dt > 0) || !l.db.length) return NaN;
  const [a0, a1] = binRange(l, onset - 1.5 * l.dt, onset + p.attackSec);
  let peak = NaN;
  for (let j = a0; j < a1; j++) {
    const x = l.db[j];
    if (Number.isFinite(x) && !(peak >= x)) peak = x;
  }
  if (!Number.isFinite(peak)) return NaN;
  const [r0, r1] = binRange(l, onset - p.ringSec - 0.5 * l.dt, onset - 0.5 * l.dt);
  let ring = Infinity;
  for (let j = r0; j < r1 && j < a0; j++) {
    const x = l.db[j];
    if (Number.isFinite(x) && x < ring) ring = x;
  }
  const after = Math.pow(10, peak / 10);
  const before = Number.isFinite(ring) ? Math.pow(10, ring / 10) : 0;
  return 10 * Math.log10(Math.max(after - before, p.ringFloor * after));
}

function coverageOf(l: Loudness, notes: TimedNote[]): number {
  if (!(l.dt > 0)) return 0;
  const s0 = notes.reduce((m, n) => Math.min(m, n.srcOnset), Infinity);
  const s1 = notes.reduce((m, n) => Math.max(m, n.srcOffset), -Infinity);
  const total = Math.max(1, Math.ceil((s1 - s0) / l.dt));
  const [lo, hi] = binRange(l, s0, s1);
  let known = 0;
  for (let j = lo; j < hi; j++) if (Number.isFinite(l.db[j])) known++;
  return Math.min(1, known / total);
}

function percentile(v: number[], p: number): number {
  const s = [...v].sort((a, b) => a - b);
  const r = p * (s.length - 1);
  const k = Math.floor(r);
  return k + 1 < s.length ? s[k] + (r - k) * (s[k + 1] - s[k]) : s[k];
}

function median(v: number[]): number {
  if (!v.length) return NaN;
  const s = [...v].sort((a, b) => a - b);
  const h = s.length >> 1;
  return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
}

function medianSmooth(v: number[], width: number): number[] {
  const half = Math.floor(width / 2);
  return v.map((x, i) => {
    if (!Number.isFinite(x)) return NaN;
    const w: number[] = [];
    for (let j = Math.max(0, i - half); j <= Math.min(v.length - 1, i + half); j++) if (Number.isFinite(v[j])) w.push(v[j]);
    return median(w);
  });
}

interface Run {
  from: number;
  to: number;
  rise: number;
}

function hairpins(level: number[], raw: number[], beatTicks: number, barTicks: number, p: DynamicsParams): Run[] {
  const n = level.length;
  const minLen = Math.ceil((p.wedgeBars[0] * barTicks) / beatTicks);
  const maxLen = Math.floor((p.wedgeBars[1] * barTicks) / beatTicks);
  const out: Run[] = [];
  for (const dir of [1, -1]) {
    const step = (i: number) => dir * (level[i + 1] - level[i]);
    const rawStep = (i: number) => dir * (raw[i + 1] - raw[i]);
    let i = 0;
    while (i < n) {
      if (!Number.isFinite(level[i])) {
        i++;
        continue;
      }
      let j = i;
      while (j + 1 < n && Number.isFinite(level[j + 1]) && step(j) >= -p.flatDb) j++;
      let a = i;
      while (a < j && step(a) <= p.flatDb) a++;
      let b = j;
      while (b > a && step(b - 1) <= p.flatDb) b--;
      if (b > a) {
        if (b - a > maxLen) {
          let best = a;
          for (let s = a; s + maxLen <= b; s++) if (dir * (level[s + maxLen] - level[s]) > dir * (level[best + maxLen] - level[best])) best = s;
          a = best;
          b = best + maxLen;
          while (a < b && step(a) <= p.flatDb) a++;
          while (b > a && step(b - 1) <= p.flatDb) b--;
        }
        if (a + 1 < b && Number.isFinite(rawStep(a)) && rawStep(a) <= p.flatDb) a++;
        if (b + 1 < n && b - a < maxLen && Number.isFinite(rawStep(b)) && rawStep(b) > p.flatDb && step(b) >= -p.flatDb) b++;
        const rise = level[b] - level[a];
        let rising = 0;
        let largest = 0;
        for (let s = a; s < b; s++) {
          if (step(s) > p.flatDb) rising++;
          largest = Math.max(largest, step(s));
        }
        const spread = rising >= p.wedgeSteps && largest <= p.wedgeStepShare * dir * rise;
        if (spread && b - a >= minLen && b - a <= maxLen && dir * rise >= p.wedgeDb) out.push({ from: a, to: b, rise });
      }
      i = j + 1;
    }
  }
  out.sort((x, y) => x.from - y.from || Math.abs(y.rise) - Math.abs(x.rise));
  const kept: Run[] = [];
  for (const r of out) {
    const last = kept[kept.length - 1];
    if (last && r.from < last.to) {
      if (Math.abs(r.rise) > Math.abs(last.rise)) kept[kept.length - 1] = r;
      continue;
    }
    kept.push(r);
  }
  return kept;
}
