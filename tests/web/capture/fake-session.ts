import type { AnalysisSession, Calibration, DetectedNote, LiveNote, LiveState, SessionPhase, VisionConfig, VisionResult } from '../../../src/core/contracts.ts';
import { meanRgb } from '../../../src/core/frame.ts';
import type { FrameView, Rect } from '../../../src/core/frame.ts';

export interface FakeSessionOptions {
  rect?: (w: number, h: number, i: number) => Rect | null;
  wants?: (t: number, i: number) => boolean;
  calibrateAt?: number;
  throwAt?: (i: number) => boolean;
  phase?: (i: number) => SessionPhase | undefined;
  onPush?: (i: number) => void;
  probes?: Rect[];
  probeEvery?: number;
  maxTimes?: number;
  liveNotes?: (i: number) => LiveNote[] | null;
}

export interface FakeLog {
  sessions: number;
  configs: Partial<VisionConfig>[];
  pushes: number;
  wantsCalls: number;
  times: number[];
  formats: Record<string, number>;
  frameSizes: Record<string, number>;
  matrices: Record<string, number>;
  whole: number;
  cropped: number;
  misaligned: number;
  uncovered: number;
  overgrown: number;
  outOfFrame: number;
  badPlanes: number;
  probes: { t: number; rgb: number[][] }[];
  finished: number;
}

export function emptyLog(): FakeLog {
  return {
    sessions: 0,
    configs: [],
    pushes: 0,
    wantsCalls: 0,
    times: [],
    formats: {},
    frameSizes: {},
    matrices: {},
    whole: 0,
    cropped: 0,
    misaligned: 0,
    uncovered: 0,
    overgrown: 0,
    outOfFrame: 0,
    badPlanes: 0,
    probes: [],
    finished: 0,
  };
}

export function fakeCalibration(w: number, h: number, source: 'auto' | 'manual' = 'auto'): Calibration {
  const hitY = Math.round(h * 0.8);
  return {
    frameWidth: w,
    frameHeight: h,
    keyboard: { x: 0, y: hitY, w, h: h - hitY },
    hitY,
    blackBottomY: Math.round(h * 0.9),
    waterfall: { x: 0, y: 0, w, h: hitY },
    lowest: 21,
    highest: 108,
    whiteWidth: w / 52,
    keys: [],
    confidence: 1,
    rangeConfidence: 1,
    source,
    notes: [],
  };
}

export const FAKE_NOTES: DetectedNote[] = [55, 60, 64, 120].map((pitch, i) => ({
  pitch,
  onset: i * 0.5,
  offset: i * 0.5 + 0.4,
  onsetSigma: 0.003,
  offsetSigma: 0.005,
  hand: pitch < 60 ? 'L' : 'R',
  handConfidence: 0.9,
  cluster: pitch < 60 ? 0 : 1,
  confidence: 0.95,
  velocity: null,
  evidence: { bar: true, keys: true, audio: false },
  flags: [],
}));

function bump(o: Record<string, number>, k: string): void {
  o[k] = (o[k] ?? 0) + 1;
}

function planesOk(v: FrameView): boolean {
  const need = (i: number, rows: number, bytes: number) => {
    const p = v.planes[i];
    return p !== undefined && p.offset + p.stride * (rows - 1) + bytes <= p.data.byteLength;
  };
  const cw = (v.width + 1) >> 1;
  const ch = (v.height + 1) >> 1;
  if (v.format === 'I420') return need(0, v.height, v.width) && need(1, ch, cw) && need(2, ch, cw);
  if (v.format === 'NV12') return need(0, v.height, v.width) && need(1, ch, 2 * cw);
  return need(0, v.height, 4 * v.width);
}

