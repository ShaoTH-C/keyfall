import { TPQ } from '../../contracts.ts';
import type { AnalyzeRhythm, RhythmResult, ScoreOptions, TimedNote } from '../../contracts.ts';
import { snapDurations } from './durations.ts';
import { posAt, timeAt } from './grid.ts';
import { bars, beatFeatures, groupScore, groupings, latticeBase, LEVELS, levelScore, onsetView } from './meter.ts';
import type { Bar, Grouping, NoteView, OnsetView } from './meter.ts';
import { closeFinalChord } from './ending.ts';
import { applyJunctions, findFalseJunctions } from './junctions.ts';
import { clusterOnsets, prepare } from './prep.ts';
import type { OnsetEvent, RNote } from './prep.ts';
import { mixtureCap, primePrior, quantize } from './quantize.ts';
import { joinRolls } from './rolls.ts';
import type { QuantResult, QuantSpec } from './quantize.ts';
import { gcd, median } from './stats.ts';
import { tempoMap } from './tempomap.ts';
import { PU, refine, trackPulses } from './track.ts';
import type { Track } from './track.ts';

interface Meter {
  quarter: number;
  g: Grouping;
  bar: Bar;
  ts: [number, number];
  beatTicks: number;
}

export const analyzeRhythm: AnalyzeRhythm = (input, opts) => {
  const warnings: string[] = [];
  const prep = prepare(input);
  if (prep.dropped) warnings.push(`${prep.dropped} notes without a valid onset or pitch were ignored`);
  if (prep.fixedDurations) warnings.push(`${prep.fixedDurations} notes had no positive duration`);
  if (!prep.notes.length) return emptyResult(opts, warnings);
  const anchored = prep.notes.filter((n) => n.anchored);
  let notes = anchored.length ? anchored : prep.notes;
  const loose = anchored.length ? prep.notes.filter((n) => !n.anchored) : [];
  const sigmaIn = median(notes.map((n) => n.sigma));

  let events = clusterOnsets(notes, 0, 0.05);
  let track = trackPulses(events, sigmaIn);
  const steady = track.regime === 'quantised';
  if (track.noisy) {
    const merge = findFalseJunctions(notes, track, sigmaIn);
    if (merge.size) {
      notes = applyJunctions(notes, merge);
      warnings.push(`${merge.size} notes started off the beat grid exactly where the same key's note ended: joined to it as one held note`);
      events = clusterOnsets(notes, 0, 0.05);
      track = refine(events.map((e) => e.t), track.grid, sigmaIn, track.period);
    }
    events = mergeByPosition(notes, events, track.u);
    track = refine(events.map((e) => e.t), track.grid, sigmaIn, track.period);
    if (steady && track.regime !== 'quantised') track = { ...track, regime: 'quantised' };
  }
  if (events.length < 4) warnings.push('very few onsets: tempo and metre are guesses');

  const nv = pulseNotes(notes, track, sigmaIn);
  const ev = onsetView(nv);
  const levels = levelTable(nv, ev, track.period);
  const autoQ = levels[0].q;
  const quarter = autoQ / (opts.tempoScale ?? 1);
  let meter = meterOf(autoQ, levels[0].bars[0].g, levels[0].bars[0].bar);
  if (quarter !== autoQ || opts.timeSignature) {
    const autoBar = meter.bar.beatsPerBar * meter.g.beat;
    const forcedBar = opts.timeSignature ? ((opts.timeSignature[0] * 4) / opts.timeSignature[1]) * quarter : undefined;
    const keep = quarter !== autoQ || forcedBar === autoBar;
    meter = chooseMeter(quarter, nv, ev, opts.timeSignature, keep ? meter.bar.downbeat : undefined);
  }

  const first = track.u[0];
  const last = track.u[track.u.length - 1];
  const barLen = meter.bar.beatsPerBar * meter.g.beat;
  let downbeat = meter.bar.downbeat;
  if (opts.pickupQuarters !== undefined && opts.pickupQuarters >= 0) {
    const want = first + opts.pickupQuarters * quarter;
    downbeat = meter.g.phase + Math.round((want - meter.g.phase) / meter.g.beat) * meter.g.beat;
  }
  if (opts.downbeatShift) downbeat += Math.round(opts.downbeatShift) * meter.g.beat;
  const d0 = downbeat + Math.ceil((first - downbeat) / barLen) * barLen;

  const eighth = meter.quarter / 2;
  const s16 = (meter.quarter / 4 / PU) * track.period;
  const toEighths = (t: number) => (posAt(track.grid, t) * PU - d0) / eighth;
  const nearEighth = (t: number) => Math.abs(toEighths(t) - Math.round(toEighths(t))) * 2 * s16;
  const qEvents = joinRolls(notes, events, Math.min(0.075, 0.4 * s16), Math.min(0.2, 1.2 * s16), nearEighth);
  const res = finalQuantise(notes, loose, qEvents, track, meter, d0, opts, warnings);
  const barTicks = meter.bar.beatsPerBar * meter.beatTicks;
  const byId = new Map([...notes, ...loose].map((n) => [n.id, n]));
  const released = (n: TimedNote) => ((posAt(track.grid, n.srcOffset) * PU - d0) / meter.g.beat) * meter.beatTicks;
  res.notes = closeFinalChord(res.notes, (id) => byId.get(id)!, meter.beatTicks, barTicks, sigmaIn, warnings, released);
  const pickupTicks = Math.max(0, -res.notes[0].start);
  const maxEnd = res.notes.reduce((m, n) => Math.max(m, n.end), -Infinity);
  const measures = (pickupTicks > 0 ? 1 : 0) + Math.max(1, Math.ceil(maxEnd / barTicks - 1e-9));

  const tq = Float64Array.from(track.u, (u) => u / PU);
  const tempos = tempoMap({
    segments: track.segments,
    q: tq,
    t: events.map((e) => e.t),
    quarter: meter.quarter,
    pu: PU,
    origin: d0,
    beat: meter.g.beat,
    beatTicks: meter.beatTicks,
    barTicks,
    endTick: maxEnd,
    noisy: track.noisy,
    firstTick: pickupTicks ? -pickupTicks : 0,
  });
  if (track.regime === 'performance') warnings.push('timing looks like a human performance: check the beats and bar lines');
  if (last - first < 2 * barLen) warnings.push('short input: metre is uncertain');

  const beatTimes: number[] = [];
  for (let k = Math.floor(-pickupTicks / meter.beatTicks); k * meter.beatTicks <= maxEnd; k++) {
    beatTimes.push(timeAt(track.grid, (d0 + k * meter.g.beat) / PU));
  }
  return {
    regime: track.regime,
    beats: beatTimes,
    beatTicks: meter.beatTicks,
    timeSignature: meter.ts,
    pickupTicks,
    tempos,
    notes: res.notes,
    quantizeErrorMs: res.errorMs,
    measures,
    alternatives: alternatives(levels, autoQ),
    warnings,
  };
};

