import type { Calibration } from '../keyboard.ts';
import type { FrameView, RgbaImage } from '../../frame.ts';
import type { BarRun, LiveKeyTracker } from '../types.ts';
import { createLiveKeyTracker } from '../notes/index.ts';
import { buildPlan, type LanePlan } from './plan.ts';
import { KeySampler, LaneSampler, newLaneFrame, copyLaneFrame, sampleLanesFromImage, viewMatrix, type LaneFrame } from './sampler.ts';
import { Background, fixHeldLanes, fixSpillBackground, foreground, foregroundUpdate, maskSpill, medianBackground, type Rows, type UpdateState } from './foreground.ts';
import { changedCells, continuingLanes, edgeCells, estimateShift } from './motion.ts';
import { findEdges, SpeedTracker, type Edge } from './speed.ts';
import { DIST_BINS, addDistances, guardBand, hitLineOffset, levelsFrom, median, SpillStats, DEFAULT_LEVELS, type Levels } from './learn.ts';
import { Roll } from './roll.ts';
import type { RollBinSink } from './image.ts';
import type { Matrix } from './ycc.ts';

const DUP_LEVELS = 8;
export const DUP_CELLS = 3;
// a cursor or a player icon changes at most this share of the cells
const STILL_SHARE = 0.005;
const STILL_KEYS = 8;
const KEY_CHANGE = 0.03;
const MAX_SPEED = 1000;
const BLACK_DARKER = 0.12;
export const SEEK_LANES = 2;
const BUFFER_RATE = 31;
const MIN_TRACKS = 6;
const REPLAY_PER_FRAME = 4;

interface Buffered {
  tau: number;
  f: LaneFrame;
  lit?: Uint8Array;
}

export interface Measure {
  motion: number;
  ok: boolean;
  ratio: number;
  edges: number;
  bars: boolean;
  continuing: number;
}

// under a player icon the black keys stop being darker than their neighbours
export function maskOverlays(lab: Float32Array, plan: LanePlan): number {
  const { nKeys, black, left, right } = plan;
  let run: number[] = [];
  let masked = 0;
  const close = () => {
    if (run.length >= 2) {
      for (let k = left[run[0]]; k <= right[run[run.length - 1]]; k++) {
        lab[k * 3] = NaN;
        lab[k * 3 + 1] = NaN;
        lab[k * 3 + 2] = NaN;
        masked++;
      }
    }
    run = [];
  };
  for (let k = 0; k < nKeys; k++) {
    if (!black[k] || left[k] < 0 || right[k] < 0) continue;
    const lb = lab[k * 3];
    const ll = lab[left[k] * 3];
    const lr = lab[right[k] * 3];
    if (lb !== lb || ll !== ll || lr !== lr || lb < Math.min(ll, lr) - BLACK_DARKER) close();
    else run.push(k);
  }
  close();
  return masked;
}

export class Pipeline {
  cal: Calibration;
  readonly plan: LanePlan;
  readonly lab: Float32Array;
  phase: 'learning' | 'tracking' = 'learning';
  v = 0;
  dir: 1 | -1 = 1;
  r0: number;
  r1: number;
  offPx = 0;
  guardPx = 0;
  levels: Levels = DEFAULT_LEVELS;
  readonly speed: SpeedTracker;
  roll: Roll | null = null;
  readonly warnings: string[] = [];
  matrix: Matrix = 'bt709';
  learnStart = NaN;
  overlaid = 0;
  image: ((matrix: Matrix) => RollBinSink) | null = null;

  private readonly lanes: LaneSampler;
  private readonly keySampler: KeySampler;
  private readonly cur: LaneFrame;
  private readonly prev: LaneFrame;
  private hasPrev = false;
  private readonly bg: Background;
  private bgReady = false;
  private readonly D: Float32Array;
  private readonly covRaw: Float32Array;
  private readonly cov: Float32Array;
  private readonly qD: Float32Array;
  private readonly prevCov: Float32Array;
  private readonly prevLab: Float32Array;
  private readonly span = new Int32Array(2);
  private readonly edgeIdx: Int32Array;
  private readonly sad = new Float64Array(512);
  private readonly edges: Edge[] = [];
  private buffer: Buffered[] = [];
  private queue: Buffered[] = [];
  private lastBuffered = -Infinity;
  private readonly act: Float64Array;
  private actFrames = 0;
  private readonly provHist = new Float64Array(DIST_BINS);
  private provFrames = 0;
  private readonly spillL: Uint8Array;
  private readonly spillR: Uint8Array;
  private readonly spill: SpillStats;
  private spillFrames = 0;
  private readonly tracker: LiveKeyTracker;
  private readonly upd: UpdateState;
  private lastTau = 0;
  private motionSamples: number[] = [];
  private motionDts: number[] = [];
  private rates: number[] = [];
  private signs: number[] = [];
  private rows: Rows;
  readonly stillCells: number;

