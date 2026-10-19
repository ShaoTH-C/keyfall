import type { NoteFlag } from '../../contracts.ts';
import { chroma, hueDeg } from '../../color.ts';
import type { Calibration } from '../keyboard.ts';
import type { BarRun, KeySeries, RollSummary } from '../types.ts';
import { analyzeKeyLight, litColour, okAt, strengthIn, type KeyLight, type KeySegment } from './keylight.ts';
import { hueDist, lowerBound, median, quantileSorted } from './stats.ts';

export interface Candidate {
  key: number;
  onset: number;
  offset: number;
  onsetSigma: number;
  offsetSigma: number;
  bar: BarRun | null;
  keys: boolean;
  flags: NoteFlag[];
  confidence: number;
  keyColour: [number, number, number] | null;
  colourSplit: boolean;
  colourSpan: [number, number] | null;
}

export interface FuseInfo {
  hasLight: boolean;
  confirmRate: number;
  eligibleBars: number;
  rejectedBars: number;
  fragments: number;
  bridged: number;
  rescued: number;
  shortClamp: number;
}

export const FUSE = {
  strongCoverage: 0.7,
  strongObservations: 6,
  minCoverage: 0.35,
  minObservations: 3,
  lowCoverage: 0.6,
  fragmentFrames: 1.25,
  fragmentSeconds: 0.04,
  overlapShare: 0.5,
  // seconds, 99 % of the holes at real onsets are shorter
  bridgeSeconds: 0.067,
  rescueFrames: 3,
  rescueAround: 2,
  rescueKeys: 12,
  weakLevel: 0.5,
  litQuantile: 0.95,
  bleedRatio: 2,
  bleedOverlap: 0.7,
  coLitSeconds: 0.04,
  coLitHue: 35,
  coLitChroma: 0.02,
  // chord notes two keys apart sit near 1.4, glow near 2
  coLitRatio: 1.5,
  holeDim: 0.75,
  glowCoverage: 0.1,
  lightConfirmRate: 0.2,
  lightConfirmMin: 3,
  unlitShare: 0.15,
  reliableRate: 0.5,
  idleDeviation: 0.04,
  lagPairs: 8,
  lagWindow: 0.25,
  clampSeconds: 0.1,
  clampTolerance: 0.012,
  minCutSeconds: 0.04,
  extendDipDepth: 0.92,
  playedShare: 0.5,
  lateLevel: 0.75,
  // under 45 fps a dip this deep is a re-strike, at 60 a particle, 0 = off
  splitDipDepth: 0.8,
};

interface Evidence {
  over: number[];
  expected: number;
  lit: number;
  confirmed: boolean;
}

const NO_EVIDENCE: Evidence = { over: [], expected: 0, lit: 0, confirmed: false };

interface Ctx {
  ks: KeySeries;
  kl: KeyLight;
  roll: RollSummary;
  dt: number;
  tStart: number;
  tEnd: number;
  lastEvent: number;
  rollBlind: number;
  hasLight: boolean;
  keepUnlit: boolean;
  noBars: boolean;
  keyReliable: Uint8Array;
  lagOn: number;
  lagOff: number;
  black: Uint8Array;
  litLevel: [number, number]; // white, black
  bars: BarRun[][];
  evidence: Evidence[][];
  keyPlayed: Uint8Array;
  holes: number[][];
}

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);

function frameSpan(ks: KeySeries, t0: number, t1: number): [number, number] {
  return [lowerBound(ks.times, ks.n, t0), lowerBound(ks.times, ks.n, t1) - 1];
}

function usableIn(ctx: Ctx, k: number, ia: number, ib: number): number {
  let c = 0;
  for (let i = Math.max(0, ia); i <= ib; i++) if (okAt(ctx.ks, ctx.kl, i, k)) c++;
  return c;
}