function emptyResult(opts: ScoreOptions, warnings: string[]): RhythmResult {
  const ts = opts.timeSignature ?? [4, 4];
  return {
    regime: 'quantised',
    beats: [],
    beatTicks: beatTicksOf(ts),
    timeSignature: ts,
    pickupTicks: 0,
    tempos: [{ tick: 0, bpm: 120 }],
    notes: [],
    quantizeErrorMs: 0,
    measures: 1,
    alternatives: [],
    warnings: [...warnings, 'no notes'],
  };
}

const isCompound = (ts: [number, number]): boolean => ts[1] === 8 && ts[0] % 3 === 0 && ts[0] > 3;

function beatTicksOf(ts: [number, number]): number {
  return isCompound(ts) ? 1.5 * TPQ : (4 / ts[1]) * TPQ;
}

function mergeByPosition(notes: RNote[], events: OnsetEvent[], u: Int32Array): OnsetEvent[] {
  const out: OnsetEvent[] = [];
  for (let i = 0; i < events.length; ) {
    let j = i + 1;
    while (j < events.length && u[j] === u[i]) j++;
    if (j === i + 1) {
      for (const k of events[i].notes) notes[k].ev = out.length;
      out.push(events[i]);
    } else {
      let sw = 0;
      let st = 0;
      let sal = 0;
      let low = Infinity;
      const idx: number[] = [];
      for (let k = i; k < j; k++) {
        const e = events[k];
        const w = 1 / (e.sigma * e.sigma);
        sw += w;
        st += w * e.t;
        sal = Math.max(sal, e.sal);
        low = Math.min(low, e.low);
        idx.push(...e.notes);
      }
      for (const k of idx) notes[k].ev = out.length;
      out.push({
        t: st / sw,
        sigma: Math.sqrt(1 / sw),
        notes: idx,
        sal,
        low,
        hasLower: events.slice(i, j).some((e) => e.hasLower),
        hasUpper: events.slice(i, j).some((e) => e.hasUpper),
      });
    }
    i = j;
  }
  return out;
}

