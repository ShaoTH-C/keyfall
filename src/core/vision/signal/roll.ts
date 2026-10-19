// Time-delay integration: a cell counts at the time its content reaches the hit line, tau = t + dir * dist / v

import type { BarRun } from '../types.ts';
import type { RollBinSink } from './image.ts';
import type { LaneFrame } from './sampler.ts';
import { yccToOklab, type Matrix } from './ycc.ts';

export interface RollConfig {
  nKeys: number;
  nBins: number;
  hb: number;
  binSec: number;
  dir: 1 | -1;
  r0: number;
  r1: number;
  off: number;
  matrix: Matrix;
  t: number;
  w: number;
}

// a translucent bar over bright artwork flickers per cell, its mean is steady
const MEAN_RAMP = 0.6;
const NEIGHBOURS = 2;
const NEIGHBOUR_SHARE = 0.8;
const MEAN_OBS = 0.8;

const MIN_OBS = 1.5;
const MIN_BAR_SEC = 0.02;
const NREF_DECAY = 0.99999;
const CORE = 0.9;
const CTX = 8;

interface Run {
  start: number;
  onsetX: number;
  onsetSlope: number;
  onsetGap: boolean;
  clippedStart: boolean;
  // absolute bin = start - pre.length + i
  pre: number[];
  o: number[];
  d: number[];
  n: number[];
  cy: number[];
  cu: number[];
  cv: number[];
  cw: number[];
  end: number;
  offsetX: number;
  offsetSlope: number;
  offsetGap: boolean;
  clippedEnd: boolean;
  postJ: number[];
  postD: number[];
}

export class Roll {
  readonly cfg: RollConfig;
  readonly bars: BarRun[] = [];
  private readonly ring: number;
  private readonly mask: number;
  private readonly rowP: Float64Array;
  private rowV = NaN;
  private readonly N: Float32Array;
  private readonly C: Float32Array;
  private readonly D: Float32Array;
  private readonly SY: Float32Array;
  private readonly SU: Float32Array;
  private readonly SV: Float32Array;
  private readonly SW: Float32Array;
  private readonly AY: Float32Array | null;
  private readonly AU: Float32Array | null;
  private readonly AV: Float32Array | null;
  private readonly sink: RollBinSink | null;
  private readonly binD: Float64Array;
  private jDone = NaN;
  private jHi = -Infinity;
  private readonly runs: (Run | null)[];
  private readonly closing: (Run | null)[];
  private readonly prevO: Float64Array;
  private readonly prevJ: Float64Array;
  private readonly seen: Uint8Array;
  private readonly lastJ: Float64Array;
  private readonly ctxD: Float64Array;
  private readonly ctxJ: Float64Array;
  private readonly maxGap: number;
  private nRef = 0;

  constructor(cfg: RollConfig, v: number, sink: RollBinSink | null = null) {
    this.cfg = cfg;
    this.sink = sink;
    this.binD = new Float64Array(cfg.nKeys);
    this.maxGap = Math.max(8, Math.ceil(0.2 / cfg.binSec));
    const span = Math.ceil(((cfg.r1 - cfg.r0) * cfg.hb) / v / cfg.binSec) + 16;
    this.ring = 1 << Math.ceil(Math.log2(Math.max(64, span * 2)));
    this.mask = this.ring - 1;
    this.rowP = new Float64Array(cfg.nBins);
    const n = cfg.nKeys * this.ring;
    this.N = new Float32Array(n);
    this.C = new Float32Array(n);
    this.D = new Float32Array(n);
    this.SY = new Float32Array(n);
    this.SU = new Float32Array(n);
    this.SV = new Float32Array(n);
    this.SW = new Float32Array(n);
    this.AY = sink ? new Float32Array(n) : null;
    this.AU = sink ? new Float32Array(n) : null;
    this.AV = sink ? new Float32Array(n) : null;
    this.runs = new Array(cfg.nKeys).fill(null);
    this.closing = new Array(cfg.nKeys).fill(null);
    this.prevO = new Float64Array(cfg.nKeys).fill(NaN);
    this.prevJ = new Float64Array(cfg.nKeys).fill(NaN);
    this.lastJ = new Float64Array(cfg.nKeys).fill(NaN);
    this.seen = new Uint8Array(cfg.nKeys);
    this.ctxD = new Float64Array(cfg.nKeys * CTX).fill(NaN);
    this.ctxJ = new Float64Array(cfg.nKeys * CTX).fill(NaN);
  }

