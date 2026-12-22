import { DEFAULT_VISION_CONFIG, type AnalysisSession, type CreateSession, type Hand, type LiveNote, type LiveState, type SessionPhase, type VisionConfig, type VisionResult } from '../contracts.ts';
import { chroma, hueDeg } from '../color.ts';
import type { FrameView, Rect, RgbaImage } from '../frame.ts';
import { hueDist } from './notes/stats.ts';
import type { Calibration } from './keyboard.ts';
import type { BarRun, KeySeries, NoteBuildInput, NoteBuildOutput, RollImage, RollSummary } from './types.ts';
import { buildNotes } from './notes/index.ts';
import { clusterColours } from './notes/colors.ts';
import type { ColourNote } from './notes/colors.ts';
import { corroboration, fuse } from './notes/fuse.ts';
import { analyzeKeyLight } from './notes/keylight.ts';
import { Calibrator, detectFactor, fitCalibration, frameSize, sameGeometry } from './signal/calibrator.ts';
import { hybridNotes } from './hybrid.ts';
import { RollImageBuilder } from './signal/image.ts';
import { KeySeriesBuilder } from './signal/keyseries.ts';
import { DUP_CELLS, Pipeline, SEEK_LANES } from './signal/pipeline.ts';
import { median } from './signal/learn.ts';

const LIVE_WINDOW_S = 15;
// seconds, still frames this long are a pause
const PAUSE_GAP = 0.5;
const AWAY_FRAMES = 10;
const AWAY_SCORE = 0.5;
const INVALID_SCORE = 0.85;
const RECAL_AFTER_AWAY = 2;
const END_QUIET = 3;
const SPEED_VARIES = 0.005;
const SEEK_RATIO = 0.85;
const SEEK_EDGES = 40;
const START_FRAMES = 3;
const LOCK_GRACE = 2;
const LOCK_MOVING = 0.3;
const LOCK_FPS = 10;

interface RollMeta {
  guardPx: number;
  r0: number;
  r1: number;
  hb: number;
  hitRow: number;
  v: number;
  dir: 1 | -1;
}

export interface VisionSession extends AnalysisSession {
  roll(): RollSummary | null;
  keySeries(): KeySeries | null;
  rollImage(): RollImage | null;
}

export interface SessionOptions {
  rollImage?: boolean;
  learned?: 'hybrid' | 'replace';
}

interface Closed {
  timeline: VisionResult['timeline'];
  warnings: string[];
  input: NoteBuildInput | null;
}

class Session implements VisionSession {
  readonly config: VisionConfig;
  private readonly file: boolean;
  private readonly imaging: boolean;
  private readonly learned: 'hybrid' | 'replace';
  private img: RollImageBuilder | null = null;
  private closed: Closed | null = null;
  private readonly calibrator: Calibrator;
  private recal: Calibrator | null = null;
  private pipe: Pipeline | null = null;
  private manual: Calibration | null = null;
  private lastCal: Calibration | null = null;
  private lastMeta: RollMeta | null = null;
  private keys: KeySeriesBuilder | null = null;
  private keyMap: Int32Array | null = null;
  private identityMap = true;
  private refMidi: Int32Array | null = null;
  private retired: BarRun[] = [];
  private notes: string[] = [];

  private t0 = NaN;
  private tPrev = NaN;
  private tUnique = NaN;
  private tau = 0;
  private lastMotionT = NaN;
  private stillUntil = NaN;
  private lastView: FrameView | null = null;
  private lastRealT = NaN;
  private stalledUntil = NaN;
  private stallSec = 0;
  private realFrames = 0;
  private learnSince = NaN;
  private learnCommits = 0;
  private learnStill = 0;
  private started = false;
  private motionRun = 0;
  private runFrom = NaN;
  private startTau = NaN;
  private awayGap = false;
  private refMoving = 0;
  private unconfirmed = 0;
  private unconfirmedSec = 0;
  private lastBarsT = NaN;
  private barsAtCommit = false;
  private frameCount = 0;
  private uniqueCount = 0;
  private pausedSec = 0;
  private awaySec = 0;
  private seeks = 0;
  private recent: number[] = [];
  private dts: number[] = [];
  private mismatches = 0;

