// same measure layout as src/core/import/musicxml.ts, keep them in step
import { TPQ } from '../../src/core/contracts.ts';
import { playOrder } from '../../src/core/import/repeats.ts';
import type { Truth } from './truth.ts';

const EPS = 1e-6;

export interface Timeline {
  ts: [number, number];
  pickupTicks: number;
  barTicks: number;
  beatTicks: number;
  play: number[];
  starts: number[];
  playings(m: number): number[];
  ticks(m: number, pos: number): number[];
  bar(tick: number): number;
  warnings: string[];
}

const isCompound = (ts: [number, number]) => ts[1] === 8 && ts[0] % 3 === 0 && ts[0] > 3;

function measureLengths(content: number[], nominal: number[], implicit: boolean[]): number[] {
  const n = content.length;
  const eq = (a: number, b: number) => Math.abs(a - b) < EPS;
  const short = (i: number) => i > 0 && i < n - 1 && content[i] > EPS && content[i] < nominal[i] - EPS;
  const second = (i: number) => short(i - 1) && eq(content[i - 1] + content[i], nominal[i - 1]);
  return content.map((c, i) => {
    if (!(c > EPS)) return nominal[i];
    if (!short(i) || implicit[i] || second(i) || (short(i + 1) && eq(c + content[i + 1], nominal[i]))) return c;
    return nominal[i];
  });
}

function metreOf(truth: Truth, lengths: number[]): { ts: [number, number]; pickup: number } {
  const sigs = truth.measures.flatMap((x, m) => (x.time ? [{ m, ts: x.time }] : []));
  const same = (a: [number, number], b: [number, number]) => a[0] === b[0] && a[1] === b[1];
  const quarters = (ts: [number, number]) => (ts[0] * 4) / ts[1];
  let i = 0;
  const [first, second] = sigs;
  if (second && first.m === 0 && second.m === 1 && !same(first.ts, second.ts) && lengths[0] < quarters(second.ts) - EPS) i = 1;
  const ts: [number, number] = sigs[i]?.ts ?? [4, 4];
  return { ts, pickup: lengths.length > 1 && lengths[0] < quarters(ts) - EPS ? lengths[0] : 0 };
}

export function timelineOf(truth: Truth): Timeline {
  const warnings: string[] = [];
  const play = playOrder(truth.measures.map((m) => m.marks), warnings);
  const content = play.map((i) => truth.measures[i].length);
  const nominal = play.map((i) => truth.measures[i].nominal);
  const implicit = play.map((i) => truth.measures[i].implicit);
  const lengths = measureLengths(content, nominal, implicit);
  const starts = [0];
  for (const l of lengths) starts.push(starts[starts.length - 1] + l);
  const { ts, pickup } = metreOf(truth, lengths);
  const pickupTicks = Math.round(pickup * TPQ);
  const barTicks = Math.round((ts[0] * 4 * TPQ) / ts[1]);
  const beatTicks = isCompound(ts) ? 1.5 * TPQ : (4 / ts[1]) * TPQ;
  const played = new Map<number, number[]>();
  play.forEach((m, k) => played.set(m, [...(played.get(m) ?? []), k]));
  return {
    ts,
    pickupTicks,
    barTicks,
    beatTicks,
    play,
    starts,
    playings: (m) => played.get(m) ?? [],
    ticks: (m, pos) => (played.get(m) ?? []).map((k) => Math.round((starts[k] + pos) * TPQ) - pickupTicks),
    bar: (tick) => (pickupTicks ? (tick < 0 ? 0 : 1 + Math.floor(tick / barTicks)) : Math.floor(tick / barTicks)),
    warnings,
  };
}