const TRUSTED_CONF = 0.8;

function pulseNotes(notes: RNote[], track: Track, sigmaIn: number): NoteView {
  const start = notes.map((n) => track.u[n.ev]);
  const endPos = notes.map((n) => posAt(track.grid, n.off) * PU);
  const upper = notes.map((n) => n.upper);
  const snap = (pos: number) => {
    const a = Math.round(pos / 12) * 12;
    const b = Math.round(pos / 16) * 16;
    return Math.abs(a - pos) <= Math.abs(b - pos) ? a : b;
  };
  const d = snapDurations({ start, end: endPos, upper, pitch: notes.map((n) => n.pitch) }, PU, snap, () => PU / 8);
  const value = start.map((s, i) => {
    const ioi = d.next[i] - s;
    return Number.isFinite(ioi) && (endPos[i] - s >= 0.5 * ioi || ioi <= PU / 2) ? ioi : d.end[i] - s;
  });
  const trusted = notes.map((n) => n.conf >= TRUSTED_CONF && n.sigma <= 2 * sigmaIn);
  return { start, end: d.end, pitch: notes.map((n) => n.pitch), upper, value, trusted };
}

function chooseMeter(quarter: number, nv: NoteView, ev: OnsetView, ts: [number, number] | undefined, anchor?: number): Meter {
  let cands: Grouping[];
  let ms: number[];
  if (ts) {
    const compound = isCompound(ts);
    const beat = compound ? 1.5 * quarter : (4 / ts[1]) * quarter;
    const step = Math.max(1, Math.min(beat, quarter / 2));
    const base = latticeBase(ev.u, step);
    cands = [];
    for (let ph = base; ph < base + beat; ph += step) cands.push(groupScore(quarter, beat, ph, compound, nv, ev));
    cands.sort((a, b) => b.score - a.score);
    ms = [compound ? ts[0] / 3 : ts[0]];
  } else {
    cands = groupings(quarter, nv, ev);
    ms = [2, 3, 4];
  }
  const anchored = anchor === undefined ? [] : cands.filter((c) => mod(anchor - c.phase, c.beat) === 0);
  const g = anchored[0] ?? cands[0];
  let options = bars(g, beatFeatures(g.beat, g.phase, nv), ev, ms);
  if (anchor !== undefined) {
    const kept = options.filter((b) => mod(b.downbeat - anchor, b.beatsPerBar * g.beat) === 0);
    if (kept.length) options = kept;
  }
  return meterOf(quarter, g, options[0], ts);
}

function meterOf(quarter: number, g: Grouping, bar: Bar, ts?: [number, number]): Meter {
  const sig: [number, number] = ts ?? (g.compound ? [3 * bar.beatsPerBar, 8] : [bar.beatsPerBar, 4]);
  return { quarter, g, bar, ts: sig, beatTicks: beatTicksOf(sig) };
}

const mod = (a: number, m: number): number => ((a % m) + m) % m;

// both in seconds
interface Noise {
  sigma: number;
  beat: number;
}