  private phase: SessionPhase = 'calibrating';
  private ended = false;
  private capped = false;
  private awayCount = 0;
  private away = false;
  private awaySince = NaN;
  private recalibrated = false;
  private pendingFull = true;
  private lit: Uint8Array = new Uint8Array(0);
  private result: VisionResult | null = null;
  private speedVaries = false;
  private nextSpeedCheck = 0;
  private rollOut: RollSummary | null = null;
  private seenNotes: ColourNote[] = [];
  private seenIndex = new Map<string, number>();

  constructor(config: VisionConfig, opts: SessionOptions = {}) {
    this.config = config;
    this.file = config.source === 'file';
    this.imaging = !!config.segmenter || !!opts.rollImage;
    this.learned = opts.learned ?? 'hybrid';
    this.calibrator = new Calibrator({ frames: config.calibrationFrames, seconds: config.calibrationSeconds, lowest: config.lowestKey });
    if (config.calibration) this.manual = config.calibration;
  }

  wants(t: number): boolean {
    if (this.ended || this.capped) return false;
    this.pendingFull = this.needFull(t);
    if (!this.pipe && !this.manual) return this.pendingFull;
    return true;
  }

  wantedRect(frameWidth: number, frameHeight: number): Rect | null {
    const p = this.pipe;
    if (!p || this.pendingFull) return null;
    if (p.plan.width !== frameWidth || p.plan.height !== frameHeight) return null;
    return { ...p.plan.rect };
  }

  calibration(): Calibration | null {
    return this.pipe ? this.pipe.cal : this.lastCal;
  }

  memoryBytes(): number {
    let b = this.pipe ? this.pipe.memoryBytes() : 0;
    if (this.keys) b += this.keys.memoryBytes();
    if (this.img) b += this.img.memoryBytes();
    b += this.retired.length * 160;
    return b;
  }

  private needFull(t: number): boolean {
    if (!this.pipe) return !this.manual && this.calibrator.wantsSample(t);
    if (!this.calibrator.done && this.calibrator.wantsSample(t)) return true;
    return !!this.recal && this.recal.wantsSample(t);
  }