  constructor(cal: Calibration, med: { image: RgbaImage; factor: number } | null) {
    this.cal = cal;
    this.plan = buildPlan(cal);
    const p = this.plan;
    const n = p.nKeys * p.nBins;
    this.lanes = new LaneSampler(p);
    this.keySampler = new KeySampler(p);
    this.cur = newLaneFrame(p);
    this.prev = newLaneFrame(p);
    this.lab = new Float32Array(p.nKeys * 3);
    this.prevLab = new Float32Array(p.nKeys * 3);
    this.stillCells = Math.max(16, Math.round(STILL_SHARE * n));
    this.bg = new Background(n);
    this.D = new Float32Array(n);
    this.covRaw = new Float32Array(n);
    this.cov = new Float32Array(n);
    this.qD = new Float32Array(n);
    this.prevCov = new Float32Array(n);
    this.edgeIdx = new Int32Array(n);
    this.act = new Float64Array(p.nBins);
    this.spillL = new Uint8Array(p.nKeys);
    this.spillR = new Uint8Array(p.nKeys);
    this.spill = new SpillStats(p.nKeys);
    this.spill.flags(p, this.spillL, this.spillR);
    this.upd = { plan: p, spillL: this.spillL, spillR: this.spillR, since: new Float32Array(n).fill(NaN), tau: 0, etaBg: 1, etaFg: 0.02 };
    this.speed = new SpeedTracker(p.hb);
    this.r0 = Math.floor(p.nBins * 0.3);
    this.r1 = Math.max(this.r0 + 1, Math.floor(p.nBins * 0.97));
    this.rows = { nKeys: p.nKeys, nBins: p.nBins, r0: 0, r1: p.nBins };
    this.tracker = createLiveKeyTracker(cal);
    if (med) {
      const f = newLaneFrame(p);
      sampleLanesFromImage(med.image, med.factor, p, f);
      this.bg.init(f);
      this.bgReady = true;
    }
  }

  get learning(): boolean {
    return this.phase === 'learning';
  }

  sample(view: FrameView): boolean {
    if (!this.lanes.sample(view, this.cur, this.rows.r0, this.plan.nBins)) return false;
    this.keySampler.sample(view, this.lab);
    this.matrix = viewMatrix(view);
    if (!this.bgReady) {
      this.bg.init(this.cur);
      this.bgReady = true;
    }
    return true;
  }

  changes(limit: number): number {
    if (!this.hasPrev) return Infinity;
    const a = this.lab;
    const b = this.prevLab;
    for (let i = 0; i < a.length; i++) {
      const d = a[i] - b[i];
      if (d > KEY_CHANGE || d < -KEY_CHANGE) return Infinity;
    }
    const n = changedCells(this.cur.Y, this.prev.Y, DUP_LEVELS, limit, this.span);
    if (n >= DUP_CELLS && Math.floor(this.span[1] / this.plan.nBins) - Math.floor(this.span[0] / this.plan.nBins) >= STILL_KEYS) return Infinity;
    return n;
  }

  keyboardScore(): number {
    const { nKeys, black, left, right } = this.plan;
    const lab = this.lab;
    let n = 0;
    let ok = 0;
    for (let k = 0; k < nKeys; k++) {
      if (!black[k] || left[k] < 0 || right[k] < 0) continue;
      const lb = lab[k * 3];
      const ll = lab[left[k] * 3];
      const lr = lab[right[k] * 3];
      if (lb !== lb || ll !== ll || lr !== lr) continue;
      n++;
      if (lb < Math.min(ll, lr) - BLACK_DARKER) ok++;
    }
    return n ? ok / n : 0;
  }