  memoryBytes(): number {
    let runs = 0;
    for (const r of this.runs) if (r) runs += r.o.length * 80;
    return this.N.byteLength * (this.sink ? 10 : 7) + runs + this.bars.length * 160;
  }

  pending(): { key: number; onset: number; offset: number; lab: [number, number, number] }[] {
    const { binSec, matrix } = this.cfg;
    const out: { key: number; onset: number; offset: number; lab: [number, number, number] }[] = [];
    for (let k = 0; k < this.runs.length; k++) {
      for (const run of [this.runs[k], this.closing[k]]) {
        if (!run) continue;
        let cy = 0;
        let cu = 0;
        let cv = 0;
        let cw = 0;
        for (let i = 0; i < run.o.length; i++) {
          cy += run.cy[i];
          cu += run.cu[i];
          cv += run.cv[i];
          cw += run.cw[i];
        }
        const lab: [number, number, number] = [NaN, NaN, NaN];
        if (cw > 0) yccToOklab(cy / cw, cu / cw - 128, cv / cw - 128, matrix, lab);
        const onset = run.onsetX * binSec;
        if (!Number.isFinite(onset)) continue;
        const closing = run === this.closing[k] && Number.isFinite(run.offsetX);
        out.push({ key: k, onset, offset: closing ? Math.max(run.offsetX * binSec, onset + binSec) : NaN, lab });
      }
    }
    return out;
  }

  private dist(r: number): number {
    return (r + 0.5) * this.cfg.hb - this.cfg.off;
  }

  accumulate(f: LaneFrame, cov: Float32Array, Dist: Float32Array, tau: number, v: number): void {
    const { nKeys, nBins, binSec, dir, r0, r1 } = this.cfg;
    const R = this.ring;
    const mask = this.mask;
    const lowTau = dir > 0 ? tau + this.dist(r0) / v : tau - this.dist(r1 - 1) / v;
    if (this.jDone !== this.jDone) this.jDone = Math.floor(lowTau / binSec) - 2;
    // a jump in tau must not wrap the ring onto open bins
    else this.finalize(tau, v);
    if (v !== this.rowV) {
      for (let r = 0; r < nBins; r++) this.rowP[r] = (dir * this.dist(r)) / v / binSec;
      this.rowV = v;
    }
    const rowP = this.rowP;
    // nearest bin is unbiased here, the sub-bin phase changes every frame
    const base = tau / binSec;
    const jDone = this.jDone;
    let jHi = this.jHi;
    const { N, C, D, SY, SU, SV, SW, AY, AU, AV } = this;
    const Y = f.Y;
    const U = f.U;
    const V = f.V;
    for (let k = 0; k < nKeys; k++) {
      const o = k * nBins;
      const ro = k * R;
      for (let r = r0; r < r1; r++) {
        const c = cov[o + r];
        if (c !== c) continue;
        const j = Math.floor(base + rowP[r]);
        if (j < jDone) continue;
        if (j >= jHi) jHi = j + 1;
        const s = ro + (j & mask);
        N[s] += 1;
        C[s] += c;
        D[s] += Dist[o + r];
        if (AY) {
          AY[s] += Y[o + r];
          (AU as Float32Array)[s] += U[o + r];
          (AV as Float32Array)[s] += V[o + r];
        }
        if (c >= CORE) {
          SY[s] += Y[o + r];
          SU[s] += U[o + r];
          SV[s] += V[o + r];
          SW[s] += 1;
        }
      }
    }
    this.jHi = jHi;
  }

  finalize(tau: number, v: number): void {
    const { binSec, dir, r0, r1 } = this.cfg;
    if (this.jDone !== this.jDone) return;
    const limit = dir > 0 ? tau + this.dist(r0) / v : tau - this.dist(r1 - 1) / v;
    const jEnd = Math.floor(limit / binSec - 1.5);
    const jData = Math.min(jEnd, this.jHi - 1);
    for (let j = this.jDone; j <= jData; j++) this.finalizeBin(j);
    if (jEnd + 1 > this.jDone) this.jDone = jEnd + 1;
  }