export function createFakeSession(config: Partial<VisionConfig>, opts: FakeSessionOptions = {}, log: FakeLog = emptyLog()): AnalysisSession {
  log.sessions++;
  log.configs.push(config);
  const fullConfig: VisionConfig = { calibrationFrames: 15, calibrationSeconds: 3, learnSeconds: 8, maxSeconds: 1800, playbackRate: 1, ...config };
  let request: Rect | null = null;
  let cal: Calibration | null = null;
  let calSize = '';
  let i = 0;
  let firstT = NaN;
  let lastT = NaN;
  const maxTimes = opts.maxTimes ?? 100000;

  return {
    config: fullConfig,
    wants(t) {
      const k = log.wantsCalls++;
      return opts.wants ? opts.wants(t, k) : true;
    },
    wantedRect(w, h) {
      request = opts.rect ? opts.rect(w, h, i) : null;
      return request;
    },
    push(view, t): LiveState {
      const n = i++;
      opts.onPush?.(n);
      if (opts.throwAt?.(n)) throw new Error(`fake push failure at ${n}`);
      log.pushes++;
      if (Number.isNaN(firstT)) firstT = t;
      lastT = t;
      if (log.times.length < maxTimes) log.times.push(t);
      const fw = view.frameWidth ?? view.width;
      const fh = view.frameHeight ?? view.height;
      bump(log.formats, view.format);
      bump(log.frameSizes, `${fw}x${fh}`);
      bump(log.matrices, `${view.matrix}/${view.fullRange ? 'full' : 'limited'}`);
      if (view.width >= fw && view.height >= fh) log.whole++;
      else log.cropped++;
      if ((view.format === 'I420' || view.format === 'NV12') && (view.originX % 2 || view.originY % 2)) log.misaligned++;
      if (view.originX < 0 || view.originY < 0 || view.originX + view.width > fw || view.originY + view.height > fh) log.outOfFrame++;
      if (request) {
        const a = Math.max(0, Math.floor(request.x));
        const b = Math.max(0, Math.floor(request.y));
        const c = Math.min(fw, Math.ceil(request.x + request.w));
        const d = Math.min(fh, Math.ceil(request.y + request.h));
        if (view.originX > a || view.originY > b || view.originX + view.width < c || view.originY + view.height < d) log.uncovered++;
        if (view.originX < a - 1 || view.originY < b - 1 || view.originX + view.width > c + 1 || view.originY + view.height > d + 1) log.overgrown++;
      }
      if (!planesOk(view)) log.badPlanes++;
      if (opts.probes && opts.probeEvery && n % opts.probeEvery === 0) {
        log.probes.push({
          t,
          rgb: opts.probes.map((p) => {
            const out = [0, 0, 0];
            return meanRgb(view, p.x, p.y, p.x + p.w, p.y + p.h, out) ? out : [];
          }),
        });
      }
      const calibrated = n >= (opts.calibrateAt ?? Infinity);
      let recalibrated = false;
      if (calibrated && calSize !== `${fw}x${fh}`) {
        recalibrated = calSize !== '';
        calSize = `${fw}x${fh}`;
        cal = config.calibration ?? fakeCalibration(fw, fh);
      }
      const phase: SessionPhase = opts.phase?.(n) ?? (calibrated ? 'tracking' : 'calibrating');
      return {
        phase,
        t,
        videoTime: t - firstT,
        lit: new Uint8Array(cal ? 88 : 0),
        frames: log.pushes,
        fps: 0,
        speed: 0,
        calibration: cal,
        recalibrated,
        warnings: [],
      };
    },
    calibration: () => cal,
    memoryBytes: () => 0,
    ...(opts.liveNotes ? { liveNotes: () => opts.liveNotes?.(i) ?? null } : {}),
    finishAsync(): Promise<VisionResult> {
      return Promise.resolve(this.finish());
    },
    finish(): VisionResult {
      log.finished++;
      const dts = log.times.slice(1).map((t, k) => t - log.times[k]).sort((a, b) => a - b);
      return {
        notes: FAKE_NOTES,
        clusters: [],
        colorScheme: 'hands',
        speed: 0,
        speedVaries: false,
        direction: 1,
        timeline: {
          frames: log.pushes,
          uniqueFrames: log.pushes,
          seconds: Number.isNaN(firstT) ? 0 : lastT - firstT,
          pausedSeconds: 0,
          seeks: 0,
          awaySeconds: 0,
          medianFps: dts.length ? 1 / dts[dts.length >> 1] : 0,
        },
        calibration: cal ?? fakeCalibration(1, 1),
        warnings: [],
      };
    },
  };
}