  measure(dtVideo: number): Measure {
    if (this.phase === 'tracking') {
      this.upd.tau = this.lastTau + Math.max(0, dtVideo);
      foregroundUpdate(this.cur, this.bg, this.levels.t, this.levels.w, this.D, this.covRaw, this.rows, this.upd);
    }
    else foreground(this.cur, this.bg, this.levels.t, this.levels.w, this.D, this.covRaw, this.rows);
    if (!this.hasPrev) return { motion: NaN, ok: false, ratio: 1, edges: 0, bars: this.barsIn(this.covRaw), continuing: Infinity };
    const p = this.plan;
    const nEdge = edgeCells(this.prevCov, p, this.r0, this.r1, this.edgeIdx);
    if (nEdge < 4) return { motion: NaN, ok: false, ratio: 1, edges: nEdge, bars: this.barsIn(this.covRaw), continuing: Infinity };
    const vp = this.v > 0 ? this.v : this.provisionalSpeed();
    const lim = this.sad.length / 2 - 1;
    const search = (lo: number, hi: number) => estimateShift(this.prevCov, this.covRaw, p, this.r0, this.r1, Math.max(lo, -lim), Math.min(hi, lim), this.edgeIdx, nEdge, this.sad);
    let s = null;
    let pred = NaN;
    if (vp > 0 && dtVideo > 0 && dtVideo < 0.5) {
      const dir = this.v > 0 ? this.dir : this.rateSign;
      pred = (dir * vp * dtVideo) / p.hb;
      const tol = Math.max(3, (this.v > 0 ? 0.35 : 0.6) * Math.abs(pred));
      s = search(Math.floor(pred - tol), Math.ceil(pred + tol));
      if (!s.ok && !(this.v > 0)) s = null;
    }
    if (!s) {
      const k = Math.min(Math.floor((this.r1 - this.r0) / 3), Math.ceil(Math.max(80, MAX_SPEED * (dtVideo > 0 && dtVideo < 0.5 ? dtVideo : 0)) / p.hb));
      s = search(-k, k);
    }
    const continuing = !s.ok && this.v > 0 && pred === pred ? continuingLanes(this.prevCov, this.covRaw, p, this.r0, this.r1, pred, this.edgeIdx, nEdge) : Infinity;
    const bins = !s.ok && continuing >= SEEK_LANES && continuing < Infinity ? pred : s.bins;
    return { motion: bins * p.hb, ok: s.ok, ratio: s.ratio, edges: nEdge, bars: true, continuing };
  }

  private barsIn(cov: Float32Array): boolean {
    const { nKeys, nBins } = this.plan;
    for (let k = 0; k < nKeys; k++) for (let r = this.r0, o = k * nBins; r < this.r1; r++) if (cov[o + r] > 0.6) return true;
    return false;
  }

  commit(tau: number, motion: number, motionOk: boolean, dTau: number, invalid: boolean): Uint8Array {
    if (this.learnStart !== this.learnStart) this.learnStart = tau;
    this.lastTau = tau;
    this.prevLab.set(this.lab);
    this.overlaid = maskOverlays(this.lab, this.plan);
    const lit = this.tracker.update(this.lab, invalid);
    if (motionOk && dTau > 0 && dTau < 0.5 && Math.abs(motion) > 0.25) {
      this.rates.push(Math.abs(motion) / dTau);
      this.signs.push(motion > 0 ? 1 : -1);
      if (this.rates.length > 31) {
        this.rates.shift();
        this.signs.shift();
      }
    }
    if (this.phase === 'learning') this.learnFrame(tau, motion, motionOk, dTau, lit);
    else this.trackFrame(tau, motion);
    copyLaneFrame(this.cur, this.prev);
    this.prevCov.set(this.covRaw);
    this.hasPrev = true;
    return lit;
  }

  forgetBefore(tau: number): void {
    this.buffer = this.buffer.filter((b) => b.tau >= tau);
  }

  movingEdges(): number {
    return this.speed.moving(this.v > 0 ? this.v : this.provisionalSpeed());
  }

  provisionalSpeed(): number {
    return this.rates.length >= 5 ? median(this.rates) : 0;
  }

  private get rateSign(): 1 | -1 {
    let s = 0;
    for (const x of this.signs) s += x;
    return s >= 0 ? 1 : -1;
  }

  breakContinuity(): void {
    this.hasPrev = false;
    this.speed.reset();
    this.drain();
    if (this.roll) this.roll.flush();
  }

  private edgesInto(tau: number, motion: number): void {
    if (!Number.isFinite(motion)) {
      this.speed.closeAll();
      return;
    }
    const n = findEdges(this.covRaw, this.plan, this.r0, this.r1, this.offPx, this.edges);
    this.speed.update(tau, this.edges, n, motion);
  }