  flush(): void {
    if (this.jDone !== this.jDone) return;
    for (let j = this.jDone; j < this.jHi; j++) this.finalizeBin(j);
    for (let k = 0; k < this.cfg.nKeys; k++) {
      const c = this.closing[k];
      if (c) this.emitRun(k, c);
      this.closing[k] = null;
      const run = this.runs[k];
      if (!run) continue;
      trimNaN(run);
      this.endRun(run, this.lastJ[k] + 1, 0, true, true);
      this.emitRun(k, run);
      this.runs[k] = null;
    }
    this.prevO.fill(NaN);
    this.prevJ.fill(NaN);
    this.ctxD.fill(NaN);
    this.ctxJ.fill(NaN);
    this.seen.fill(0);
    this.jDone = NaN;
    this.jHi = -Infinity;
    this.N.fill(0);
    this.C.fill(0);
    this.D.fill(0);
    this.SY.fill(0);
    this.SU.fill(0);
    this.SV.fill(0);
    this.SW.fill(0);
    this.AY?.fill(0);
    this.AU?.fill(0);
    this.AV?.fill(0);
  }

  private finalizeBin(j: number): void {
    const { nKeys } = this.cfg;
    const R = this.ring;
    const slot = j & this.mask;
    const dk = this.binD;
    for (let k = 0; k < nKeys; k++) {
      const n = this.N[k * R + slot];
      dk[k] = n > 0 ? this.D[k * R + slot] / n : NaN;
    }
    for (let k = 0; k < nKeys; k++) {
      const s = k * R + slot;
      const n = this.N[s];
      this.nRef = n > this.nRef ? n : this.nRef * NREF_DECAY;
      const d = dk[k];
      let nb = 0;
      for (let q = Math.max(0, k - NEIGHBOURS); q <= Math.min(nKeys - 1, k + NEIGHBOURS); q++) if (q !== k && dk[q] > nb) nb = dk[q];
      const own = d >= NEIGHBOUR_SHARE * nb && n >= MEAN_OBS * this.nRef ? this.meanCoverage(d) : 0;
      const o = n >= MIN_OBS ? Math.max(this.C[s] / n, own) : NaN;
      this.feed(k, j, o, d, n, this.SY[s], this.SU[s], this.SV[s], this.SW[s]);
      const { AY, AU, AV } = this;
      if (AY && AU && AV) {
        if (n > 0 && this.sink) this.sink(k, j * this.cfg.binSec, this.cfg.binSec, n, AY[s], AU[s], AV[s]);
        AY[s] = 0;
        AU[s] = 0;
        AV[s] = 0;
      }
      const c = k * CTX + (((j % CTX) + CTX) % CTX);
      this.ctxD[c] = d;
      this.ctxJ[c] = j;
      this.N[s] = 0;
      this.C[s] = 0;
      this.D[s] = 0;
      this.SY[s] = 0;
      this.SU[s] = 0;
      this.SV[s] = 0;
      this.SW[s] = 0;
    }
  }

  private meanCoverage(d: number): number {
    const t = MEAN_RAMP * this.cfg.t;
    const w = MEAN_RAMP * this.cfg.w;
    const c = (d - t + w) / (2 * w);
    return c < 0 ? 0 : c > 1 ? 1 : c;
  }

  private context(k: number, j: number): number[] {
    const out: number[] = [];
    for (let q = j - CTX; q < j; q++) {
      const c = k * CTX + (((q % CTX) + CTX) % CTX);
      out.push(this.ctxJ[c] === q ? this.ctxD[c] : NaN);
    }
    return out;
  }

