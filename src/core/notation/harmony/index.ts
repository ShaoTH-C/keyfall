import type { ArrangeContext, ArrangeNote, ChordKind, ChordSymbol, DetectChords } from '../../contracts.ts';
import { TPQ } from '../../contracts.ts';
import { barOf, estimateKeys, signaturesOf } from '../pitch/key.ts';
import type { BarGrid } from '../pitch/key.ts';
import { mod } from '../pitch/theory.ts';
import type { Mode } from '../pitch/theory.ts';
import { ChordScorer, DEFAULT_HARMONY_PARAMS, diatonicTriad } from './match.ts';
import type { HarmonyParams, KeyRef, Metric } from './match.ts';
import { spellChord } from './spell.ts';
import { CHORD_TONES } from './templates.ts';

export { ChordScorer, DEFAULT_HARMONY_PARAMS, diatonicTriad, rankChords } from './match.ts';
export type { ChordFit, HarmonyParams, KeyRef, Metric } from './match.ts';
export { spellChord } from './spell.ts';
export { CHORD_KINDS, CHORD_TONES, KIND_TEXT, chordName, chordPcs } from './templates.ts';
export type { Tone, ToneRole } from './templates.ts';

export interface HarmonySegment {
  start: number;
  end: number;
  root: number | null;
  kind: ChordKind | null;
  // pitch class of a slash bass, -1 = none
  bass: number;
  tick: number;
  weight: number;
  pcs: number;
  fit: number;
  polyphony: number;
  confidence: number;
  skipped?: 'silent' | 'one-pc' | 'short-dyad' | 'monophonic' | 'poor-fit' | 'repeat';
}

export interface HarmonyAnalysis {
  symbols: ChordSymbol[];
  segments: HarmonySegment[];
  keys: { tick: number; fifths: number; mode: Mode }[];
  polyphony: number;
  warnings: string[];
}

interface Note {
  pitch: number;
  start: number;
  end: number;
}

const NONE = 999;
const ALONE = 0;
const BASS = 1;
const TOP = 2;
const INNER = 3;

function texture(notes: Note[]): { start: number; end: number; pcs: number }[] {
  const ev: [number, number, number][] = [];
  for (const n of notes) ev.push([n.start, 1, n.pitch % 12], [n.end, -1, n.pitch % 12]);
  ev.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const count = new Int32Array(12);
  const out: { start: number; end: number; pcs: number }[] = [];
  let distinct = 0;
  let t0 = ev[0][0];
  for (const [t, d, pc] of ev) {
    if (t > t0) {
      if (distinct) out.push({ start: t0, end: t, pcs: distinct });
      t0 = t;
    }
    if (d > 0) {
      if (count[pc]++ === 0) distinct++;
    } else if (--count[pc] === 0) distinct--;
  }
  return out;
}

function roles(notes: Note[]): Uint8Array {
  const r = new Uint8Array(notes.length);
  let active: number[] = [];
  for (let i = 0; i < notes.length; ) {
    const t = notes[i].start;
    let j = i;
    while (j < notes.length && notes[j].start === t) j++;
    active = active.filter((k) => notes[k].end > t);
    for (let k = i; k < j; k++) active.push(k);
    const legato = (k: number) => {
      if (k >= i || notes[k].end - t > Math.min(TPQ / 4, (notes[k].end - notes[k].start) / 4)) return false;
      for (let m = i; m < j; m++) if (Math.abs(notes[m].pitch - notes[k].pitch) <= 4) return true;
      return false;
    };
    let lo = Infinity;
    let hi = -Infinity;
    for (const k of active) {
      if (legato(k)) continue;
      lo = Math.min(lo, notes[k].pitch);
      hi = Math.max(hi, notes[k].pitch);
    }
    for (let k = i; k < j; k++) r[k] = hi === lo ? ALONE : notes[k].pitch === lo ? BASS : notes[k].pitch === hi ? TOP : INNER;
    i = j;
  }
  return r;
}