  private learnFrame(tau: number, motion: number, motionOk: boolean, dTau: number, lit: Uint8Array): void {
    const p = this.plan;
    if (this.hasPrev) {
      const { nKeys, nBins } = p;
      for (let k = 0; k < nKeys; k++) {
        const o = k * nBins;
        for (let r = 0; r < nBins; r++) {
          const d = this.cur.Y[o + r] - this.prev.Y[o + r];
          this.act[r] += d < 0 ? -d : d;
        }
      }
      this.actFrames++;
    }
    if (motionOk && dTau > 0 && dTau < 0.5) {
      this.motionSamples.push(motion);
      this.motionDts.push(dTau);
    }
    this.edgesInto(tau, motion);
    this.bg.updateMedian(this.cur, 3);
    addDistances(this.provHist, this.D, p, Math.floor(p.nBins * 0.35), Math.floor(p.nBins * 0.95));
    if (++this.provFrames >= 20) {
      const lv = levelsFrom(this.provHist);
      if (lv.barShare >= 0.001) this.levels = lv;
      this.provHist.fill(0);
      this.provFrames = 0;
    }
    if (tau - this.lastBuffered >= 1 / BUFFER_RATE - 1e-4) {
      const f = newLaneFrame(p);
      copyLaneFrame(this.cur, f);
      this.buffer.push({ tau, f, lit: Uint8Array.from(lit) });
      this.lastBuffered = tau;
    }
  }

  readyToTrack(tau: number, learnSeconds: number): boolean {
    if (this.phase !== 'learning') return false;
    const el = tau - this.learnStart;
    if (el < learnSeconds) return false;
    const sp = this.speed.speed();
    if (sp.n >= MIN_TRACKS) return true;
    if (el >= 3 * learnSeconds && (sp.n >= 2 || this.motionSamples.length >= 30)) return true;
    const keepFrom = tau - learnSeconds;
    while (this.buffer.length && this.buffer[0].tau < keepFrom) this.buffer.shift();
    return false;
  }

  startTracking(): void {
    const p = this.plan;
    const { nKeys, nBins } = p;
    this.speed.closeAll();
    const sp = this.speed.speed();
    if (sp.n > 0) {
      this.v = sp.v;
      this.dir = sp.sign > 0 ? 1 : -1;
    } else if (this.motionSamples.length) {
      // medians would follow the commonest frame step
      let m = 0;
      let t = 0;
      for (let i = 0; i < this.motionSamples.length; i++) {
        m += this.motionSamples[i];
        t += this.motionDts[i];
      }
      this.v = Math.abs(m) / t;
      this.dir = m >= 0 ? 1 : -1;
      this.warnings.push('scroll speed from frame matching only (no clean bar edges while learning)');
    }
    this.phase = 'tracking';
    if (!(this.v > 0) || !Number.isFinite(this.v)) {
      this.v = 0;
      this.warnings.push('no waterfall motion found');
      this.buffer = [];
      return;
    }
    const all: Rows = { nKeys, nBins, r0: 0, r1: nBins };
    const step = Math.max(1, Math.ceil(this.buffer.length / 64));
    const sub = this.buffer.filter((_, i) => i % step === 0).map((b) => b.f);
    medianBackground(sub, this.bg);
    const levelsNow = () => {
      const hist = new Float64Array(DIST_BINS);
      for (let i = 0; i < this.buffer.length; i += 2) {
        foreground(this.buffer[i].f, this.bg, 0, 1, this.qD, this.cov, all);
        addDistances(hist, this.qD, p, Math.floor(nBins * 0.35), Math.floor(nBins * 0.95));
      }
      return levelsFrom(hist);
    };
    let lv = levelsNow();
    this.offPx = this.actFrames ? hitLineOffset(this.act.map((x) => x / this.actFrames / nKeys), p) : 0;
    fixSpillBackground(sub, this.bg, p, lv.t, lv.w);
    const held = fixHeldLanes(
      this.buffer.map((b) => b.f),
      this.buffer.map((b) => b.tau),
      this.buffer.map((b) => b.lit ?? new Uint8Array(nKeys)),
      this.bg,
      p,
      (r) => (r + 0.5) * p.hb - this.offPx,
      this.v,
      this.dir,
    );
    if (held.length) this.cal = { ...this.cal, notes: [...this.cal.notes, `background learnt around held keys ${held.map((k) => p.midi[k]).join(' ')}`] };
    lv = levelsNow();
    this.levels = lv;
    if (lv.barShare < 0.001) this.warnings.push('almost no bars while learning; default coverage levels');
    const covProf = new Float64Array(nBins);
    const chromaSum = new Float64Array(nBins);
    const chromaN = new Float64Array(nBins);
    const spill = this.spill;
    for (const b of this.buffer) {
      foreground(b.f, this.bg, lv.t, lv.w, this.qD, this.cov, all);
      spill.add(this.cov, p, this.r0, this.r1);
      for (let k = 0; k < nKeys; k++) {
        const o = k * nBins;
        for (let r = 0; r < nBins; r++) {
          const c = this.cov[o + r];
          covProf[r] += c;
          if (c >= 0.9) {
            chromaSum[r] += Math.hypot(b.f.U[o + r] - 128, b.f.V[o + r] - 128);
            chromaN[r]++;
          }
        }
      }
    }
    const frames = Math.max(1, this.buffer.length);
    for (let r = 0; r < nBins; r++) covProf[r] /= frames * nKeys;
    const chroma = chromaSum.map((s, r) => (chromaN[r] >= 20 ? s / chromaN[r] : -1));
    const g = guardBand(covProf, chroma, p, this.offPx);
    this.r0 = g;
    this.r1 = Math.max(g + 1, nBins - Math.max(1, Math.round(0.02 * nBins)));
    this.guardPx = g * p.hb - this.offPx;
    this.rows = { nKeys, nBins, r0: this.r0, r1: this.r1 };
    spill.flags(p, this.spillL, this.spillR);
    this.roll = new Roll({ nKeys, nBins, hb: p.hb, binSec: p.hb / this.v, dir: this.dir, r0: this.r0, r1: this.r1, off: this.offPx, matrix: this.matrix, t: lv.t, w: lv.w }, this.v, this.image ? this.image(this.matrix) : null);
    this.queue = this.buffer;
    this.buffer = [];
    this.motionSamples = [];
    this.motionDts = [];
    // the scroll reference has to use the final levels too
    foreground(this.prev, this.bg, lv.t, lv.w, this.qD, this.prevCov, this.rows);
    if (this.offPx > 0 && this.cal.source === 'auto') {
      this.cal = { ...this.cal, hitY: p.hitRow - this.offPx, notes: [...this.cal.notes, `hit line ${this.offPx} px above the black keys (static keyboard strip)`] };
    }
  }