function plainSubdivs(ts: [number, number], subdivs: number[]): number[] {
  const compound = isCompound(ts);
  const beatQ = compound ? 1.5 : 4 / ts[1];
  return subdivs.filter((s) => (compound ? s % 3 === 0 || s === 1 : s % 3 !== 0) && beatQ / s >= 0.25 - 1e-9);
}

function finalSpec(ts: [number, number], grid: number, triplets: 'auto' | 'on' | 'off', noise?: Noise, eligible?: boolean[]): QuantSpec {
  const compound = isCompound(ts);
  const beatQ = compound ? 1.5 : 4 / ts[1];
  const finest = 4 / grid;
  const subdivs = new Set<number>([1]);
  if (compound) {
    for (let s = 3; beatQ / s >= finest - 1e-9; s *= 2) subdivs.add(s);
    if (triplets !== 'off') for (let s = 2; beatQ / (1.5 * s) >= finest - 1e-9; s *= 2) subdivs.add(s);
  } else {
    for (let s = 2; beatQ / s >= finest - 1e-9; s *= 2) subdivs.add(s);
    if (triplets !== 'off') for (let s = 3; (1.5 * beatQ) / s >= finest - 1e-9; s *= 2) subdivs.add(s);
  }
  // One stray onset must not buy a tuplet
  const plain = plainSubdivs(ts, [...subdivs]);
  return {
    subdivs: [...subdivs].sort((a, b) => a - b),
    beatPrior: primePrior(triplets === 'on' ? 0.3 : 1.5, compound ? 3 : 2),
    depthWeight: 1,
    switchCost: 1,
    cap: noise ? mixtureCap(noise.sigma, noise.beat) : undefined,
    support: noise && triplets !== 'on' ? { base: plain, min: 2, eligible, lone: compound ? undefined : { from: 6, min: 3 } } : undefined,
  };
}

function supportEvents(events: OnsetEvent[], notes: RNote[], sigmaIn: number): boolean[] {
  return events.map((e) => e.notes.some((k) => notes[k].conf >= 0.6 && notes[k].sigma <= 2 * sigmaIn));
}

function finalQuantise(
  notes: RNote[],
  loose: RNote[],
  events: OnsetEvent[],
  track: Track,
  m: Meter,
  d0: number,
  opts: ScoreOptions,
  warnings: string[],
): { notes: TimedNote[]; errorMs: number } {
  const beat = m.g.beat;
  const bt = m.beatTicks;
  const toBeats = (t: number) => (posAt(track.grid, t) * PU - d0) / beat;
  const timeOfBeat = (b: number) => timeAt(track.grid, (d0 + b * beat) / PU);
  const x = events.map((e) => toBeats(e.t));
  const floor = track.noisy ? 0.01 : 0.002;
  const sigQ = Math.max(track.sigma, floor);
  const noise = track.noisy ? { sigma: sigQ, beat: (track.period * beat) / PU } : undefined;
  const eligible = noise ? supportEvents(events, notes, median(notes.map((n) => n.sigma))) : undefined;
  const spec = finalSpec(m.ts, opts.grid ?? (opts.tempoScale === 0.5 ? 32 : 16), opts.triplets ?? 'auto', noise, eligible);
  const sig = events.map((e) => Math.max(sigQ, e.sigma));
  const beatDur = (k: number) => timeOfBeat(k + 1) - timeOfBeat(k);
  const qr = quantize(x, sig, beatDur, spec, bt);
  const plain = plainSubdivs(m.ts, spec.subdivs);
  const grids = streamGrids(qr, x, sig, beatDur, events, notes, plain, bt, eligible);
  if (!m.g.compound && opts.grid === undefined && (opts.triplets ?? 'auto') === 'auto') separateRuns(qr, x, sig, beatDur, events, notes, bt, grids);
  const start = notes.map((n) => qr.u[n.ev]);
  const endTicks = notes.map((n) => toBeats(n.off) * bt);
  const defaultSub = isCompound(m.ts) ? 3 : 2;
  const stepAt = (pos: number, upper: boolean) => {
    const k = Math.floor(pos / bt);
    const s = grids.get(`${k}:${upper}`) ?? qr.sub.get(k) ?? defaultSub;
    return bt / (s === 1 ? defaultSub : s);
  };
  const snap = (pos: number, upper: boolean) => Math.round(pos / stepAt(pos, upper)) * stepAt(pos, upper);
  const d = snapDurations(
    { start, end: endTicks, upper: notes.map((n) => n.upper), pitch: notes.map((n) => n.pitch) },
    bt,
    (pos, i) => snap(pos, notes[i].upper),
    (pos, i) => stepAt(pos, notes[i].upper),
    track.noisy,
    { reach: isCompound(m.ts) ? bt : TPQ, step: TPQ / 4, onset: notes.map((n) => toBeats(n.on) * bt) },
  );
  const out: TimedNote[] = notes.map((n, i) => ({
    id: n.id,
    pitch: n.pitch,
    start: start[i],
    end: d.end[i],
    hand: n.hand,
    velocity: n.vel,
    srcOnset: n.on,
    srcOffset: n.off,
  }));
  placeLoose(loose, out, notes[0].on, (t) => toBeats(t) * bt, bt, snap, stepAt, warnings);
  out.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
  const err = notes.map((n, i) => Math.abs(timeOfBeat(start[i] / bt) - n.on) * 1000);
  const far = err.filter((e) => e > 4 * sigQ * 1000 + 20).length;
  if (far > notes.length * 0.05) warnings.push(`${far} notes are far from the rhythm grid`);
  return { notes: out, errorMs: Math.round(median(err) * 100) / 100 };
}