  push(view: FrameView, t: number): LiveState {
    this.frameCount++;
    this.recalibrated = false;
    if (this.ended || this.capped) return this.state(t);
    if (this.t0 !== this.t0) {
      this.t0 = t;
      this.tPrev = t;
      this.tUnique = t;
    } else if (!(t > this.tPrev)) {
      return this.state(t);
    }
    // The host repeats its last copy while no frame arrives, which means a paused player
    const stalled = !this.file && view === this.lastView;
    this.lastView = view;
    if (stalled) {
      this.stalledUntil = t;
    } else {
      if (this.stalledUntil === this.stalledUntil) this.stallSec += this.stalledUntil - this.lastRealT;
      this.stalledUntil = NaN;
      this.lastRealT = t;
      this.realFrames++;
    }
    const [w, h] = frameSize(view);
    if (this.pipe && (this.pipe.plan.width !== w || this.pipe.plan.height !== h)) this.dropPipeline(`frame size changed to ${w}x${h}; recalibrating`);
    if (!this.pipe) {
      this.calibrate(view, t, w, h);
      if (!this.pipe) {
        this.idle(t);
        return this.state(t);
      }
    } else {
      this.sampleCalibration(view, t);
    }
    const pipe = this.pipe as Pipeline;
    if (stalled) {
      this.stall(t);
      return this.state(t);
    }
    if (!pipe.sample(view)) {
      this.idle(t);
      return this.state(t);
    }
    // 2 = twice as fast
    const rate = this.config.playbackRate > 0 ? this.config.playbackRate : 1;
    const dtCap = t - this.tUnique;
    const changes = pipe.changes(pipe.stillCells);
    if (changes < DUP_CELLS) {
      this.still(t, false);
      return this.state(t);
    }
    const score = pipe.keyboardScore();
    this.awayCount = score < AWAY_SCORE ? this.awayCount + 1 : 0;
    if (!this.away && this.awayCount >= AWAY_FRAMES) {
      this.away = true;
      this.awaySince = t;
    }
    if (this.away && score >= AWAY_SCORE) {
      this.away = false;
      this.recal = null;
    }
    if (this.away) {
      this.awayGap = true;
      this.awaySec += t - this.tPrev;
      this.tPrev = t;
      this.phase = 'away';
      if (!this.recal && t - this.awaySince >= RECAL_AFTER_AWAY) this.recal = new Calibrator({ frames: 2, seconds: 0.5, lowest: this.config.lowestKey });
      this.checkEnded(t);
      return this.state(t);
    }
    const paused = !this.file && this.stallSec >= PAUSE_GAP;
    const m = pipe.measure((paused ? Math.min(dtCap, this.realFrames * this.frameInterval()) : dtCap) * rate);
    if (changes <= pipe.stillCells && m.bars && m.ok && Math.abs(m.motion) < 0.25) {
      this.still(t, true);
      return this.state(t);
    }
    // A file never seeks, scrolling text only looks like it
    if (!this.file && m.bars && !m.ok && m.ratio > SEEK_RATIO && m.edges >= SEEK_EDGES && this.refMoving >= 2 && m.continuing < SEEK_LANES && pipe.v > 0 && dtCap < PAUSE_GAP) {
      if (++this.mismatches < 2) {
        this.tPrev = t;
        return this.state(t);
      }
      this.seeks++;
      this.notes.push(`seek or cut at ${this.tau.toFixed(2)} s`);
      pipe.breakContinuity();
    }
    this.mismatches = 0;
    let dTau = dtCap * rate;
    const v = pipe.v > 0 ? pipe.v : pipe.provisionalSpeed();
    const moved = m.bars && m.ok && v > 0 ? Math.abs(m.motion) / v : NaN;
    const still = this.stillUntil === this.stillUntil ? (this.stillUntil - this.tUnique) * rate : 0;
    let cut = 0;
    if (this.file) cut = 0;
    else if (paused) {
      cut = Math.max(0, dTau - (moved === moved ? moved : this.realFrames * this.frameInterval() * rate));
    } else if (this.awayGap) {
      if (dtCap > PAUSE_GAP && moved === moved) cut = dTau - Math.min(dTau, moved);
    } else if (still >= PAUSE_GAP) {
      // Without moving bars before it, stillness may be a rest or a held chord
      if (this.refMoving >= 2) cut = Math.min(dTau, moved === moved ? Math.max(still, dTau - moved) : still);
      else if (this.barsAtCommit) {
        this.unconfirmed++;
        this.unconfirmedSec += still;
      }
    }
    this.pausedSec += cut;
    dTau -= cut;
    this.stillUntil = NaN;
    this.awayGap = false;
    this.stallSec = 0;
    this.realFrames = 0;
    const tauBefore = this.tau;
    this.tau += Math.max(0, dTau);
    if (this.tau > this.config.maxSeconds) {
      this.capped = true;
      this.notes.push(`stopped at the ${this.config.maxSeconds} s analysis cap`);
      return this.state(t);
    }
    this.uniqueCount++;
    if (this.uniqueCount > 1 && dtCap > 0 && dtCap < PAUSE_GAP) this.dts.push(dtCap);
    this.recent.push(t);
    while (this.recent.length && this.recent[0] <= t - 1) this.recent.shift();
    this.lastMotionT = t;
    this.barsAtCommit = m.bars;
    if (m.bars) this.lastBarsT = t;
    const invalid = score < INVALID_SCORE;
    if (pipe.learning) this.learnCommits++;
    if (!this.started) {
      if (m.bars && m.ok && Math.abs(m.motion) > 0.25) {
        if (this.motionRun++ === 0) this.runFrom = tauBefore;
        if (this.motionRun >= START_FRAMES) {
          this.started = true;
          this.startTau = this.runFrom;
          pipe.forgetBefore(this.startTau);
        }
      } else this.motionRun = 0;
    }
    this.lit = pipe.commit(this.tau, m.motion, m.ok, dTau, invalid);
    this.refMoving = pipe.movingEdges();
    if (pipe.readyToTrack(this.tau, this.config.learnSeconds)) pipe.startTracking();
    this.pushKeys(pipe, invalid);
    this.phase = pipe.learning ? 'learning' : 'tracking';
    this.tUnique = t;
    this.tPrev = t;
    this.checkSpeed();
    return this.state(t);
  }

  private idle(t: number): void {
    const rate = this.config.playbackRate > 0 ? this.config.playbackRate : 1;
    this.tau += Math.max(0, t - this.tPrev) * rate;
    this.tPrev = t;
    this.tUnique = t;
    this.stillUntil = NaN;
  }

  private stall(t: number): void {
    if (this.pipe?.learning) this.learnStill++;
    if (this.barsAtCommit) this.lastBarsT = t;
    if (t - this.lastRealT >= PAUSE_GAP) this.phase = 'paused';
    this.tPrev = t;
    this.checkEnded(t);
  }