function firstAfter(segs: KeySegment[], t: number): number {
  let lo = 0;
  let hi = segs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (segs[mid].off <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function firstBarAfter(bars: BarRun[], t: number): number {
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].offset <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function barQuality(b: BarRun): number {
  return clamp01(b.coverage / 0.8) * clamp01(b.observations / 8);
}

function strongBar(b: BarRun): boolean {
  return b.coverage >= FUSE.strongCoverage && b.observations >= FUSE.strongObservations;
}

function eligible(b: BarRun, ctx: Ctx): boolean {
  return strongBar(b) && !b.clippedStart && !b.clippedEnd && b.offset - b.onset >= 2 * ctx.dt && b.onset >= ctx.tStart + ctx.rollBlind && b.offset <= ctx.tEnd;
}

function isFragment(b: BarRun, dt: number): boolean {
  return b.offset - b.onset < Math.max(FUSE.fragmentFrames * dt, FUSE.fragmentSeconds) && !strongBar(b);
}

// a new array, the live path shares the originals
function mergedDips(a: BarRun, b: BarRun): { dips?: BarRun['dips'] } {
  const all = [...(a.dips ?? []), ...(b.dips ?? [])];
  return all.length ? { dips: all } : {};
}

function dipNear(b: BarRun, t: number, dt: number): boolean {
  return (b.dips ?? []).some((x) => x.depth <= FUSE.extendDipDepth && Math.abs(x.t - t) <= 2 * dt);
}

function mergeFragments(bars: BarRun[], dt: number, info: FuseInfo): BarRun[] {
  const out: BarRun[] = [];
  const frag: boolean[] = [];
  const gapMax = Math.max(dt, FUSE.fragmentSeconds);
  for (const b of bars) {
    const a = out[out.length - 1];
    const fb = isFragment(b, dt);
    if (a && !b.junctionBefore && b.onset - a.offset <= gapMax && (fb || frag[frag.length - 1])) {
      const main = a.offset - a.onset >= b.offset - b.onset ? a : b;
      const end = b.offset >= a.offset ? b : a;
      out[out.length - 1] = { ...main, onset: a.onset, onsetSigma: a.onsetSigma, junctionBefore: a.junctionBefore, clippedStart: a.clippedStart, offset: end.offset, offsetSigma: end.offsetSigma, clippedEnd: end.clippedEnd, ...mergedDips(a, b) };
      frag[frag.length - 1] = frag[frag.length - 1] && fb;
      info.fragments++;
    } else {
      out.push(b);
      frag.push(fb);
    }
  }
  return out;
}

function disjointBars(bars: BarRun[], dt: number): BarRun[] {
  const out: BarRun[] = [];
  for (const b of bars) {
    const a = out[out.length - 1];
    if (!a || b.onset >= a.offset) out.push(b);
    else if (Math.abs(b.onset - a.onset) <= Math.max(2 * dt, 0.05)) {
      const best = barQuality(b) > barQuality(a) ? b : a;
      out[out.length - 1] = { ...best, onset: Math.min(a.onset, b.onset), offset: Math.max(a.offset, b.offset), ...mergedDips(a, b) };
    } else {
      out[out.length - 1] = { ...a, offset: b.onset, clippedEnd: false };
      out.push({ ...b, junctionBefore: true });
    }
  }
  return out;
}

function litAcross(k: number, t0: number, t1: number, ctx: Ctx): boolean {
  const segs = ctx.kl.segments[k];
  const j = firstAfter(segs, t0);
  if (j >= segs.length) return false;
  const s = segs[j];
  if (s.on > t0 || s.off < t1) return false;
  if (t1 - t0 < ctx.dt) return true;
  const [ia, ib] = frameSpan(ctx.ks, t0, t1);
  return usableIn(ctx, k, Math.max(ia, s.i0), Math.min(ib, s.i1)) > 0;
}

function dimsBetween(k: number, a: BarRun, b: BarRun, ctx: Ctx): boolean {
  const [ha, hb] = frameSpan(ctx.ks, a.offset - ctx.lagOff, b.onset - ctx.lagOn);
  if (hb < ha) return false;
  const [pa, pb] = frameSpan(ctx.ks, a.onset - ctx.lagOn, a.offset - ctx.lagOff);
  const [qa, qb] = frameSpan(ctx.ks, b.onset - ctx.lagOn, b.offset - ctx.lagOff);
  const hole = strengthIn(ctx.ks, ctx.kl, k, ha, hb);
  const lit = Math.min(strengthIn(ctx.ks, ctx.kl, k, pa, pb), strengthIn(ctx.ks, ctx.kl, k, qa, qb));
  return hole < FUSE.holeDim * lit;
}

function bridgeHoles(k: number, ctx: Ctx): number {
  const gapMin = Math.max(2 * ctx.dt, FUSE.bridgeSeconds);
  const bars = ctx.bars[k];
  const ok = ctx.evidence[k].map((e) => e.confirmed);
  const out: BarRun[] = [];
  const outOk: boolean[] = [];
  let n = 0;
  bars.forEach((b, i) => {
    const a = out[out.length - 1];
    const join = a && outOk[outOk.length - 1] && ok[i] && !b.junctionBefore && (b.onset - a.offset >= gapMin || (!strongBar(a) && !strongBar(b)));
    if (join && litAcross(k, a.offset - ctx.lagOff, b.onset - ctx.lagOn, ctx) && !dimsBetween(k, a, b, ctx)) {
      ctx.holes[k].push((a.offset + b.onset) / 2);
      const main = a.offset - a.onset >= b.offset - b.onset ? a : b;
      out[out.length - 1] = { ...main, onset: a.onset, onsetSigma: a.onsetSigma, junctionBefore: a.junctionBefore, clippedStart: a.clippedStart, offset: b.offset, offsetSigma: b.offsetSigma, clippedEnd: b.clippedEnd, ...mergedDips(a, b) };
      n++;
    } else {
      out.push(b);
      outOk.push(ok[i]);
    }
  });
  if (n) {
    ctx.bars[k] = out;
    ctx.evidence[k] = out.map((b) => evidenceFor(k, b, ctx));
  }
  return n;
}

function calibrateLag(ctx: Ctx): void {
  const window = Math.max(3 * ctx.dt, FUSE.lagWindow);
  const dOn: number[] = [];
  const dOff: number[] = [];
  ctx.bars.forEach((bars, k) => {
    const segs = ctx.kl.segments[k];
    for (const b of bars) {
      if (isFragment(b, ctx.dt)) continue;
      let on = Infinity;
      let off = Infinity;
      for (let j = firstAfter(segs, b.onset - window); j < segs.length; j++) {
        const s = segs[j];
        if (s.on > b.offset + window) break;
        if (s.onKind === 'rise' && Math.abs(b.onset - s.on) < Math.abs(on)) on = b.onset - s.on;
        if (s.offKind === 'fall' && Math.abs(b.offset - s.off) < Math.abs(off)) off = b.offset - s.off;
      }
      if (!b.clippedStart && !b.junctionBefore && Math.abs(on) <= window) dOn.push(on);
      if (!b.clippedEnd && Math.abs(off) <= window) dOff.push(off);
    }
  });
  if (dOn.length >= FUSE.lagPairs) ctx.lagOn = median(dOn);
  if (dOff.length >= FUSE.lagPairs) ctx.lagOff = median(dOff);
}

function evidenceFor(k: number, b: BarRun, ctx: Ctx): Evidence {
  if (isFragment(b, ctx.dt)) return NO_EVIDENCE;
  const segs = ctx.kl.segments[k];
  const t0 = b.onset - ctx.lagOn;
  const t1 = Math.max(t0 + 1e-3, b.offset - ctx.lagOff);
  const [ia, ib] = frameSpan(ctx.ks, t0, t1);
  const expected = usableIn(ctx, k, ia, ib);
  const over: number[] = [];
  let lit = 0;
  for (let j = firstAfter(segs, t0); j < segs.length; j++) {
    const s = segs[j];
    if (s.on >= t1) break;
    const ov = Math.min(s.off, t1) - Math.max(s.on, t0);
    if (ov <= 0 || ov < FUSE.overlapShare * Math.min(t1 - t0, s.off - s.on)) continue;
    over.push(j);
    lit += usableIn(ctx, k, Math.max(ia, s.i0), Math.min(ib, s.i1));
  }
  return { over, expected, lit, confirmed: over.length > 0 && (lit > 0 || expected === 0) };
}

function styleStats(ctx: Ctx, info: FuseInfo): void {
  const nKeys = ctx.bars.length;
  const elig = new Int32Array(nKeys);
  const conf = new Int32Array(nKeys);
  ctx.bars.forEach((bars, k) =>
    bars.forEach((b, i) => {
      const e = ctx.evidence[k][i];
      if (!eligible(b, ctx) || e.expected < 2) return;
      if (!e.confirmed && (shadowsLitNeighbour(k, b, ctx) || abutsOwnLight(ctx.kl.segments[k], b, ctx))) return;
      elig[k]++;
      if (e.confirmed) conf[k]++;
    }),
  );
  // false bars on an unplayed key would make it look unlit
  const typeE = [0, 0];
  const typeC = [0, 0];
  let e = 0;
  let c = 0;
  for (let k = 0; k < nKeys; k++) {
    e += elig[k];
    c += conf[k];
    if (ctx.kl.deviation[k] <= FUSE.idleDeviation) {
      typeE[ctx.black[k]] += elig[k];
      typeC[ctx.black[k]] += conf[k];
    }
  }
  info.eligibleBars = e;
  info.confirmRate = e ? c / e : 0;
  let segCount = 0;
  for (const s of ctx.kl.segments) segCount += s.length;
  const lights = (cn: number, en: number, fallback: boolean) => (en >= 5 ? cn >= FUSE.lightConfirmMin && cn >= FUSE.lightConfirmRate * en : fallback);
  ctx.hasLight = lights(c, e, segCount > 0);
  const typeLights = [lights(typeC[0], typeE[0], ctx.hasLight), ctx.hasLight];
  // the top of the distribution is real notes, bleed is always weaker
  const st: number[][] = [[], []];
  ctx.kl.segments.forEach((segs, k) => {
    for (const s of segs) if (s.frames >= 2) st[ctx.black[k]].push(s.strength);
  });
  for (const type of [0, 1]) {
    const s = Float64Array.from(st[type]).sort();
    ctx.litLevel[type] = s.length ? quantileSorted(s, FUSE.litQuantile) : Infinity;
  }
  let unlit = 0;
  let lit = 0;
  for (let k = 0; k < nKeys; k++) {
    const own = elig[k] >= 3 && conf[k] >= FUSE.reliableRate * elig[k];
    const normal = ctx.kl.deviation[k] <= FUSE.idleDeviation && typeLights[ctx.black[k]];
    ctx.keyReliable[k] = ctx.hasLight && (own || normal) ? 1 : 0;
    if (ctx.keyReliable[k]) {
      unlit += elig[k] - conf[k];
      lit += conf[k];
    }
  }
  ctx.keepUnlit = unlit >= 5 && unlit >= FUSE.unlitShare * (unlit + lit);
  info.hasLight = ctx.hasLight;
}

function level(k: number, s: KeySegment, ctx: Ctx): number {
  return s.strength / ctx.litLevel[ctx.black[k]];
}

function weak(k: number, s: KeySegment, ctx: Ctx): boolean {
  return level(k, s, ctx) < FUSE.weakLevel;
}

function isBleed(k: number, s: KeySegment, ctx: Ctx): boolean {
  if (!weak(k, s, ctx)) return false;
  const len = Math.max(ctx.dt, s.off - s.on);
  const own = level(k, s, ctx);
  for (let nb = k - 2; nb <= k + 2; nb++) {
    if (nb === k || nb < 0 || nb >= ctx.kl.segments.length) continue;
    const os = ctx.kl.segments[nb];
    for (let j = firstAfter(os, s.on); j < os.length; j++) {
      const o = os[j];
      if (o.on >= s.off) break;
      const ov = Math.min(o.off, s.off) - Math.max(o.on, s.on);
      if (ov >= FUSE.bleedOverlap * len && level(nb, o, ctx) >= FUSE.bleedRatio * own) return true;
    }
  }
  return false;
}

const hueCache = new WeakMap<KeySegment, number>();
const segBarsCache = new WeakMap<Evidence[], Map<number, number[]>>();

function segHue(k: number, s: KeySegment, ctx: Ctx): number {
  let h = hueCache.get(s);
  if (h === undefined) {
    const c = litColour(ctx.ks, ctx.kl, k, s.i0, s.i1);
    h = c && chroma(c[1], c[2]) >= FUSE.coLitChroma ? hueDeg(c[1], c[2]) : NaN;
    hueCache.set(s, h);
  }
  return h;
}

function confirmedBarsOf(k: number, j: number, ctx: Ctx): number[] {
  const ev = ctx.evidence[k];
  let m = segBarsCache.get(ev);
  if (!m) {
    const map = new Map<number, number[]>();
    ev.forEach((e, i) => {
      if (!e.confirmed) return;
      for (const s of e.over) {
        const a = map.get(s);
        if (a) a.push(i);
        else map.set(s, [i]);
      }
    });
    segBarsCache.set(ev, map);
    m = map;
  }
  return m.get(j) ?? [];
}

function coLit(k: number, s: KeySegment, ctx: Ctx): boolean {
  return coLitSpan(k, s.on, s.off, segHue(k, s, ctx), ctx);
}

function coLitBright(k: number, s: KeySegment, ctx: Ctx): boolean {
  return coLitSpan(k, s.on, s.off, segHue(k, s, ctx), ctx, level(k, s, ctx), FUSE.coLitRatio);
}

function coLitSpan(k: number, on: number, off: number, hue: number, ctx: Ctx, ownLevel = 0, minRatio = 0): boolean {
  const tol = Math.max(1.5 * ctx.dt, FUSE.coLitSeconds);
  const cand: KeySegment[] = [];
  let start = false;
  for (let nb = k - 2; nb <= k + 2; nb++) {
    if (nb === k || nb < 0 || nb >= ctx.kl.segments.length) continue;
    const os = ctx.kl.segments[nb];
    for (let j = firstAfter(os, on - tol); j < os.length && os[j].on < off; j++) {
      const bars = confirmedBarsOf(nb, j, ctx);
      if (!bars.length) continue;
      const h = segHue(nb, os[j], ctx);
      if (hue === hue && h === h && hueDist(hue, h) > FUSE.coLitHue) continue;
      if (minRatio > 0 && level(nb, os[j], ctx) < minRatio * ownLevel) continue;
      cand.push(os[j]);
      if (Math.abs(os[j].on - on) <= tol) start = true;
      for (const i of bars) if (Math.abs(ctx.bars[nb][i].onset - ctx.lagOn - on) <= tol) start = true;
    }
  }
  if (!start) return false;
  cand.sort((a, b) => a.on - b.on);
  let reach = on;
  for (const o of cand) {
    if (o.on > reach + tol) break;
    if (o.off > reach) reach = o.off;
  }
  return reach >= off - tol;
}

function unconfirmGlowBars(ctx: Ctx): void {
  const drop: [number, number][] = [];
  ctx.bars.forEach((bars, k) =>
    bars.forEach((b, i) => {
      const e = ctx.evidence[k][i];
      if (!e.confirmed || b.lab[0] === b.lab[0] || !insideStrongerNeighbour(k, b, ctx)) return;
      if (e.over.every((j) => coLit(k, ctx.kl.segments[k][j], ctx))) drop.push([k, i]);
    }),
  );
  for (const [k, i] of drop) ctx.evidence[k] = ctx.evidence[k].map((e, q) => (q === i ? { ...e, confirmed: false } : e));
}

function barsAround(k: number, on: number, off: number, ctx: Ctx): boolean {
  const lo = on + ctx.lagOn - FUSE.rescueAround;
  const hi = off + ctx.lagOff + FUSE.rescueAround;
  for (let q = Math.max(0, k - FUSE.rescueKeys); q <= Math.min(ctx.bars.length - 1, k + FUSE.rescueKeys); q++) {
    const bars = ctx.bars[q];
    const j = firstBarAfter(bars, lo);
    if (j < bars.length && bars[j].onset < hi) return true;
  }
  return false;
}

function startsWithNeighbour(k: number, t: number, ctx: Ctx): boolean {
  const tol = Math.max(1.5 * ctx.dt, FUSE.coLitSeconds);
  for (let nb = Math.max(0, k - 2); nb <= Math.min(ctx.bars.length - 1, k + 2); nb++) {
    if (nb === k) continue;
    const bars = ctx.bars[nb];
    for (let j = firstBarAfter(bars, t - tol); j < bars.length && bars[j].onset <= t + tol; j++) {
      if (ctx.evidence[nb][j].confirmed && Math.abs(bars[j].onset - t) <= tol) return true;
    }
  }
  return false;
}

function insideStrongerNeighbour(k: number, b: BarRun, ctx: Ctx): boolean {
  const len = b.offset - b.onset;
  for (let nb = Math.max(0, k - 2); nb <= Math.min(ctx.bars.length - 1, k + 2); nb++) {
    if (nb === k) continue;
    const bars = ctx.bars[nb];
    for (let j = firstBarAfter(bars, b.onset); j < bars.length && bars[j].onset < b.offset; j++) {
      const o = bars[j];
      if (!ctx.evidence[nb][j].confirmed || Math.min(o.offset, b.offset) - Math.max(o.onset, b.onset) < 0.5 * len) continue;
      if (o.lab[0] === o.lab[0] || o.coverage > b.coverage + FUSE.glowCoverage) return true;
    }
  }
  return false;
}

function shadowsLitNeighbour(k: number, b: BarRun, ctx: Ctx): boolean {
  const len = b.offset - b.onset;
  for (let nb = Math.max(0, k - 2); nb <= Math.min(ctx.bars.length - 1, k + 2); nb++) {
    if (nb === k) continue;
    const bars = ctx.bars[nb];
    for (let j = firstBarAfter(bars, b.onset); j < bars.length && bars[j].onset < b.offset; j++) {
      const o = bars[j];
      if (ctx.evidence[nb][j].confirmed && Math.min(o.offset, b.offset) - Math.max(o.onset, b.onset) >= 0.5 * len) return true;
    }
  }
  return false;
}

function abutsOwnLight(segs: KeySegment[], b: BarRun, ctx: Ctx): boolean {
  const tol = 2 * ctx.dt;
  for (let j = firstAfter(segs, b.onset - ctx.lagOff - tol); j < segs.length; j++) {
    const s = segs[j];
    if (s.on + ctx.lagOn > b.offset + tol) break;
    if (Math.abs(s.off + ctx.lagOff - b.onset) <= tol || Math.abs(s.on + ctx.lagOn - b.offset) <= tol) return true;
  }
  return false;
}

function keyOnly(k: number, s: KeySegment, ctx: Ctx, confidence: number): Candidate {
  const flags: NoteFlag[] = ['onset-from-keys', 'offset-from-keys'];
  if (s.onKind === 'clip') flags.push('clipped-start');
  if (s.offKind === 'clip') flags.push('clipped-end');
  if (s.onKind === 'colour') flags.push('restrike');
  const onset = s.onKind === 'clip' ? s.on : s.on + ctx.lagOn;
  const offset = s.offKind === 'clip' ? s.off : s.off + ctx.lagOff;
  return {
    key: k,
    onset,
    offset: Math.max(offset, onset + 0.5 * ctx.dt),
    onsetSigma: s.onSigma,
    offsetSigma: s.offSigma,
    bar: null,
    keys: true,
    flags,
    confidence,
    keyColour: null,
    colourSplit: false,
    colourSpan: null,
  };
}

function fuseKey(k: number, ctx: Ctx, info: FuseInfo): Candidate[] {
  const out: Candidate[] = [];
  const bars = ctx.bars[k];
  const segs = ctx.hasLight ? ctx.kl.segments[k] : [];
  const keysPrimary = ctx.noBars || ctx.roll.laneOccluded[k] === 1;
  const used = new Uint8Array(segs.length);
  const margin = Math.max(1.5 * ctx.dt, 0.03);
  const fix = 2 * ctx.dt;
  const minLen = Math.max(FUSE.rescueFrames * ctx.dt, 0.1);
  for (let bi = 0; bi < bars.length; bi++) {
    const b = bars[bi];
    if (isFragment(b, ctx.dt)) {
      info.rejectedBars++;
      continue;
    }
    const ev = ctx.hasLight ? ctx.evidence[k][bi] : NO_EVIDENCE;
    const q = barQuality(b);
    if (!ev.confirmed) {
      const keysExpected = ctx.hasLight && ctx.keyReliable[k] === 1 && ev.expected >= 1;
      let confidence: number;
      if (keysExpected) {
        if (!ctx.keepUnlit || !strongBar(b) || shadowsLitNeighbour(k, b, ctx) || abutsOwnLight(segs, b, ctx)) {
          info.rejectedBars++;
          continue;
        }
        confidence = 0.45;
      } else {
        const unplayed = ctx.ks.n > 0 && b.onset >= ctx.tEnd;
        const inFade = unplayed && ctx.hasLight && b.onset - ctx.lagOn <= ctx.lastEvent + ctx.dt;
        if (b.coverage < FUSE.minCoverage || b.observations < FUSE.minObservations || (unplayed && !strongBar(b)) || inFade) {
          info.rejectedBars++;
          continue;
        }
        confidence = 0.55 + 0.35 * q;
      }
      const own: NoteFlag[] = [];
      if (b.clippedStart) own.push('clipped-start');
      if (b.junctionBefore) own.push('restrike');
      if (b.clippedEnd) own.push('clipped-end');
      out.push(barNote(k, b, b.onset, b.onsetSigma, b.offset, b.offsetSigma, own, false, confidence));
      continue;
    }
    const over = ev.over;
    for (const j of over) used[j] = 1;
    const first = segs[over[0]];
    const last = segs[over[over.length - 1]];
    const partial = !strongBar(b);
    const prevEnd = bi > 0 ? bars[bi - 1].offset : -Infinity;
    const nextStart = bi + 1 < bars.length ? bars[bi + 1].onset : Infinity;
    const keyOn = first.on + ctx.lagOn;
    const keyOff = last.off + ctx.lagOff;
    let onset = b.onset;
    let onsetSigma = b.onsetSigma;
    const startFlags: NoteFlag[] = [];
    const keyStart = first.onKind === 'rise' || (first.onKind === 'clip' && b.clippedStart);
    // at 60 fps the roll starts a bar late while the key lit on time
    const lateMin = Math.max(2 * ctx.dt, 0.04);
    const litBefore = () => {
      const [ea, eb] = frameSpan(ctx.ks, first.on, b.onset - ctx.lagOn);
      const [da, db] = frameSpan(ctx.ks, b.onset - ctx.lagOn, b.offset - ctx.lagOff);
      return strengthIn(ctx.ks, ctx.kl, k, ea, eb) >= FUSE.lateLevel * strengthIn(ctx.ks, ctx.kl, k, da, db);
    };
    const lateStart = (first.onKind === 'rise' || first.onKind === 'colour') && keyOn < b.onset - lateMin && keyOn >= prevEnd && !coLitBright(k, first, ctx) && litBefore();
    const glowStart = (first.onKind === 'rise' || first.onKind === 'colour') && keyOn > b.onset + minLen && keyOn < b.offset && startsWithNeighbour(k, b.onset, ctx);
    if ((keyStart && (b.clippedStart || (keysPrimary && Math.abs(keyOn - b.onset) > fix))) || lateStart || glowStart) {
      onset = first.onKind === 'clip' ? first.on : keyOn;
      onsetSigma = first.onSigma;
      startFlags.push('onset-from-keys');
      if (first.onKind === 'clip') startFlags.push('clipped-start');
      if (first.onKind === 'colour') startFlags.push('restrike');
    } else if (b.clippedStart) startFlags.push('clipped-start');
    if (b.junctionBefore) startFlags.push('restrike');
    let endOffset = b.offset;
    let endSigma = b.offsetSigma;
    const endFlags: NoteFlag[] = [];
    const earlyEnd = partial && (last.offKind === 'fall' || last.offKind === 'colour') && keyOff > b.offset + minLen && keyOff <= nextStart;
    if ((last.offKind === 'fall' && (b.clippedEnd || (keysPrimary && Math.abs(keyOff - b.offset) > fix))) || earlyEnd) {
      endOffset = keyOff;
      endSigma = last.offSigma;
      endFlags.push('offset-from-keys');
    } else if (b.clippedEnd) endFlags.push('clipped-end');
    const raw: { off: number; offSigma: number; on: number; onSigma: number; colour: boolean; keys: boolean }[] = [];
    for (let j = 0; j + 1 < over.length; j++) {
      const s1 = segs[over[j]];
      const s2 = segs[over[j + 1]];
      if ((s1.offKind !== 'fall' && s1.offKind !== 'colour') || (s2.onKind !== 'rise' && s2.onKind !== 'colour')) continue;
      const off = s1.off + ctx.lagOff;
      const on = Math.max(off, s2.on + ctx.lagOn);
      if (off <= onset + margin || on >= endOffset - margin) continue;
      raw.push({ off, offSigma: s1.offSigma, on, onSigma: s2.onSigma, colour: s2.onKind === 'colour', keys: true });
    }
    for (const j of over) {
      for (const d of segs[j].dims) {
        const off = d.on + ctx.lagOff;
        const on = Math.max(off, d.off + ctx.lagOn);
        if (off <= onset + margin || on >= endOffset - margin) continue;
        raw.push({ off, offSigma: 0.5 * ctx.dt, on, onSigma: 0.5 * ctx.dt, colour: false, keys: true });
      }
    }
    if (FUSE.splitDipDepth > 0 && ctx.dt >= 1 / 45) {
      for (const d of b.dips ?? []) {
        if (d.depth > FUSE.splitDipDepth || d.t <= onset + margin || d.t >= endOffset - margin) continue;
        raw.push({ off: d.t, offSigma: 0.5 * ctx.dt, on: d.t, onSigma: 0.5 * ctx.dt, colour: false, keys: false });
      }
    }
    raw.sort((p, q) => p.off - q.off);
    const minCut = Math.max(2 * ctx.dt, FUSE.minCutSeconds);
    const cuts: typeof raw = [];
    let colourCut = false;
    let prevBoundary = onset;
    for (let i = 0; i < raw.length; i++) {
      const nextOff = i + 1 < raw.length ? raw[i + 1].off : endOffset;
      if (raw[i].off - prevBoundary < minCut || nextOff - raw[i].on < minCut) continue;
      cuts.push(raw[i]);
      prevBoundary = raw[i].on;
      if (raw[i].colour) colourCut = true;
    }
    const base = 0.8 + 0.18 * q;
    let flags = startFlags;
    for (let c = 0; c <= cuts.length; c++) {
      const end = c === cuts.length;
      const offset = end ? endOffset : cuts[c].off;
      const offsetSigma = end ? endSigma : cuts[c].offSigma;
      const f = end ? [...flags, ...endFlags] : cuts[c].keys ? [...flags, 'offset-from-keys' as NoteFlag] : [...flags];
      const note = barNote(k, b, onset, onsetSigma, offset, offsetSigma, f, true, c === 0 ? base : 0.8);
      note.colourSplit = colourCut;
      if (!colourCut && cuts.length) note.colourSpan = [b.onset, b.offset];
      out.push(note);
      if (!end) {
        onset = cuts[c].on;
        onsetSigma = cuts[c].onSigma;
        flags = cuts[c].keys ? ['restrike', 'onset-from-keys'] : ['restrike'];
      }
    }
  }
  if (!keysPrimary && ctx.keyReliable[k]) out.push(...uncovered(k, segs, used, out, ctx, info));
  for (let j = 0; j < segs.length; j++) {
    const s = segs[j];
    if (used[j] || isBleed(k, s, ctx)) continue;
    if (keysPrimary) out.push(keyOnly(k, s, ctx, 0.55 + 0.25 * clamp01(level(k, s, ctx))));
    else if (s.onKind === 'clip' || s.on < ctx.tStart + ctx.rollBlind) out.push(keyOnly(k, s, ctx, 0.6));
    else if (s.frames >= FUSE.rescueFrames && !weak(k, s, ctx) && barsAround(k, s.on, s.off, ctx) && (!coLit(k, s, ctx) || (ctx.keyPlayed[k] === 1 && !coLitBright(k, s, ctx)))) {
      out.push(keyOnly(k, s, ctx, 0.4));
      info.rescued++;
    }
  }
  out.sort((a, b) => a.onset - b.onset);
  for (let i = 1; i < out.length; i++) {
    const a = out[i - 1];
    const b = out[i];
    if (b.flags.includes('restrike') || b.onset - a.offset > 1.5 * ctx.dt) continue;
    const j = firstAfter(segs, b.onset + ctx.dt);
    if (j < segs.length && segs[j].on < a.offset - ctx.dt) b.flags.push('restrike');
  }
  for (const c of out) {
    if (c.bar && c.bar.coverage < FUSE.lowCoverage) c.flags.push('low-coverage');
    if (c.flags.includes('clipped-start') || c.flags.includes('clipped-end')) c.confidence *= 0.85;
  }
  const notes = oneAtATime(out, ctx.dt);
  const last = notes[notes.length - 1];
  const prev = notes[notes.length - 2];
  if (
    last &&
    prev &&
    last.bar &&
    !Number.isFinite(last.bar.lab[0]) &&
    last.offset - last.onset < Math.max(2 * ctx.dt, 0.04) &&
    last.offset >= ctx.tEnd - 1 &&
    prev.offset - prev.onset >= 1 &&
    last.onset - prev.offset <= Math.max(4 * ctx.dt, 0.08)
  ) {
    notes.pop();
  }
  return notes;
}

function oneAtATime(notes: Candidate[], dt: number): Candidate[] {
  const out: Candidate[] = [];
  for (const c of notes) {
    const a = out[out.length - 1];
    if (a && c.onset - a.onset < dt) {
      if (c.confidence > a.confidence) out[out.length - 1] = { ...c, offset: Math.max(a.offset, c.offset) };
      else a.offset = Math.max(a.offset, c.offset);
      continue;
    }
    if (a && a.offset > c.onset) a.offset = c.onset;
    out.push(c);
  }
  return out;
}

function uncovered(k: number, segs: KeySegment[], used: Uint8Array, notes: Candidate[], ctx: Ctx, info: FuseInfo): Candidate[] {
  const out: Candidate[] = [];
  const minLen = Math.max(FUSE.rescueFrames * ctx.dt, 0.1);
  const byOnset = [...notes].sort((a, b) => a.onset - b.onset);
  const times = ctx.ks.times;
  const strong = FUSE.weakLevel * ctx.litLevel[ctx.black[k]];
  for (let j = 0; j < segs.length; j++) {
    const s = segs[j];
    if (!used[j] || weak(k, s, ctx)) continue;
    const a = s.onKind === 'rise' || s.onKind === 'colour' ? s.on + ctx.lagOn : times[s.i0];
    const z = s.offKind === 'fall' || s.offKind === 'colour' ? s.off + ctx.lagOff : times[s.i1];
    let cursor = a;
    let atStart = true;
    let before: BarRun | null = null;
    let beforeCand: Candidate | null = null;
    const addFlag = (c: Candidate, f: NoteFlag) => {
      if (!c.flags.includes(f)) c.flags.push(f);
    };
    const piece = (t0: number, t1: number, fromSegStart: boolean, toSegEnd: boolean, afterCand: Candidate | null): Candidate | null => {
      const after = afterCand ? afterCand.bar : null;
      if ((fromSegStart && s.onKind === 'gap') || (toSegEnd && s.offKind === 'gap')) return null;
      if ((before && !strongBar(before)) || (after && !strongBar(after))) return null;
      const [ia, ib] = frameSpan(ctx.ks, t0 - ctx.lagOn, t1 - ctx.lagOff);
      const str = strengthIn(ctx.ks, ctx.kl, k, ia, ib);
      if (!(str >= strong)) return null;
      if (before) {
        const [pa, pb] = frameSpan(ctx.ks, before.onset - ctx.lagOn, before.offset - ctx.lagOff);
        if (str < FUSE.holeDim * strengthIn(ctx.ks, ctx.kl, k, pa, pb)) return null;
      }
      if (coLitSpan(k, t0 - ctx.lagOn, t1 - ctx.lagOff, segHue(k, s, ctx), ctx)) return null;
      // from 45 fps on a repeat would show as a blink
      const blinksVisible = ctx.dt < 1 / 45;
      const joinBefore = blinksVisible && !!before && !!beforeCand && !dipNear(before, beforeCand.offset, ctx.dt);
      const joinAfter = blinksVisible && !!after && !!afterCand && !after.junctionBefore && !dipNear(after, afterCand.onset, ctx.dt);
      if (joinBefore && beforeCand) {
        if (joinAfter && afterCand) {
          beforeCand.offset = afterCand.offset;
          beforeCand.offsetSigma = afterCand.offsetSigma;
          for (const f of afterCand.flags) if (f === 'offset-from-keys' || f === 'clipped-end') addFlag(beforeCand, f);
          const idx = notes.indexOf(afterCand);
          if (idx >= 0) notes.splice(idx, 1);
        } else {
          beforeCand.offset = t1;
          beforeCand.offsetSigma = toSegEnd ? s.offSigma : 0.5 * ctx.dt;
          addFlag(beforeCand, 'offset-from-keys');
          if (toSegEnd && s.offKind === 'clip') addFlag(beforeCand, 'clipped-end');
        }
        return beforeCand;
      }
      if (joinAfter && afterCand) {
        afterCand.onset = t0;
        afterCand.onsetSigma = fromSegStart ? s.onSigma : 0.5 * ctx.dt;
        addFlag(afterCand, 'onset-from-keys');
        if (fromSegStart && s.onKind === 'clip') addFlag(afterCand, 'clipped-start');
        return afterCand;
      }
      const flags: NoteFlag[] = ['onset-from-keys', 'offset-from-keys'];
      if (!fromSegStart) flags.push('restrike');
      if (fromSegStart && s.onKind === 'clip') flags.push('clipped-start');
      if (toSegEnd && s.offKind === 'clip') flags.push('clipped-end');
      out.push({
        key: k,
        onset: t0,
        offset: t1,
        onsetSigma: fromSegStart ? s.onSigma : 0.5 * ctx.dt,
        offsetSigma: toSegEnd ? s.offSigma : 0.5 * ctx.dt,
        bar: null,
        keys: true,
        flags,
        confidence: 0.4,
        keyColour: null,
        colourSplit: false,
        colourSpan: null,
      });
      info.rescued++;
      return null;
    };
    for (const c of byOnset) {
      if (c.offset <= a || c.onset >= z) continue;
      const ext = c.onset - cursor >= minLen ? piece(cursor, c.onset, atStart, false, c) : null;
      const cover = ext ?? c;
      if (cover.offset > cursor) {
        cursor = cover.offset;
        before = cover.bar;
        beforeCand = cover;
      }
      atStart = false;
    }
    if (!atStart && z - cursor >= minLen) piece(cursor, z, false, true, null);
  }
  return out;
}

function barNote(k: number, b: BarRun, onset: number, onsetSigma: number, offset: number, offsetSigma: number, flags: NoteFlag[], keys: boolean, confidence: number): Candidate {
  return { key: k, onset, offset: Math.max(offset, onset + 1e-3), onsetSigma, offsetSigma, bar: b, keys, flags: [...flags], confidence, keyColour: null, colourSplit: false, colourSpan: null };
}

// Neothesia draws every short note 0.1 s long
function markShortClamp(cands: Candidate[], ctx: Ctx): number {
  const full = cands.filter((c) => c.bar && !c.flags.includes('onset-from-keys') && !c.flags.includes('offset-from-keys') && !c.flags.includes('clipped-start') && !c.flags.includes('clipped-end'));
  if (full.length < 20) return 0;
  const durs = full.map((c) => c.offset - c.onset).sort((a, b) => a - b);
  const floor = durs[Math.floor(0.02 * durs.length)];
  const tol = FUSE.clampTolerance;
  if (Math.abs(floor - FUSE.clampSeconds) > tol) return 0;
  const atFloor = full.filter((c) => Math.abs(c.offset - c.onset - floor) <= tol);
  const shorter = durs.filter((d) => d < floor - tol).length;
  if (atFloor.length < Math.max(4, 0.05 * full.length) || shorter > 0.005 * full.length) return 0;
  if (ctx.hasLight) {
    const diffs: number[] = [];
    for (const c of atFloor) {
      const s = ctx.kl.segments[c.key].find((x) => x.on < c.offset && x.off > c.onset && x.onKind === 'rise' && x.offKind === 'fall');
      if (s) diffs.push(s.off - s.on - (c.offset - c.onset));
    }
    if (diffs.length >= 4 && median(diffs) > -ctx.dt) return 0;
  }
  for (const c of atFloor) c.flags.push('short-clamp');
  return atFloor.length;
}

export type Corroboration = Map<number, number[]>;

const corroborationCache = new WeakMap<RollSummary, Corroboration>();

export function corroboration(cal: Calibration, ks: KeySeries, roll: RollSummary, kl?: KeyLight): Corroboration {
  const hit = corroborationCache.get(roll);
  if (hit) return hit;
  return fuse(cal, ks, kl ?? analyzeKeyLight(cal, ks), roll).corroboration;
}

function collectCorroboration(cal: Calibration, ctx: Ctx): Corroboration {
  const out: Corroboration = new Map();
  const shortGap = 3 * ctx.dt;
  for (let k = 0; k < ctx.bars.length; k++) {
    const t: number[] = [];
    for (const b of ctx.bars[k]) {
      if (!isFragment(b, ctx.dt)) t.push(b.onset);
      for (const d of b.dips ?? []) t.push(d.t);
    }
    t.push(...ctx.holes[k]);
    const segs = ctx.kl.segments[k];
    for (let j = 1; j < segs.length; j++) {
      const s1 = segs[j - 1];
      const s2 = segs[j];
      if (s2.onKind === 'colour') t.push(s2.on + ctx.lagOn);
      else if (s1.offKind === 'fall' && s2.onKind === 'rise' && s2.on - s1.off <= shortGap) t.push((s1.off + s2.on) / 2 + ctx.lagOn);
    }
    for (const s of segs) for (const d of s.dims) t.push((d.on + d.off) / 2 + ctx.lagOn);
    for (const d of ctx.kl.dims[k] ?? []) t.push(d + ctx.lagOn);
    if (t.length) out.set(cal.keys[k].midi, t.sort((a, b) => a - b));
  }
  return out;
}

export function fuse(cal: Calibration, ks: KeySeries, kl: KeyLight, roll: RollSummary): { candidates: Candidate[]; info: FuseInfo; corroboration: Corroboration } {
  const nKeys = cal.keys.length;
  let tStart = Infinity;
  let tEnd = -Infinity;
  let lastEvent = -Infinity;
  for (let i = 0; i < ks.n; i++) {
    if (!kl.usable[i]) {
      if (!ks.invalid[i]) lastEvent = ks.times[i];
      continue;
    }
    tStart = Math.min(tStart, ks.times[i]);
    tEnd = Math.max(tEnd, ks.times[i]);
  }
  if (!Number.isFinite(tStart)) {
    tStart = 0;
    tEnd = 0;
  }
  const info: FuseInfo = { hasLight: false, confirmRate: 0, eligibleBars: 0, rejectedBars: 0, fragments: 0, bridged: 0, rescued: 0, shortClamp: 0 };
  const byKey: BarRun[][] = Array.from({ length: nKeys }, () => []);
  for (const b of roll.bars) if (b.key >= 0 && b.key < nKeys && b.offset > b.onset) byKey[b.key].push(b);
  const ctx: Ctx = {
    ks,
    kl,
    roll,
    dt: kl.dt,
    tStart,
    tEnd,
    lastEvent,
    rollBlind: roll.speed > 0 ? roll.guardBand / roll.speed + 2 * kl.dt : 0.5,
    hasLight: false,
    keepUnlit: false,
    noBars: roll.bars.length === 0,
    keyReliable: new Uint8Array(nKeys),
    lagOn: 0,
    lagOff: 0,
    black: Uint8Array.from(cal.keys, (k) => (k.black ? 1 : 0)),
    litLevel: [Infinity, Infinity],
    bars: byKey.map((bars) => disjointBars(mergeFragments(bars.sort((a, b) => a.onset - b.onset), kl.dt, info), kl.dt)),
    evidence: [],
    keyPlayed: new Uint8Array(nKeys),
    holes: Array.from({ length: nKeys }, () => []),
  };
  calibrateLag(ctx);
  ctx.evidence = ctx.bars.map((bars, k) => bars.map((b) => evidenceFor(k, b, ctx)));
  unconfirmGlowBars(ctx);
  styleStats(ctx, info);
  for (let k = 0; k < nKeys; k++) if (ctx.keyReliable[k]) info.bridged += bridgeHoles(k, ctx);
  for (let k = 0; k < nKeys; k++) {
    const conf = ctx.evidence[k].filter((e) => e.confirmed).length;
    const lit = kl.segments[k].filter((s) => s.frames >= 2).length;
    ctx.keyPlayed[k] = conf >= 1 && conf >= FUSE.playedShare * lit ? 1 : 0;
  }
  const candidates: Candidate[] = [];
  for (let k = 0; k < nKeys; k++) {
    for (const c of fuseKey(k, ctx, info)) {
      if (c.keys) {
        const [c0, c1] = c.colourSpan ?? [c.onset, c.offset];
        const [ia, ib] = frameSpan(ks, c0 - ctx.lagOn, c1 - ctx.lagOff);
        c.keyColour = litColour(ks, kl, k, ia, ib);
      }
      candidates.push(c);
    }
  }
  info.shortClamp = markShortClamp(candidates, ctx);
  const corr = collectCorroboration(cal, ctx);
  corroborationCache.set(roll, corr);
  return { candidates, info, corroboration: corr };
}