  private feed(k: number, j: number, o: number, d: number, n: number, sy: number, su: number, sv: number, sw: number): void {
    const closing = this.closing[k];
    if (closing) {
      closing.postJ.push(j);
      closing.postD.push(d);
      if (closing.postJ.length >= CTX || (o === o && o >= 0.5)) {
        this.emitRun(k, closing);
        this.closing[k] = null;
      }
    }
    let run = this.runs[k];
    if (run && j - this.prevJ[k] > this.maxGap) {
      trimNaN(run);
      this.endRun(run, this.prevJ[k] + 1, 0, true, true);
      this.emitRun(k, run);
      this.runs[k] = run = null;
    }
    if (o !== o) {
      if (run) push(run, NaN, d, n, sy, su, sv, sw);
      return;
    }
    const firstSeen = !this.seen[k];
    this.seen[k] = 1;
    const pj = this.prevJ[k];
    const po = this.prevO[k];
    this.prevO[k] = o;
    this.prevJ[k] = j;
    this.lastJ[k] = j;
    if (!run) {
      if (o < 0.5) return;
      const adjacent = pj === j - 1;
      let x = j;
      let slope = 0.5;
      if (adjacent && po === po) {
        slope = o - po;
        x = j - 1 + 0.5 + (0.5 - po) / slope;
      }
      run = {
        start: j,
        onsetX: x,
        onsetSlope: slope,
        onsetGap: !adjacent,
        clippedStart: firstSeen,
        pre: this.context(k, j),
        o: [],
        d: [],
        n: [],
        cy: [],
        cu: [],
        cv: [],
        cw: [],
        end: NaN,
        offsetX: NaN,
        offsetSlope: 0.5,
        offsetGap: false,
        clippedEnd: false,
        postJ: [],
        postD: [],
      };
      this.runs[k] = run;
      push(run, o, d, n, sy, su, sv, sw);
      return;
    }
    if (o >= 0.5) {
      push(run, o, d, n, sy, su, sv, sw);
      return;
    }
    let x = j;
    let slope = 0.5;
    if (pj === j - 1 && po === po) {
      slope = po - o;
      x = j - 1 + 0.5 + (po - 0.5) / slope;
    }
    trimNaN(run);
    this.endRun(run, x, slope, pj !== j - 1, false);
    run.postJ.push(j);
    run.postD.push(d);
    this.closing[k] = run;
    this.runs[k] = null;
  }

  private endRun(run: Run, offsetX: number, slope: number, gap: boolean, clipped: boolean): void {
    run.end = run.start + run.o.length;
    run.offsetX = offsetX;
    run.offsetSlope = slope;
    run.offsetGap = gap;
    run.clippedEnd = clipped;
  }

  private emitRun(k: number, run: Run): void {
    const cuts = findSeams(run.d, this.cfg.hb, run.n);
    const dips = findDips(run.d, this.cfg.hb, cuts);
    const onX = run.clippedStart || run.onsetGap ? run.onsetX : refineEdge(run, true, run.onsetX);
    const offX = run.clippedEnd || run.offsetGap ? run.offsetX : refineEdge(run, false, run.offsetX);
    let s = 0;
    let x0 = onX;
    let slope0 = run.onsetSlope;
    let gap0 = run.onsetGap;
    let junction = false;
    for (let i = 0; i <= cuts.length; i++) {
      const last = i === cuts.length;
      const e = last ? run.o.length : cuts[i].at;
      const x1 = last ? offX : run.start + cuts[i].left + 0.5;
      const slope1 = last ? run.offsetSlope : 0.5;
      const own = dips.filter((x) => x.at >= s && x.at < e).map((x) => ({ t: (run.start + x.at + 0.5) * this.cfg.binSec, depth: x.depth, obs: run.n[x.at] }));
      this.emitBar(k, run, s, e, x0, slope0, gap0, x1, slope1, last ? run.offsetGap : false, junction, i === 0 && run.clippedStart, last && run.clippedEnd, own);
      if (!last) {
        s = cuts[i].at;
        x0 = run.start + cuts[i].right + 0.5;
        slope0 = 0.5;
        gap0 = false;
        junction = true;
      }
    }
  }