  // D must hold the frame's distances and this.cov its raw coverage
  private accumulate(f: LaneFrame, D: Float32Array, tau: number): void {
    const roll = this.roll as Roll;
    maskSpill(this.cov, this.plan, this.spillL, this.spillR, this.r0, this.r1);
    roll.accumulate(f, this.cov, D, tau, this.v);
    roll.finalize(tau, this.v);
  }

  private replay(b: Buffered): void {
    foreground(b.f, this.bg, this.levels.t, this.levels.w, this.qD, this.cov, this.rows);
    this.accumulate(b.f, this.qD, b.tau);
  }

  private drain(): void {
    while (this.queue.length) this.replay(this.queue.shift() as Buffered);
  }

  private trackFrame(tau: number, motion: number): void {
    if (!(this.v > 0) || !this.roll) return;
    this.edgesInto(tau, motion);
    this.spill.add(this.covRaw, this.plan, this.r0, this.r1);
    if (++this.spillFrames >= 60) {
      this.spillFrames = 0;
      this.spill.flags(this.plan, this.spillL, this.spillR);
    }
    if (this.queue.length) {
      const f = newLaneFrame(this.plan);
      copyLaneFrame(this.cur, f);
      this.queue.push({ tau, f });
      for (let i = 0; i < REPLAY_PER_FRAME && this.queue.length; i++) this.replay(this.queue.shift() as Buffered);
      return;
    }
    this.cov.set(this.covRaw);
    this.accumulate(this.cur, this.D, tau);
  }

  finish(): void {
    if (this.phase === 'learning') this.startTracking();
    this.drain();
    this.speed.closeAll();
    if (this.roll) this.roll.flush();
  }

  bars(): BarRun[] {
    return this.roll ? this.roll.bars : [];
  }

  pendingBars(): { key: number; onset: number; offset: number; lab: [number, number, number] }[] {
    return this.roll ? this.roll.pending() : [];
  }

  memoryBytes(): number {
    const p = this.plan;
    const cells = p.nKeys * p.nBins;
    let b = cells * (3 * 2 + 4 * 3 + 4 * 5);
    for (const x of this.buffer) b += x.f.Y.byteLength * 3;
    for (const x of this.queue) b += x.f.Y.byteLength * 3;
    if (this.roll) b += this.roll.memoryBytes();
    b += this.speed.samples.length * 40;
    return b;
  }
}