// A tuplet grid belongs to the hand that plays it
function streamGrids(
  qr: QuantResult,
  x: number[],
  sig: number[],
  beatDur: (k: number) => number,
  events: OnsetEvent[],
  notes: RNote[],
  plain: number[],
  bt: number,
  eligible?: boolean[],
): Map<string, number> {
  const out = new Map<string, number>();
  const finest = Math.max(...plain);
  const stream = events.map((e) => {
    const up = e.notes.filter((k) => notes[k].upper).length;
    return up === 0 ? 0 : up === e.notes.length ? 1 : 2;
  });
  const byBeat = new Map<number, number[]>();
  events.forEach((_, e) => {
    const k = Math.floor(qr.u[e] / bt);
    const l = byBeat.get(k);
    if (l) l.push(e);
    else byBeat.set(k, [e]);
  });
  for (const [k, s] of qr.sub) {
    if (plain.includes(s)) continue;
    const evs = byBeat.get(k) ?? [];
    for (const upper of [0, 1]) {
      const supported = evs.some((e) => {
        if ((stream[e] !== upper && stream[e] !== 2) || eligible?.[e] === false) return false;
        const slot = Math.round((qr.u[e] - k * bt) / (bt / s));
        if (plain.some((b) => (slot * b) % s === 0)) return false;
        const phase = x[e] - k;
        const r = Math.abs(slot / s - phase);
        const toPlain = Math.min(...plain.map((b) => Math.abs(phase - Math.round(phase * b) / b)));
        return r * beatDur(k) <= 2.5 * sig[e] || r < toPlain;
      });
      if (supported) continue;
      out.set(`${k}:${upper === 1}`, finest);
      for (const e of evs) {
        if (stream[e] !== upper) continue;
        const slot = Math.min(finest, Math.max(0, Math.round((x[e] - k) * finest)));
        qr.u[e] = k * bt + (slot * bt) / finest;
      }
    }
  }
  return out;
}

const RUN_HALVES = [2, 3, 4];
const RUN_NOTES = 4;

function longestRun(ids: number[], notes: RNote[], x: number[]): number[] {
  let best: number[] = [];
  for (const dir of [1, -1]) {
    const len = ids.map(() => 1);
    const prev = ids.map(() => -1);
    for (let i = 0; i < ids.length; i++) {
      const a = notes[ids[i]];
      for (let j = 0; j < i; j++) {
        const b = notes[ids[j]];
        const d = (a.pitch - b.pitch) * dir;
        if (x[b.ev] < x[a.ev] && (d === 1 || d === 2) && len[j] + 1 > len[i]) {
          len[i] = len[j] + 1;
          prev[i] = j;
        }
      }
    }
    const chain: number[] = [];
    for (let i = len.indexOf(Math.max(...len)); i >= 0; i = prev[i]) chain.unshift(ids[i]);
    if (chain.length > best.length) best = chain;
  }
  return best;
}

