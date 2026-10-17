import type { Calibration, DetectOptions, KeyGeom } from '../keyboard.ts';
import { detectKeyboard, medianImage } from '../keyboard.ts';
import type { FrameView, RgbaImage } from '../../frame.ts';
import { toRgba } from '../../frame.ts';

export const MIN_CONFIDENCE = 0.6;

export function detectFactor(width: number): number {
  return Math.max(1, Math.floor(width / 960));
}

export function frameSize(view: FrameView): [number, number] {
  return [view.frameWidth ?? view.width, view.frameHeight ?? view.height];
}

export function scaleCalibration(c: Calibration, sx: number, sy: number, frameWidth: number, frameHeight: number): Calibration {
  const r = (q: { x: number; y: number; w: number; h: number }) => ({ x: q.x * sx, y: q.y * sy, w: q.w * sx, h: q.h * sy });
  const keys: KeyGeom[] = c.keys.map((k) => ({
    midi: k.midi,
    black: k.black,
    x0: k.x0 * sx,
    x1: k.x1 * sx,
    roi: r(k.roi),
    lane: { x0: k.lane.x0 * sx, x1: k.lane.x1 * sx },
  }));
  return {
    ...c,
    frameWidth,
    frameHeight,
    keyboard: r(c.keyboard),
    hitY: c.hitY * sy,
    blackBottomY: c.blackBottomY * sy,
    waterfall: r(c.waterfall),
    whiteWidth: c.whiteWidth * sx,
    keys,
    notes: [...c.notes],
  };
}

export function fitCalibration(c: Calibration, width: number, height: number): Calibration | null {
  if (c.frameWidth === width && c.frameHeight === height) return c;
  const sx = width / c.frameWidth;
  const sy = height / c.frameHeight;
  if (Math.abs(sx / sy - 1) > 0.01) return null;
  return scaleCalibration(c, sx, sy, width, height);
}

export function fixWaterfall(c: Calibration): Calibration {
  if (c.waterfall.h >= 0.3 * c.hitY) return c;
  return {
    ...c,
    waterfall: { x: c.keyboard.x, y: 0, w: c.keyboard.w, h: c.hitY },
    notes: [...c.notes, `waterfall top ${c.waterfall.y.toFixed(0)} rejected (only ${c.waterfall.h.toFixed(0)} px tall); using the whole frame above the keys`],
  };
}

export function sameGeometry(a: Calibration, b: Calibration, tolPx: number): boolean {
  return (
    a.frameWidth === b.frameWidth &&
    a.frameHeight === b.frameHeight &&
    a.lowest === b.lowest &&
    a.highest === b.highest &&
    Math.abs(a.hitY - b.hitY) <= tolPx &&
    Math.abs(a.whiteWidth / b.whiteWidth - 1) <= 0.004 &&
    Math.abs(a.keyboard.x - b.keyboard.x) <= tolPx &&
    Math.abs(a.waterfall.y - b.waterfall.y) <= 4 * tolPx
  );
}

export interface CalibratorOptions {
  frames: number;
  seconds: number;
  lowest?: number;
}

export class Calibrator {
  private readonly opts: CalibratorOptions;
  private samples: RgbaImage[] = [];
  private times: number[] = [];
  private nextT = -Infinity;
  private width = 0;
  private height = 0;
  private factor = 1;
  provisional: Calibration | null = null;
  done = false;
  lastReason = '';

  constructor(opts: CalibratorOptions) {
    this.opts = opts;
  }

  get interval(): number {
    return this.opts.seconds / Math.max(1, this.opts.frames - 1);
  }

  reset(): void {
    this.samples = [];
    this.times = [];
    this.nextT = -Infinity;
    this.provisional = null;
    this.done = false;
  }

  wantsSample(t: number): boolean {
    return !this.done && t >= this.nextT;
  }

  median(): { image: RgbaImage; factor: number } | null {
    if (!this.samples.length) return null;
    return { image: medianImage(this.samples), factor: this.factor };
  }

  add(view: FrameView, t: number): { calibration: Calibration; final: boolean } | null {
    const [w, h] = frameSize(view);
    if (view.originX !== 0 || view.originY !== 0 || view.width < w || view.height < h) return null;
    if (w !== this.width || h !== this.height) {
      this.reset();
      this.width = w;
      this.height = h;
      this.factor = detectFactor(w);
    }
    this.nextT = t + this.interval;
    this.samples.push(toRgba(view, this.factor));
    this.times.push(t);
    if (this.samples.length > this.opts.frames) {
      this.samples.shift();
      this.times.shift();
    }
    const span = this.times[this.times.length - 1] - this.times[0];
    const full = this.samples.length >= this.opts.frames && span >= this.opts.seconds - 1e-6;
    if (this.provisional && !full) return null;
    const cal = this.detect();
    if (!cal) {
      if (full && this.provisional) this.done = true;
      return null;
    }
    if (full) {
      this.done = true;
      return { calibration: cal, final: true };
    }
    this.provisional = cal;
    return { calibration: cal, final: false };
  }

  private detect(): Calibration | null {
    const opts: DetectOptions = {};
    if (this.opts.lowest !== undefined) opts.lowest = this.opts.lowest;
    const r = detectKeyboard(this.samples, opts);
    if (!r.ok) {
      this.lastReason = r.reason;
      return null;
    }
    if (r.calibration.confidence < MIN_CONFIDENCE) {
      this.lastReason = `confidence ${r.calibration.confidence.toFixed(2)}`;
      return null;
    }
    const f = this.factor;
    const c = f === 1 ? { ...r.calibration, frameWidth: this.width, frameHeight: this.height } : scaleCalibration(r.calibration, f, f, this.width, this.height);
    return fixWaterfall(c);
  }
}