  private frameInterval(): number {
    return this.dts.length ? median(this.dts) : 1 / 30;
  }

  private still(t: number, bars: boolean): void {
    if (this.pipe?.learning) this.learnStill++;
    this.stillUntil = t;
    if (bars || this.barsAtCommit) {
      this.lastBarsT = t;
      if (!this.file && this.refMoving >= 2 && t - this.tUnique >= PAUSE_GAP) this.phase = 'paused';
    }
    this.tPrev = t;
    this.checkEnded(t);
  }

  private calibrate(view: FrameView, t: number, w: number, h: number): void {
    if (this.manual) {
      const c = fitCalibration(this.manual, w, h);
      if (c) {
        this.usePipeline(c, null);
        this.calibrator.done = true;
        return;
      }
      this.notes.push(`given calibration is for ${this.manual.frameWidth}x${this.manual.frameHeight}, frames are ${w}x${h}; detecting instead`);
      this.manual = null;
    }
    if (!this.calibrator.wantsSample(t)) return;
    const r = this.calibrator.add(view, t);
    if (r) this.usePipeline(r.calibration, this.calibrator.median());
  }

  private sampleCalibration(view: FrameView, t: number): void {
    const pipe = this.pipe as Pipeline;
    const tol = (c: Calibration) => Math.max(3, 2 * detectFactor(c.frameWidth));
    if (!this.calibrator.done && this.calibrator.wantsSample(t)) {
      const r = this.calibrator.add(view, t);
      if (r && r.final && !sameGeometry(r.calibration, pipe.cal, tol(r.calibration))) {
        this.notes.push('calibration over all frames differs from the first estimate; restarted');
        this.usePipeline(r.calibration, this.calibrator.median());
      }
    }
    if (this.recal && this.recal.wantsSample(t)) {
      const r = this.recal.add(view, t);
      if (r) {
        this.recal = null;
        if (!sameGeometry(r.calibration, pipe.cal, tol(r.calibration))) {
          this.notes.push('keyboard moved; recalibrated');
          this.usePipeline(r.calibration, null);
        }
      }
    }
  }

  private dropPipeline(reason: string): void {
    this.retirePipeline();
    this.pipe = null;
    this.calibrator.reset();
    this.recal = null;
    this.notes.push(reason);
  }

  private retirePipeline(): void {
    const p = this.pipe;
    if (!p) return;
    p.finish();
    const map = this.refIndex(p.plan.midi);
    for (const b of p.bars()) {
      const k = map[b.key];
      if (k >= 0) this.retired.push({ ...b, key: k });
    }
    if (p.v > 0) this.lastMeta = { guardPx: p.guardPx, r0: p.r0, r1: p.r1, hb: p.plan.hb, hitRow: p.plan.hitRow, v: p.v, dir: p.dir };
    this.lastCal = p.cal;
    for (const w of p.warnings) this.notes.push(w);
  }

  private refIndex(midi: Int32Array): Int32Array {
    const pos = new Map<number, number>();
    (this.refMidi as Int32Array).forEach((m, i) => pos.set(m, i));
    return Int32Array.from(midi, (m) => pos.get(m) ?? -1);
  }

  private usePipeline(cal: Calibration, med: { image: RgbaImage; factor: number } | null): void {
    const had = !!this.pipe || !!this.lastCal;
    if (this.pipe) this.retirePipeline();
    const pipe = new Pipeline(cal, med);
    const midi = pipe.plan.midi;
    if (!this.refMidi || !sameKeys(this.refMidi, midi)) this.rebase(midi);
    const pos = new Map<number, number>();
    midi.forEach((m, i) => pos.set(m, i));
    this.keyMap = Int32Array.from(this.refMidi as Int32Array, (m) => pos.get(m) ?? -1);
    this.identityMap = this.keyMap.length === midi.length && this.keyMap.every((v, i) => v === i);
    const img = this.img;
    if (img) {
      const toRef = this.refIndex(midi);
      pipe.image = (matrix) => img.sink(toRef, matrix);
    }
    this.pipe = pipe;
    this.learnSince = this.tPrev;
    this.learnCommits = 0;
    this.learnStill = 0;
    this.lit = new Uint8Array(midi.length);
    this.recalibrated = had;
  }