  private emitBar(k: number, run: Run, a: number, b: number, onX: number, onSlope: number, onGap: boolean, offX: number, offSlope: number, offGap: boolean, junction: boolean, clippedStart: boolean, clippedEnd: boolean, dips: { t: number; depth: number; obs: number }[]): void {
    const { binSec, matrix } = this.cfg;
    let so = 0;
    let no = 0;
    let sn = 0;
    let cy = 0;
    let cu = 0;
    let cv = 0;
    let cw = 0;
    const ia = b - a > 6 ? a + 2 : a;
    const ib = b - a > 6 ? b - 2 : b;
    for (let i = a; i < b; i++) {
      const o = run.o[i];
      if (o === o) {
        so += o;
        no++;
      }
      sn += run.n[i];
      if (i >= ia && i < ib) {
        cy += run.cy[i];
        cu += run.cu[i];
        cv += run.cv[i];
        cw += run.cw[i];
      }
    }
    if (cw <= 0) {
      for (let i = a; i < b; i++) {
        cy += run.cy[i];
        cu += run.cu[i];
        cv += run.cv[i];
        cw += run.cw[i];
      }
    }
    const lab: [number, number, number] = [NaN, NaN, NaN];
    if (cw > 0) yccToOklab(cy / cw, cu / cw - 128, cv / cw - 128, matrix, lab);
    const nObs = b > a ? sn / (b - a) : 0;
    const onset = onX * binSec;
    const offset = Math.max(offX * binSec, onset + binSec);
    if (!Number.isFinite(onset) || !Number.isFinite(offset)) return;
    if (!clippedStart && !clippedEnd && (offset - onset < MIN_BAR_SEC || nObs < 0.3 * this.nRef)) return;
    this.bars.push({
      key: k,
      onset,
      offset,
      onsetSigma: edgeSigma(onSlope, nObs, onGap) * binSec,
      offsetSigma: edgeSigma(offSlope, nObs, offGap) * binSec,
      lab,
      coverage: no ? so / no : 0,
      observations: Math.round(nObs),
      junctionBefore: junction,
      clippedStart,
      clippedEnd,
      ...(dips.length ? { dips } : {}),
    });
  }
}

function push(run: Run, o: number, d: number, n: number, sy: number, su: number, sv: number, sw: number): void {
  run.o.push(o);
  run.d.push(d);
  run.n.push(n);
  run.cy.push(sy);
  run.cu.push(su);
  run.cv.push(sv);
  run.cw.push(sw);
}

function trimNaN(run: Run): void {
  while (run.o.length && run.o[run.o.length - 1] !== run.o[run.o.length - 1]) {
    run.o.pop();
    run.d.pop();
    run.n.pop();
    run.cy.pop();
    run.cu.pop();
    run.cv.pop();
    run.cw.pop();
  }
}

function refineEdge(run: Run, onset: boolean, x: number): number {
  const len = run.d.length;
  if (len < 4) return x;
  const inner = run.d.slice(len > 8 ? 2 : 0, len > 8 ? len - 2 : len).filter((v) => v === v).sort((p, q) => p - q);
  if (!inner.length) return x;
  const core = inner[inner.length >> 1];
  const outside = onset ? run.pre : run.postD;
  const bgVals = outside.filter((v) => v === v);
  if (bgVals.length < 2) return x;
  const bg = Math.min(...bgVals);
  if (!(core > 1.5 * bg + 5)) return x;
  const half = (core + bg) / 2;
  const pos: number[] = [];
  const val: number[] = [];
  if (onset) {
    run.pre.forEach((v, i) => {
      pos.push(run.start - run.pre.length + i + 0.5);
      val.push(v);
    });
    for (let i = 0; i < Math.min(len, CTX); i++) {
      pos.push(run.start + i + 0.5);
      val.push(run.d[i]);
    }
  } else {
    for (let i = Math.max(0, len - CTX); i < len; i++) {
      pos.push(run.start + i + 0.5);
      val.push(run.d[i]);
    }
    run.postJ.forEach((j, i) => {
      pos.push(j + 0.5);
      val.push(run.postD[i]);
    });
  }
  let best = x;
  let bestD = 4;
  for (let i = 1; i < pos.length; i++) {
    const a = val[i - 1];
    const b = val[i];
    if (a !== a || b !== b) continue;
    const up = a < half && b >= half;
    const down = a >= half && b < half;
    if (onset ? !up : !down) continue;
    const c = pos[i - 1] + ((half - a) / (b - a)) * (pos[i] - pos[i - 1]);
    if (Math.abs(c - x) < bestD) {
      bestD = Math.abs(c - x);
      best = c;
    }
  }
  return best;
}