// virtual pedal: a bass note sounds on to the next bass or bar line, else the pah reads as another chord
function pedal(notes: Note[], role: Uint8Array, bar: number, strong: (t: number) => boolean): Note[] {
  const len = notes.length;
  const head = new Int32Array(len);
  for (let i = 1; i < len; i++) head[i] = notes[i].start === notes[i - 1].start ? head[i - 1] : i;
  const after = new Int32Array(len).fill(len);
  for (let i = len - 2; i >= 0; i--) after[i] = notes[i + 1].start === notes[i].start ? after[i + 1] : i + 1;
  const prev = (g: number) => (head[g] > 0 ? head[head[g] - 1] : -1);
  const stepIn = (g: number, from: number): number => {
    for (let k = g; k < after[g]; k++) {
      const d = Math.abs(notes[k].pitch - from);
      if (d === 1 || d === 2) return notes[k].pitch;
    }
    return -1;
  };
  const line = (i: number): boolean => {
    let run = 1;
    for (let g = after[i], p = notes[i].pitch; run < 4 && g < len && (p = stepIn(g, p)) >= 0; g = after[g]) run++;
    for (let g = prev(i), p = notes[i].pitch; run < 4 && g >= 0 && (p = stepIn(g, p)) >= 0; g = prev(g)) run++;
    return run >= 4;
  };
  return notes.map((n, i) => {
    if (!(role[i] === BASS || (role[i] === ALONE && n.pitch < 60))) return n;
    const cap = (Math.floor(n.start / bar) + 1) * bar;
    if (n.end >= cap || line(i)) return n;
    let end = cap;
    const struck = new Set<number>();
    for (let j = after[i]; j < notes.length && notes[j].start < cap; j++) {
      const q = notes[j];
      if (q.pitch <= n.pitch || (q.pitch < n.pitch + 7 && strong(q.start) && !struck.has(q.pitch))) {
        end = q.start;
        break;
      }
      struck.add(q.pitch);
    }
    return end > n.end ? { ...n, end } : n;
  });
}

function upperBound(xs: number[], v: number): number {
  let lo = 0;
  let hi = xs.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (xs[m] <= v) lo = m + 1;
    else hi = m;
  }
  return lo;
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[s.length >> 1] : 0;
}

function localKeys(notes: Note[], grid: BarGrid, key: KeyRef | undefined): { startBar: number; key: KeyRef }[] {
  const est = estimateKeys(notes, grid, TPQ);
  const own = (s: (typeof est)[number]): KeyRef => ({ fifths: signaturesOf(s.coll, s.mode)[0], mode: s.mode });
  if (!key) return est.length ? est.map((s) => ({ startBar: s.startBar, key: own(s) })) : [{ startBar: 0, key: { fifths: 0, mode: 'major' } }];
  const coll = mod(key.fifths * 7, 12);
  if (!est.some((s) => s.coll === coll)) return [{ startBar: 0, key }];
  return est.map((s) => ({ startBar: s.startBar, key: s.coll === coll ? key : own(s) }));
}

const empty = (polyphony: number, warnings: string[]): HarmonyAnalysis => ({ symbols: [], segments: [], keys: [], polyphony, warnings });