  private rebase(midi: Int32Array): void {
    const old = this.refMidi;
    const oldKeys = this.keys;
    this.refMidi = Int32Array.from(midi);
    this.keys = new KeySeriesBuilder(midi.length);
    if (!old || !oldKeys) {
      if (this.imaging) this.img = new RollImageBuilder(midi.length);
      return;
    }
    const pos = new Map<number, number>();
    old.forEach((m, i) => pos.set(m, i));
    const map = Int32Array.from(midi, (m) => pos.get(m) ?? -1);
    this.img?.remap(map);
    const s = oldKeys.series();
    const n = old.length * 3;
    for (let i = 0; i < s.n; i++) this.keys.pushMapped(s.times[i], s.lab.subarray(i * n, (i + 1) * n), map, s.invalid[i] === 1);
    const back = new Map<number, number>();
    midi.forEach((m, i) => back.set(m, i));
    this.retired = this.retired.flatMap((b) => {
      const k = back.get(old[b.key]);
      return k === undefined ? [] : [{ ...b, key: k }];
    });
    this.notes.push('keyboard range changed; earlier data remapped by pitch');
  }

  private pushKeys(pipe: Pipeline, invalid: boolean): void {
    const keys = this.keys as KeySeriesBuilder;
    if (this.identityMap) keys.push(this.tau, pipe.lab, invalid);
    else keys.pushMapped(this.tau, pipe.lab, this.keyMap as Int32Array, invalid);
  }

  private checkSpeed(): void {
    const p = this.pipe;
    if (!p || p.learning || !(p.v > 0) || this.tau < this.nextSpeedCheck) return;
    this.nextSpeedCheck = this.tau + 2;
    const w = p.speed.speed(this.tau - 10, this.tau);
    if (w.n >= 5 && Math.abs(w.v / p.v - 1) > SPEED_VARIES) this.speedVaries = true;
  }

  private checkEnded(t: number): void {
    const any = this.retired.length > 0 || (this.pipe ? this.pipe.bars().length > 0 : false);
    if (!any) return;
    const quiet = t - (this.lastBarsT === this.lastBarsT ? this.lastBarsT : this.t0);
    const p = this.pipe;
    const transit = p && p.v > 0 ? ((p.r1 - p.r0) * p.plan.hb) / p.v : 0;
    if (this.away && t - this.awaySince >= END_QUIET && quiet >= END_QUIET) this.phase = 'ended';
    else if (quiet >= transit + END_QUIET && t - this.lastMotionT >= END_QUIET) this.phase = 'ended';
  }

  private state(t: number): LiveState {
    const p = this.pipe;
    return {
      phase: this.ended ? 'ended' : this.phase,
      t,
      videoTime: this.tau,
      lit: this.lit,
      frames: this.frameCount,
      fps: this.recent.length,
      speed: p ? p.v : 0,
      calibration: p ? p.cal : this.lastCal,
      recalibrated: this.recalibrated,
      warnings: this.warnings(),
    };
  }

  private notLocked(): string | null {
    const p = this.pipe;
    if (!p || !p.learning || !(this.tPrev - this.learnSince > this.config.learnSeconds + LOCK_GRACE)) return null;
    const seen = this.learnCommits + this.learnStill;
    if (this.learnCommits < LOCK_MOVING * seen) return 'the picture is not moving';
    const fps = this.dts.length ? 1 / this.frameInterval() : 0;
    if (fps > 0 && fps < LOCK_FPS) return `frame rate too low (${fps.toFixed(0)} fps)`;
    return 'no moving bars found';
  }

  private warnings(): string[] {
    const w = [...this.notes];
    if (this.pipe) w.push(...this.pipe.warnings);
    else if (!this.lastCal && this.frameCount > 0 && this.calibrator.lastReason) w.push(`no keyboard yet: ${this.calibrator.lastReason}`);
    const why = this.notLocked();
    if (why) w.push(`speed not measured yet: ${why}`);
    if (this.speedVaries) w.push('waterfall speed varies (the renderer may scroll in beats)');
    if (this.unconfirmed) w.push(`${this.unconfirmed} still stretches (${this.unconfirmedSec.toFixed(1)} s) kept as playing time: no moving bar was in view to tell a pause from a rest or a held chord`);
    if (this.capped) w.push('analysis cap reached');
    return w;
  }