function edgeSigma(slope: number, nObs: number, gap: boolean): number {
  const s = Math.max(0.08, Math.abs(slope));
  const random = 0.25 / (s * Math.sqrt(Math.max(1, nObs)));
  const quant = 0.3;
  return Math.sqrt(random * random + quant * quant) + (gap ? 1.5 : 0);
}

interface Seam {
  at: number;
  left: number;
  right: number;
}

export const SEAM_DEPTH = 0.75;

export function findSeams(d: number[], hb: number, obs?: number[]): Seam[] {
  const n = d.length;
  const out: Seam[] = [];
  if (n < 8) return out;
  const maxW = Math.max(2, Math.ceil(16 / hb));
  const side = Math.max(3, Math.ceil(4 / hb));
  const reach = Math.max(side + 4, Math.ceil(14 / hb));
  let i = 2;
  while (i < n - 2) {
    const v = d[i];
    if (v !== v || !(v <= d[i - 1] && v <= d[i + 1])) {
      i++;
      continue;
    }
    if (obs && obs[i] <= 1) {
      i++;
      continue;
    }
    const ref = localRef(d, i, side, reach);
    if (!(ref > 0) || v > SEAM_DEPTH * ref) {
      i++;
      continue;
    }
    const half = (ref + v) / 2;
    let a = i;
    while (a > 0 && d[a - 1] === d[a - 1] && d[a - 1] < half) a--;
    let b = i;
    while (b < n - 1 && d[b + 1] === d[b + 1] && d[b + 1] < half) b++;
    const flanks = a >= 1 && b <= n - 2 && d[a - 1] === d[a - 1] && d[b + 1] === d[b + 1];
    if (flanks && b - a + 1 <= maxW && a >= 2 && b <= n - 3) {
      const left = a - 1 + (d[a - 1] - half) / Math.max(1e-6, d[a - 1] - d[a]);
      const right = b + (half - d[b]) / Math.max(1e-6, d[b + 1] - d[b]);
      out.push({ at: Math.min(n - 1, Math.max(1, Math.floor((left + right) / 2) + 1)), left, right });
    }
    i = b + 1;
  }
  return out;
}

// two abutting bars at 30 fps dip to 0.63-0.93 of the level
export const DIP_DEPTH = 0.94;

interface Dip {
  at: number;
  depth: number;
}

export function findDips(d: number[], hb: number, seams: Seam[] = []): Dip[] {
  const n = d.length;
  const out: Dip[] = [];
  if (n < 8) return out;
  const side = Math.max(3, Math.ceil(4 / hb));
  const reach = Math.max(side + 4, Math.ceil(14 / hb));
  const inSeam = (i: number) => seams.some((s) => i >= Math.floor(s.left) && i <= Math.ceil(s.right));
  for (let i = 2; i < n - 2; i++) {
    const v = d[i];
    if (v !== v || !(v <= d[i - 1] && v <= d[i + 1]) || (v === d[i - 1] && v === d[i + 1])) continue;
    const ref = localRef(d, i, side, reach);
    if (!(ref > 0)) continue;
    const depth = v / ref;
    if (depth > DIP_DEPTH || inSeam(i)) continue;
    const prev = out[out.length - 1];
    if (prev && i - prev.at <= side) {
      if (depth < prev.depth) out[out.length - 1] = { at: i, depth };
      continue;
    }
    out.push({ at: i, depth });
  }
  return out;
}

function localRef(d: number[], i: number, side: number, reach: number): number {
  const vals: number[] = [];
  for (let q = i - reach; q <= i + reach; q++) {
    if (q < 0 || q >= d.length || Math.abs(q - i) < side) continue;
    const v = d[q];
    if (v === v) vals.push(v);
  }
  if (vals.length < 4) return NaN;
  vals.sort((x, y) => x - y);
  return vals[Math.floor(vals.length * 0.6)];
}