export function analyzeHarmony(input: ArrangeNote[], ctx: ArrangeContext, given?: KeyRef, params: HarmonyParams = DEFAULT_HARMONY_PARAMS): HarmonyAnalysis {
  const notes: Note[] = input
    .filter((n) => Number.isInteger(n.pitch) && n.pitch >= 0 && n.pitch <= 127 && Number.isFinite(n.start) && Number.isFinite(n.end))
    .map((n) => ({ pitch: n.pitch, start: Math.round(n.start), end: Math.round(n.end) }))
    .filter((n) => n.end > n.start)
    .sort((a, b) => a.start - b.start || a.pitch - b.pitch);
  if (!notes.length) return empty(0, []);
  const key: KeyRef | undefined =
    given && Number.isFinite(given.fifths) ? { fifths: Math.max(-7, Math.min(7, Math.round(given.fifths))), mode: given.mode === 'minor' ? 'minor' : 'major' } : undefined;

  const [num, den] = ctx.timeSignature;
  const fromTs = Math.round((num * 4 * TPQ) / den);
  const bar = ctx.barTicks > 0 && Number.isFinite(ctx.barTicks) ? ctx.barTicks : fromTs > 0 && Number.isFinite(fromTs) ? fromTs : 4 * TPQ;
  const beat = ctx.beatTicks > 0 && ctx.beatTicks <= bar ? ctx.beatTicks : Math.min(TPQ, bar);
  const beatsPerBar = Math.round(bar / beat);
  const half = beatsPerBar >= 2 && beatsPerBar % 2 === 0 ? bar / 2 : 0;
  const compound = ((beat * 4) / TPQ) % 3 === 0;
  const sub = compound ? beat / 3 : beat / 2;
  const metric = (m: Metric, t: number) => {
    const pos = mod(t, bar);
    if (pos === 0) return m.bar;
    if (half && pos === half) return m.half;
    if (pos % beat === 0) return m.beat;
    return pos % sub === 0 ? m.sub : m.off;
  };
  const strong = (t: number) => mod(t, bar) === 0 || (half >= 2 * beat && mod(t, bar) === half);

  const role = roles(notes);
  const first = notes[0].start;
  const last = notes.reduce((x, n) => Math.max(x, n.end), first + 1);
  const sounding = pedal(notes, role, bar, strong).map((n) => ({ ...n, end: Math.min(n.end, last) }));
  const spans = texture(sounding);
  const soundTime = spans.reduce((s, x) => s + x.end - x.start, 0);
  const polyphony = soundTime > 0 ? spans.reduce((s, x) => s + (x.pcs >= 2 ? x.end - x.start : 0), 0) / soundTime : 0;
  if (polyphony < params.minPolyphony) {
    return empty(polyphony, [`monophonic (${Math.round(polyphony * 100)}% of the time with two pitch classes): no chord symbols`]);
  }
  const factor = notes.map((n, i) => {
    const r = role[i];
    const w = r === BASS ? params.bassWeight * metric(params.accompanimentMetric, n.start) : r === INNER ? metric(params.accompanimentMetric, n.start) : (r === TOP ? params.melodyWeight : 1) * metric(params.metric, n.start);
    return w / TPQ;
  });

  const b0 = Math.floor(first / beat) * beat;
  const nb = Math.max(1, Math.ceil((last - b0) / beat));
  const beatLow = new Array<number>(nb).fill(NONE);
  const beatMass = new Float64Array(nb);
  sounding.forEach((n, i) => {
    for (let b = Math.floor((n.start - b0) / beat); b < nb && b0 + b * beat < n.end; b++) {
      const s = b0 + b * beat;
      beatLow[b] = Math.min(beatLow[b], n.pitch);
      beatMass[b] += (Math.min(n.end, s + beat) - Math.max(n.start, s)) * factor[i];
    }
  });

  const cand = new Set<number>([first, last]);
  for (let t = Math.floor(first / bar) * bar; t < last; t += bar) {
    for (const x of half ? [t, t + half] : [t]) if (x > first && x < last) cand.add(x);
  }
  // Pop charts print one symbol per bar, two if the half bar moves
  for (let b = 1; params.beatChanges && b < nb; b++) {
    const t = b0 + b * beat;
    if (t <= first || t >= last || cand.has(t)) continue;
    const x = beatLow[b - 1];
    const y = beatLow[b];
    if ((x === NONE) !== (y === NONE) || (x !== NONE && x % 12 !== y % 12)) cand.add(t);
  }
  const bounds = [...cand].sort((a, b) => a - b);
  const K = bounds.length - 1;

  const unitW = new Float64Array(K * 12);
  const unitLow = new Array<number>(K).fill(NONE);
  const soundAtStart = new Uint8Array(K);
  const firstOnset = new Array<number>(K).fill(Infinity);
  sounding.forEach((n, i) => {
    const pc = n.pitch % 12;
    for (let u = Math.max(0, upperBound(bounds, n.start) - 1); u < K && bounds[u] < n.end; u++) {
      const ov = Math.min(n.end, bounds[u + 1]) - Math.max(n.start, bounds[u]);
      if (ov <= 0) continue;
      unitW[u * 12 + pc] += ov * factor[i];
      unitLow[u] = Math.min(unitLow[u], n.pitch);
      if (n.start <= bounds[u]) soundAtStart[u] = 1;
      else firstOnset[u] = Math.min(firstOnset[u], n.start);
    }
  });
  const prefix = new Float64Array((K + 1) * 12);
  for (let u = 0; u < K; u++) for (let pc = 0; pc < 12; pc++) prefix[(u + 1) * 12 + pc] = prefix[u * 12 + pc] + unitW[u * 12 + pc];
  const unitSound = new Float64Array(K);
  const unitPoly = new Float64Array(K);
  for (const x of spans) {
    for (let u = Math.max(0, upperBound(bounds, x.start) - 1); u < K && bounds[u] < x.end; u++) {
      const ov = Math.min(x.end, bounds[u + 1]) - Math.max(x.start, bounds[u]);
      if (ov <= 0) continue;
      unitSound[u] += ov;
      if (x.pcs >= 2) unitPoly[u] += ov;
    }
  }

  const grid: BarGrid = { starts: [] };
  for (let t = Math.floor(first / bar) * bar; ; t += bar) {
    grid.starts.push(t);
    if (t >= last && grid.starts.length >= 2) break;
  }
  const keySegs = localKeys(notes, grid, key);
  const keyAt = (tick: number): KeyRef => {
    const b = barOf(grid, tick);
    let k = keySegs[0].key;
    for (const s of keySegs) if (s.startBar <= b) k = s.key;
    return k;
  };

  const scorer = new ChordScorer(params);
  const w = new Float64Array(12);
  const load = (i: number, j: number): number => {
    let mass = 0;
    for (let pc = 0; pc < 12; pc++) {
      w[pc] = Math.max(0, prefix[j * 12 + pc] - prefix[i * 12 + pc]);
      mass += w[pc];
    }
    return mass;
  };
  const spanLow = (u: number, j: number): number => {
    let low = unitLow[u];
    for (let v = u + 1; v < j && !strong(bounds[v]); v++) low = Math.min(low, unitLow[v]);
    return low;
  };
  const bassOf = (i: number, j: number): number => {
    for (let u = i; u < j; u++) {
      const low = spanLow(u, j);
      if (low !== NONE) return low % 12;
    }
    return -1;
  };
  const segScore = (i: number, j: number): number => {
    const mass = load(i, j);
    if (mass <= 1e-9) return 0;
    return scorer.best(w, mass, bassOf(i, j), scorer.keyTable(keyAt(bounds[i]))).score;
  };

  const med = median([...beatMass].filter((x) => x > 0));
  const cost = bounds.map((t, u) => {
    if (u === 0) return 0;
    const b = params.boundary;
    const pos = mod(t, bar);
    return med * (pos === 0 ? b.bar : half && pos === half ? b.half : b.beat);
  });
  const maxLen = params.maxSegmentBars * bar;
  const best = new Float64Array(K + 1).fill(-Infinity);
  const from = new Int32Array(K + 1);
  best[0] = 0;
  for (let j = 1; j <= K; j++) {
    for (let i = j - 1; i >= 0; i--) {
      if (i < j - 1 && bounds[j] - bounds[i] > maxLen) break;
      const s = best[i] + segScore(i, j) - cost[i];
      if (s > best[j]) {
        best[j] = s;
        from[j] = i;
      }
    }
  }
  const cuts: number[] = [K];
  while (cuts[0] > 0) cuts.unshift(from[cuts[0]]);

  // Inside a bar, a bass jumping up more than a fifth is the pah of an oom-pah
  const power = scorer.kinds.findIndex((k) => k.kind === 'power');
  const pieces: { i: number; j: number; third: boolean }[] = [];
  for (let c = 0; c + 1 < cuts.length; c++) {
    const p0 = pieces.length;
    let halfSplit = false;
    let s = cuts[c];
    let ref = NONE;
    for (let u = cuts[c]; u < cuts[c + 1]; u++) {
      if (ref !== NONE && !strong(bounds[u])) continue;
      const low = spanLow(u, cuts[c + 1]);
      if (low === NONE) continue;
      if (ref === NONE) {
        ref = low;
        continue;
      }
      const iv = mod(low - ref, 12);
      const atBar = mod(bounds[u], bar) === 0;
      if (iv !== 0 && (atBar || (low <= ref + 7 && iv !== 5 && iv !== 7))) {
        pieces.push({ i: s, j: u, third: false });
        halfSplit ||= !atBar;
        s = u;
        ref = low;
      }
    }
    pieces.push({ i: s, j: cuts[c + 1], third: false });
    if (halfSplit) {
      const whole = scorer.best(w, load(cuts[c], cuts[c + 1]), bassOf(cuts[c], cuts[c + 1]), scorer.keyTable(keyAt(bounds[cuts[c]])));
      if (!scorer.kinds[whole.ki].thirdless) for (let p = p0; p < pieces.length; p++) pieces[p].third = true;
    }
  }

  const segments: HarmonySegment[] = [];
  for (const { i, j, third } of pieces) {
    let tick = bounds[i];
    if (!soundAtStart[i]) {
      for (let u = i; u < j; u++) {
        if (soundAtStart[u] && u > i) {
          tick = bounds[u];
          break;
        }
        if (firstOnset[u] < Infinity) {
          tick = firstOnset[u];
          break;
        }
      }
    }
    let snd = 0;
    let poly = 0;
    for (let u = i; u < j; u++) {
      snd += unitSound[u];
      poly += unitPoly[u];
    }
    const mass = load(i, j);
    const seg: HarmonySegment = { start: bounds[i], end: bounds[j], root: null, kind: null, bass: -1, tick, weight: mass, pcs: 0, fit: 0, polyphony: snd > 0 ? poly / snd : 0, confidence: 0 };
    segments.push(seg);
    if (mass <= 1e-9) continue;
    const bass = bassOf(i, j);
    const table = scorer.keyTable(keyAt(bounds[i]));
    let top = { root: 0, ki: 0, score: -Infinity };
    let second = -Infinity;
    for (let root = 0; root < 12; root++) {
      for (let ki = 0; ki < scorer.kinds.length; ki++) {
        if (third && ki === power) continue;
        const s = scorer.score(w, mass, bass, table, root, ki);
        if (s > top.score) {
          second = top.score;
          top = { root, ki, score: s };
        } else if (s > second) second = s;
      }
    }
    let k = scorer.kinds[top.ki];
    if (k.thirdless) {
      const tri = diatonicTriad(top.root, keyAt(bounds[i]));
      const inSeg = notes.filter((n) => n.start < bounds[j] && n.end > bounds[i]);
      const sounding = (ns: Note[]) => ns.reduce((s, n) => s + Math.min(n.end, bounds[j]) - Math.max(n.start, bounds[i]), 0);
      let thin: boolean;
      if (k.kind === 'power') thin = params.powerTriad && inSeg.some((n) => n.pitch % 12 !== top.root && n.pitch % 12 !== (top.root + 7) % 12);
      else {
        const sus = inSeg.filter((n) => n.pitch % 12 === (top.root + (k.kind === 'suspended-second' ? 2 : 5)) % 12);
        thin = sus.length <= params.susPassing && 2 * sounding(sus) < bounds[j] - bounds[i];
      }
      if (tri && thin) k = scorer.kinds.find((x) => x.kind === tri)!;
    }
    let inside = 0;
    let complete = 0;
    k.iv.forEach((iv, t) => {
      const x = w[(top.root + iv) % 12];
      inside += x;
      if (x > params.minPcShare * mass) complete += k.share[t];
    });
    seg.root = top.root;
    seg.kind = k.kind;
    seg.bass = bass >= 0 && bass !== top.root && k.mask & (1 << mod(bass - top.root, 12)) ? bass : -1;
    seg.pcs = w.filter((x) => x > params.minPcShare * mass).length;
    seg.fit = inside / mass;
    seg.confidence = seg.fit * complete * (1 - Math.exp(-(top.score - second) / (mass * params.confidenceScale)));
  }

  const merged: HarmonySegment[] = [];
  for (const s of segments) {
    const prev = merged[merged.length - 1];
    if (prev && prev.root !== null && s.root === prev.root && s.kind === prev.kind && s.bass === prev.bass) {
      const total = prev.weight + s.weight;
      prev.fit = (prev.fit * prev.weight + s.fit * s.weight) / total;
      prev.confidence = (prev.confidence * prev.weight + s.confidence * s.weight) / total;
      prev.polyphony = (prev.polyphony * (prev.end - prev.start) + s.polyphony * (s.end - s.start)) / (s.end - prev.start);
      prev.pcs = Math.max(prev.pcs, s.pcs);
      prev.weight = total;
      prev.end = s.end;
    } else merged.push({ ...s });
  }

  const spanStarts = spans.map((x) => x.start);
  const sounds = (t: number) => {
    const k = upperBound(spanStarts, t) - 1;
    return k >= 0 && spans[k].end > t;
  };
  const outside = (start: number, end: number, root: number, kind: ChordKind): number => {
    const mass = load(upperBound(bounds, start) - 1, upperBound(bounds, end) - 1);
    if (mass <= 1e-9) return 0;
    let inChord = 0;
    for (const t of CHORD_TONES[kind]) inChord += w[(root + t.iv) % 12];
    return 1 - inChord / mass;
  };
  const symbols: ChordSymbol[] = [];
  let lastLabel = '';
  let lastBar = -Infinity;
  let inForce: HarmonySegment | null = null;
  let gapStart = NaN;
  let gapEnd = NaN;
  const write = (s: HarmonySegment, tick: number) => {
    const spelled = spellChord(s.root!, s.kind!, s.bass >= 0 ? s.bass : null, keyAt(tick));
    const sym: ChordSymbol = { tick, root: spelled.root, kind: s.kind!, confidence: Math.round(s.confidence * 1000) / 1000 };
    if (spelled.bass) sym.bass = spelled.bass;
    symbols.push(sym);
    lastBar = Math.floor(tick / bar);
  };
  for (const s of merged) {
    if (s.root === null) s.skipped = 'silent';
    else if (s.pcs < 2) s.skipped = 'one-pc';
    else if (s.pcs < params.minShortPcs && s.end - s.start < 2 * beat) s.skipped = 'short-dyad';
    else if (s.polyphony < params.minSegmentPolyphony) s.skipped = 'monophonic';
    else if (s.fit < params.minFit) s.skipped = 'poor-fit';
    if (s.skipped) {
      if (Number.isNaN(gapStart)) gapStart = s.start;
      gapEnd = s.end;
      continue;
    }
    if (inForce && gapEnd - gapStart >= bar && outside(gapStart, gapEnd, inForce.root!, inForce.kind!) >= 0.5) lastLabel = '';
    gapStart = NaN;
    inForce = s;
    const label = `${s.root}:${s.kind}:${s.bass}`;
    const due = (t: number) => params.restateBars > 0 && mod(t, bar) === 0 && Math.floor(t / bar) - lastBar >= params.restateBars;
    if (label !== lastLabel || due(s.tick)) write(s, s.tick);
    else s.skipped = 'repeat';
    lastLabel = label;
    for (let t = (Math.floor(s.tick / bar) + 1) * bar; t < s.end; t += bar) if (due(t) && sounds(t)) write(s, t);
  }

  const keys: HarmonyAnalysis['keys'] = [];
  for (const k of keySegs) {
    const tick = Math.max(first, grid.starts[k.startBar]);
    const prev = keys[keys.length - 1];
    if (!prev || prev.fifths !== k.key.fifths || prev.mode !== k.key.mode) keys.push({ tick, fifths: k.key.fifths, mode: k.key.mode });
  }
  return { symbols, segments: merged, keys, polyphony, warnings: [] };
}

export const detectChords: DetectChords = (notes, ctx, key) => analyzeHarmony(notes, ctx, key).symbols;

const STEP_PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 } as const;

export function symbolPcs(s: Pick<ChordSymbol, 'root' | 'kind'>): number[] {
  const root = mod(STEP_PC[s.root.step] + s.root.alter, 12);
  return CHORD_TONES[s.kind].map((t) => mod(root + t.iv, 12));
}