  async finishAsync(opts: { pitchShift?: number } = {}): Promise<VisionResult> {
    const seg = this.config.segmenter;
    if (this.result || !seg) return this.finish(opts);
    const c = this.close();
    let built: NoteBuildOutput | null = c.input ? buildNotes(c.input) : null;
    const image = c.input ? this.rollImage() : null;
    if (c.input && built && image) {
      try {
        const learned = await seg({ ...c.input, image });
        if (this.learned === 'replace') built = learned;
        else {
          const rate = this.config.playbackRate > 0 ? this.config.playbackRate : 1;
          const corr = corroboration(c.input.calibration, c.input.keys, c.input.roll);
          const h = hybridNotes(built.notes, learned.notes, { frame: this.frameInterval() * rate, corroboration: corr });
          if (h.split) built = { ...built, notes: h.notes, warnings: [...built.warnings, `learned re-strikes split ${h.split} notes into ${h.pieces}`] };
        }
      } catch (e) {
        c.warnings.push(`learned segmenter failed (${e instanceof Error ? e.message : String(e)}); classical notes used`);
      }
    } else if (c.input) c.warnings.push('no roll image for the learned segmenter; classical notes used');
    if (this.result) return this.result;
    this.result = this.assemble(c, built, opts.pitchShift ?? 0);
    return this.result;
  }

  finish(opts: { pitchShift?: number } = {}): VisionResult {
    if (this.result) return this.result;
    const c = this.close();
    this.result = this.assemble(c, c.input ? buildNotes(c.input) : null, opts.pitchShift ?? 0);
    return this.result;
  }

  rollImage(): RollImage | null {
    return this.img ? this.img.build(this.keySeries(), this.rollOut ? this.rollOut.laneOccluded : new Uint8Array(this.refMidi ? this.refMidi.length : 0)) : null;
  }

  private close(): Closed {
    if (this.closed) return this.closed;
    this.ended = true;
    this.phase = 'ended';
    this.retirePipeline();
    this.pipe = null;
    const warnings = this.warnings();
    const timeline = {
      frames: this.frameCount,
      uniqueFrames: this.uniqueCount,
      seconds: this.tau,
      pausedSeconds: this.pausedSec,
      seeks: this.seeks,
      awaySeconds: this.awaySec,
      medianFps: this.dts.length ? 1 / median(this.dts) : 0,
    };
    const cal = this.lastCal;
    if (!cal || !this.keys) {
      warnings.push('no keyboard found');
      this.closed = { timeline, warnings, input: null };
      return this.closed;
    }
    const meta = this.lastMeta;
    if (!meta) warnings.push('the waterfall never moved; notes come from key lighting only');
    const roll: RollSummary = {
      speed: meta ? meta.v : 0,
      speedVaries: this.speedVaries,
      direction: meta ? meta.dir : 1,
      guardBand: meta ? meta.guardPx : 0,
      cleanZone: meta ? { y0: meta.hitRow - meta.r1 * meta.hb, y1: meta.hitRow - meta.r0 * meta.hb } : { y0: 0, y1: 0 },
      bars: this.retired.slice().sort((a, b) => a.onset - b.onset || a.key - b.key),
      laneOccluded: new Uint8Array(cal.keys.length),
    };
    this.rollOut = roll;
    const keys = this.keys.series();
    if (this.started) for (let i = 0; i < keys.n && keys.times[i] < this.startTau; i++) keys.invalid[i] = 1;
    this.closed = { timeline, warnings, input: { calibration: cal, keys, roll } };
    return this.closed;
  }

  private assemble(c: Closed, built: NoteBuildOutput | null, shift: number): VisionResult {
    const { timeline, warnings, input } = c;
    if (!input || !built) return { notes: [], clusters: [], colorScheme: 'single', speed: 0, speedVaries: false, direction: 1, timeline, calibration: emptyCalibration(), warnings };
    return {
      notes: shift ? built.notes.map((n) => ({ ...n, pitch: n.pitch + shift })) : built.notes,
      clusters: built.clusters,
      colorScheme: built.colorScheme,
      speed: input.roll.speed,
      speedVaries: this.speedVaries,
      direction: input.roll.direction,
      timeline,
      calibration: shiftCalibration(input.calibration, shift),
      warnings: [...warnings, ...built.warnings],
    };
  }

  roll(): RollSummary | null {
    return this.rollOut;
  }

  keySeries(): KeySeries | null {
    return this.keys ? this.keys.series() : null;
  }