// Fast scale steps that share a slot are not a chord
function separateRuns(
  qr: QuantResult,
  x: number[],
  sig: number[],
  beatDur: (k: number) => number,
  events: OnsetEvent[],
  notes: RNote[],
  bt: number,
  grids: Map<string, number>,
): void {
  const byBeat = new Map<number, number[]>();
  notes.forEach((n, i) => {
    const k = Math.floor(qr.u[n.ev] / bt);
    const l = byBeat.get(k);
    if (l) l.push(i);
    else byBeat.set(k, [i]);
  });
  for (const [k, ids] of byBeat) {
    for (const upper of [false, true]) {
      const own = ids.filter((i) => notes[i].upper === upper).sort((a, b) => x[notes[a].ev] - x[notes[b].ev]);
      const run = longestRun(own, notes, x).map((i) => notes[i].ev);
      if (run.length < RUN_NOTES) continue;
      const apart = (a: number, b: number) => Math.abs(x[b] - x[a]) * beatDur(k) > 2.5 * Math.max(sig[a], sig[b]);
      const clashes = (at: (e: number) => number) => run.some((e, i) => i > 0 && at(e) === at(run[i - 1]) && apart(run[i - 1], e));
      if (!clashes((e) => qr.u[e])) continue;
      const movable = new Set(own.map((i) => notes[i].ev).filter((e) => events[e].notes.every((j) => notes[j].upper === upper)));
      let best: { at: (e: number) => number; err: number; fine: number; s: number } | null = null;
      for (const s1 of RUN_HALVES) {
        for (const s2 of RUN_HALVES) {
          const at = (e: number) => {
            if (!movable.has(e)) return qr.u[e];
            const ph = Math.min(1, Math.max(0, x[e] - k));
            const [half, s] = ph < 0.5 ? [0, s1] : [0.5, s2];
            return Math.round(k * bt + half * bt + (Math.round((ph - half) * 2 * s) * bt) / (2 * s));
          };
          if (clashes(at)) continue;
          let err = 0;
          for (const e of movable) err += (((at(e) / bt - x[e]) * beatDur(k)) / sig[e]) ** 2;
          if (!best || err < best.err - 1e-9 || (err <= best.err + 1e-9 && s1 + s2 < best.fine)) best = { at, err, fine: s1 + s2, s: (4 * s1 * s2) / gcd(2 * s1, 2 * s2) };
        }
      }
      if (!best) continue;
      for (const e of movable) qr.u[e] = best.at(e);
      grids.set(`${k}:${upper}`, best.s);
    }
  }
}

function placeLoose(
  loose: RNote[],
  out: TimedNote[],
  firstOn: number,
  tickOf: (t: number) => number,
  bt: number,
  snap: (pos: number, upper: boolean) => number,
  stepAt: (pos: number, upper: boolean) => number,
  warnings: string[],
): void {
  if (!loose.length) return;
  const firstStart = out.reduce((m, n) => Math.min(m, n.start), Infinity);
  const starts = new Map<number, number[]>();
  for (const n of out) {
    const l = starts.get(n.pitch) ?? [];
    l.push(n.start);
    starts.set(n.pitch, l);
  }
  let lost = 0;
  for (const n of loose) {
    const s = n.on <= firstOn ? firstStart : Math.max(firstStart, Math.round(tickOf(n.on) / bt) * bt);
    const same = starts.get(n.pitch) ?? [];
    if (n.off <= firstOn || same.includes(s)) {
      lost++;
      continue;
    }
    const cap = same.reduce((m, x) => (x > s && x < m ? x : m), Infinity);
    const end = Math.min(cap, Math.max(s + stepAt(s, n.upper), snap(tickOf(n.off), n.upper)));
    out.push({ id: n.id, pitch: n.pitch, start: s, end, hand: n.hand, velocity: n.vel, srcOnset: n.on, srcOffset: n.off });
  }
  if (lost) warnings.push(`${lost} notes with an unknown onset were left out`);
}

