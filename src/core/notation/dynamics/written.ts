import type { DynamicMark, TimedNote, Wedge } from '../../contracts.ts';
import { LEVELS } from './levels.ts';

export interface WrittenParams {
  share: number;
  spikeOnsets: number;
  rampSteps: number;
  rampMin: number;
  rampRunBeats: number;
  gapBeats: number;
}

export const DEFAULT_WRITTEN_PARAMS: WrittenParams = { share: 0.4, spikeOnsets: 2, rampSteps: 3, rampMin: 8, rampRunBeats: 1, gapBeats: 2 };

// pp to ff as MuseScore plays them
export const STANDARD_LADDER = [33, 49, 64, 80, 96, 112];
// 48 of the 235 ASAP scores use this one
export const COMPACT_LADDER = [60, 70, 80, 90, 100, 110];

export function repeatShare(notes: TimedNote[]): number {
  if (notes.length < 2) return 0;
  const s = [...notes].sort((a, b) => a.srcOnset - b.srcOnset || a.pitch - b.pitch);
  let same = 0;
  for (let i = 1; i < s.length; i++) if (s[i].velocity === s[i - 1].velocity) same++;
  return same / (s.length - 1);
}

interface Run {
  v: number;
  first: number;
  last: number;
  onsets: number;
}

function runsOf(notes: TimedNote[]): Run[] {
  const by = new Map<number, Map<number, number>>();
  for (const n of notes) {
    const m = by.get(n.start) ?? new Map<number, number>();
    m.set(n.velocity, (m.get(n.velocity) ?? 0) + 1);
    by.set(n.start, m);
  }
  const runs: Run[] = [];
  for (const [tick, m] of [...by].sort((a, b) => a[0] - b[0])) {
    let v = Infinity;
    let most = 0;
    for (const [x, k] of m) if (k > most || (k === most && x < v)) [v, most] = [x, k];
    const r = runs[runs.length - 1];
    if (r && r.v === v) {
      r.last = tick;
      r.onsets++;
    } else runs.push({ v, first: tick, last: tick, onsets: 1 });
  }
  return runs;
}

const near = (v: number, ladder: number[]) => ladder.some((x) => Math.abs(x - v) <= 1);

function ladderOf(runs: Run[]): number[] {
  let standard = 0;
  let compact = 0;
  let all = 0;
  for (const r of runs) {
    all += r.onsets;
    if (near(r.v, [16, ...STANDARD_LADDER, 126, 127])) standard += r.onsets;
    if (near(r.v, COMPACT_LADDER)) compact += r.onsets;
  }
  return compact > standard + 0.1 * all && compact > 0.5 * all ? COMPACT_LADDER : STANDARD_LADDER;
}

export function levelOf(v: number, ladder: number[]): number {
  for (let k = 0; k + 1 < ladder.length; k++) if (v <= (ladder[k] + ladder[k + 1]) / 2) return k;
  return ladder.length - 1;
}

export function writtenDynamics(notes: TimedNote[], grid: { beatTicks: number; barTicks: number }, barOf: (tick: number) => number, p: WrittenParams): { marks: DynamicMark[]; wedges: Wedge[] } {
  const runs = runsOf(notes);
  if (!runs.length) return { marks: [], wedges: [] };
  for (let k = 1; k + 1 < runs.length; ) {
    const r = runs[k];
    if (runs[k - 1].v === runs[k + 1].v && r.onsets <= p.spikeOnsets && r.last - r.first < grid.beatTicks) {
      runs[k - 1] = { ...runs[k - 1], last: runs[k + 1].last, onsets: runs[k - 1].onsets + r.onsets + runs[k + 1].onsets };
      runs.splice(k, 2);
      if (k > 1) k--;
    } else k++;
  }
  const end = runs[runs.length - 1];
  const prev = runs[runs.length - 2];
  if (prev && prev.onsets > p.spikeOnsets && end.onsets <= p.spikeOnsets && end.last - end.first < grid.beatTicks && end.v > prev.v) {
    runs.splice(-2, 2, { ...prev, last: end.last, onsets: prev.onsets + end.onsets });
  }
  const ladder = ladderOf(runs);
  const half = (ladder[1] - ladder[0]) / 2;
  const onLadder = (v: number) => near(v, ladder) || (ladder === STANDARD_LADDER && (v <= 17 || v >= 125));
  const length = (k: number) => (k + 1 < runs.length ? runs[k + 1].first : runs[k].last + grid.beatTicks) - runs[k].first;
  const inside = (k: number) => !onLadder(runs[k].v) || length(k) <= p.rampRunBeats * grid.beatTicks || (Math.abs(runs[k].v - runs[k - 1].v) < half && Math.abs(runs[k + 1].v - runs[k].v) < half);
  const ramps: { from: number; to: number }[] = [];
  for (let k = 0; k + 1 < runs.length; ) {
    const dir = Math.sign(runs[k + 1].v - runs[k].v);
    let j = k + 1;
    while (j + 1 < runs.length && inside(j) && Math.sign(runs[j + 1].v - runs[j].v) === dir) j++;
    if (j - k >= p.rampSteps && dir * (runs[j].v - runs[k].v) >= p.rampMin) {
      ramps.push({ from: k, to: j });
      k = j;
    } else k++;
  }
  const wedges: Wedge[] = ramps.map((r) => ({ start: runs[r.from].last, end: runs[r.to].first, kind: runs[r.to].v > runs[r.from].v ? 'crescendo' : 'diminuendo' }));
  const skip = new Set<number>();
  for (const r of ramps) {
    for (let k = r.from + 1; k < r.to; k++) skip.add(k);
    if (!onLadder(runs[r.to].v)) skip.add(r.to);
  }
  const marks: DynamicMark[] = [];
  let current = -1;
  let before = -1;
  for (let k = 0; k < runs.length; k++) {
    if (skip.has(k)) continue;
    const level = levelOf(runs[k].v, ladder);
    if (level === current) continue;
    const last = marks[marks.length - 1];
    if (last && barOf(runs[k].first) === barOf(last.tick) && runs[k].first - last.tick < p.gapBeats * grid.beatTicks) {
      if (level === before) marks.pop();
      else last.level = LEVELS[level];
      current = level;
      continue;
    }
    marks.push({ tick: runs[k].first, level: LEVELS[level] });
    before = current;
    current = level;
  }
  return { marks, wedges };
}