  liveNotes(): LiveNote[] | null {
    const p = this.pipe;
    const keys = this.keys;
    if (!p || p.learning || !keys || !(p.v > 0) || this.ended) return null;
    const cal = p.cal;
    if (keys.nKeys !== cal.keys.length) return null;
    const from = this.tau - LIVE_WINDOW_S;
    const map = this.refIndex(p.plan.midi);
    // copies, the fusion trims bars in place
    const bars: BarRun[] = [];
    for (const b of this.retired) if (b.offset >= from) bars.push({ ...b });
    for (const b of p.bars()) {
      const k = map[b.key];
      if (k >= 0 && b.offset >= from) bars.push({ ...b, key: k });
    }
    bars.sort((a, b) => a.onset - b.onset || a.key - b.key);
    const ks = keys.window(from);
    if (ks.n < 2) return null;
    const roll: RollSummary = {
      speed: p.v,
      speedVaries: this.speedVaries,
      direction: p.dir,
      guardBand: p.guardPx,
      cleanZone: { y0: p.plan.hitRow - p.r1 * p.plan.hb, y1: p.plan.hitRow - p.r0 * p.plan.hb },
      bars,
      laneOccluded: new Uint8Array(cal.keys.length),
    };
    const { candidates } = fuse(cal, ks, analyzeKeyLight(cal, ks), roll);
    const at: number[] = [];
    for (const c of candidates) {
      const id = `${c.key}@${Math.round(c.onset * 10)}`;
      let i = this.seenIndex.get(id);
      if (i === undefined) {
        i = this.seenNotes.length;
        this.seenIndex.set(id, i);
        this.seenNotes.push({ pitch: cal.keys[c.key].midi, black: cal.keys[c.key].black, onset: c.onset, bar: c.bar && !c.colourSplit ? c.bar.lab : null, key: c.keyColour });
      }
      at.push(i);
    }
    const colours = clusterColours(this.seenNotes);
    const out: LiveNote[] = candidates.map((c, j) => ({
      key: c.key,
      onset: c.onset,
      offset: c.offset,
      hand: colours.hand[at[j]],
      cluster: colours.cluster[at[j]],
      confidence: Math.max(0, Math.min(1, c.confidence)),
    }));
    const covered = (k: number, t: number) => candidates.some((c) => c.key === k && c.onset <= t + 0.05 && c.offset >= t);
    for (const r of p.pendingBars()) {
      const k = map[r.key];
      if (k < 0 || !(r.onset >= from) || covered(k, r.onset)) continue;
      out.push({ key: k, onset: r.onset, offset: r.offset === r.offset ? r.offset : Infinity, hand: nearestHand(colours.clusters, r.lab), cluster: -1, confidence: 0.5 });
    }
    return out;
  }
}

const HAND_HUE_MAX = 40;

function nearestHand(clusters: { lab: [number, number, number]; hand: Hand | null }[], lab: [number, number, number]): Hand | null {
  if (!Number.isFinite(lab[0]) || chroma(lab[1], lab[2]) < 0.03) return null;
  const h = hueDeg(lab[1], lab[2]);
  let best: Hand | null = null;
  let bd = HAND_HUE_MAX;
  for (const c of clusters) {
    if (chroma(c.lab[1], c.lab[2]) < 0.03) continue;
    const d = hueDist(h, hueDeg(c.lab[1], c.lab[2]));
    if (d < bd) {
      bd = d;
      best = c.hand;
    }
  }
  return best;
}

function sameKeys(a: Int32Array, b: Int32Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function shiftCalibration(c: Calibration, shift: number): Calibration {
  if (!shift) return c;
  return { ...c, lowest: c.lowest + shift, highest: c.highest + shift, keys: c.keys.map((k) => ({ ...k, midi: k.midi + shift })), notes: [...c.notes, `pitches shifted by ${shift}`] };
}

function emptyCalibration(): Calibration {
  return {
    frameWidth: 0,
    frameHeight: 0,
    keyboard: { x: 0, y: 0, w: 0, h: 0 },
    hitY: 0,
    blackBottomY: 0,
    waterfall: { x: 0, y: 0, w: 0, h: 0 },
    lowest: 0,
    highest: 0,
    whiteWidth: 0,
    keys: [],
    confidence: 0,
    rangeConfidence: 0,
    source: 'auto',
    notes: ['no keyboard found'],
  };
}

export function createVisionSession(config?: Partial<VisionConfig>, opts?: SessionOptions): VisionSession {
  return new Session({ ...DEFAULT_VISION_CONFIG, ...config }, opts);
}

export const createSession: CreateSession = createVisionSession;