interface LevelHyp {
  q: number;
  level: number;
  bars: { g: Grouping; bar: Bar }[];
  score: number;
}

const W_BAR_EVIDENCE = 1;
const LEVEL_MARGIN = 4;
const W_BAR_PRIOR = 0.5;
const W_GROUP = 0.25;

function levelTable(nv: NoteView, ev: OnsetView, period: number): LevelHyp[] {
  const hyp = (q: number, level: number): LevelHyp => {
    const gs = groupings(q, nv, ev);
    const found: { g: Grouping; bar: Bar }[] = [];
    for (const g of gs.slice(0, 2)) {
      const seen = new Set<number>();
      for (const bar of bars(g, beatFeatures(g.beat, g.phase, nv), ev, [2, 3, 4])) {
        if (seen.has(bar.beatsPerBar)) continue;
        seen.add(bar.beatsPerBar);
        found.push({ g, bar });
      }
    }
    const best = found[0];
    return { q, level, bars: found, score: level + W_BAR_EVIDENCE * best.bar.evidence + W_BAR_PRIOR * best.bar.prior };
  };
  const bpmOf = (q: number) => 60 / ((q / PU) * period);
  const scored = LEVELS.map((q) => ({ q, level: bpmOf(q) >= 30 && bpmOf(q) <= 320 ? levelScore(q, bpmOf(q), nv, ev) : -Infinity }));
  const top = Math.max(...scored.map((l) => l.level));
  const out = Number.isFinite(top)
    ? scored.filter((l) => l.level >= top - LEVEL_MARGIN).map((l) => hyp(l.q, l.level))
    : [hyp(PU, levelScore(PU, bpmOf(PU), nv, ev))];
  out.sort((a, b) => b.score - a.score);
  for (const q of [out[0].q * 2, out[0].q / 2]) {
    if (out.some((l) => l.q === q) || bpmOf(q) < 20 || bpmOf(q) > 400) continue;
    out.push(hyp(q, levelScore(q, bpmOf(q), nv, ev)));
  }
  return out;
}

function alternatives(levels: LevelHyp[], autoQ: number): RhythmResult['alternatives'] {
  const found: { tempoScale: 0.5 | 1 | 2; timeSignature: [number, number]; score: number }[] = [];
  for (const scale of [1, 2, 0.5] as const) {
    const lv = levels.find((l) => l.q === autoQ / scale);
    if (!lv) continue;
    const g0 = lv.bars[0].g;
    lv.bars.forEach(({ g, bar }, i) => {
      const ts: [number, number] = g.compound ? [3 * bar.beatsPerBar, 8] : [bar.beatsPerBar, 4];
      const own = lv.level + W_GROUP * (g.score - g0.score) + W_BAR_EVIDENCE * bar.evidence + W_BAR_PRIOR * bar.prior;
      found.push({ tempoScale: scale, timeSignature: ts, score: i === 0 ? lv.score : Math.min(own, lv.score - 0.01) });
    });
  }
  if (!found.length) return [];
  const best = Math.max(...found.map((f) => f.score));
  const uniq = new Map<string, (typeof found)[number]>();
  for (const f of found.sort((a, b) => b.score - a.score)) {
    const key = `${f.tempoScale}:${f.timeSignature.join('/')}`;
    if (!uniq.has(key)) uniq.set(key, { ...f, score: Math.round(Math.exp(f.score - best) * 1000) / 1000 });
  }
  const all = [...uniq.values()];
  const picked = new Set([1, 2, 0.5].map((sc) => all.find((f) => f.tempoScale === sc)).filter((f) => f !== undefined));
  for (const f of all) if (picked.size < 7) picked.add(f);
  return all.filter((f) => picked.has(f));
}
