import type { Calibration, DetectOptions, KeyGeom } from '../keyboard.ts';
import { detectKeyboard, medianImage } from '../keyboard.ts';
import type { FrameView, RgbaImage } from '../../frame.ts';
import { toRgba, yuvToRgb } from '../../frame.ts';

export const MIN_CONFIDENCE = 0.6;
const SEARCH_FRAMES = 3;
const FULL_EVERY = 5;
// below about 14 px detectKeyboard loses the end keys
const MIN_WHITE_PX = 16;

// rounded down, 3 at 2560 misread small players in a tab capture
export function detectFactor(width: number): number {
  return Math.max(1, Math.floor(width / 960));
}

// toRgba gives the same means but takes 90 ms for 2560x1440
export function downscale(view: FrameView, f: number): RgbaImage {
  if ((view.format !== 'I420' && view.format !== 'NV12') || view.originX !== 0 || view.originY !== 0) return toRgba(view, f);
  const w = Math.max(1, Math.floor(view.width / f));
  const h = Math.max(1, Math.floor(view.height / f));
  const out = new Uint8Array(w * h * 4);
  const Yp = view.planes[0];
  const Yd = Yp.data;
  const nv12 = view.format === 'NV12';
  const Up = view.planes[1];
  const Vp = nv12 ? Up : view.planes[2];
  const ys = new Float64Array(w);
  const us = new Float64Array(w);
  const vs = new Float64Array(w);
  const cx0 = Int32Array.from({ length: w }, (_, x) => (x * f) >> 1);
  const cx1 = Int32Array.from({ length: w }, (_, x) => (x * f + f + 1) >> 1);
  const inv = 1 / (f * f);
  const px = [0, 0, 0];
  for (let oy = 0; oy < h; oy++) {
    const y0 = oy * f;
    ys.fill(0);
    for (let y = y0; y < y0 + f; y++) {
      const row = Yp.offset + y * Yp.stride;
      for (let ox = 0, x = row; ox < w; ox++) {
        let s = 0;
        for (const e = x + f; x < e; x++) s += Yd[x];
        ys[ox] += s;
      }
    }
    const cy0 = y0 >> 1;
    const cy1 = (y0 + f + 1) >> 1;
    us.fill(0);
    vs.fill(0);
    for (let cy = cy0; cy < cy1; cy++) {
      const ur = Up.offset + cy * Up.stride;
      const vr = Vp.offset + cy * Vp.stride;
      for (let ox = 0; ox < w; ox++) {
        let su = 0;
        let sv = 0;
        if (nv12) {
          for (let cx = cx0[ox]; cx < cx1[ox]; cx++) {
            su += Up.data[ur + 2 * cx];
            sv += Up.data[ur + 2 * cx + 1];
          }
        } else {
          for (let cx = cx0[ox]; cx < cx1[ox]; cx++) {
            su += Up.data[ur + cx];
            sv += Vp.data[vr + cx];
          }
        }
        us[ox] += su;
        vs[ox] += sv;
      }
    }
    for (let ox = 0; ox < w; ox++) {
      const m = (cy1 - cy0) * (cx1[ox] - cx0[ox]);
      yuvToRgb(ys[ox] * inv, us[ox] / m, vs[ox] / m, view.matrix, view.fullRange, px);
      const o = (oy * w + ox) * 4;
      out[o] = px[0] + 0.5;
      out[o + 1] = px[1] + 0.5;
      out[o + 2] = px[2] + 0.5;
      out[o + 3] = 255;
    }
  }
  return { width: w, height: h, data: out };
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

// detectKeyboard can take the hit line's glow for the top of the video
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
  private searches = 0;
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
    this.searches = 0;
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
    this.samples.push(downscale(view, this.factor));
    this.times.push(t);
    if (this.samples.length > this.opts.frames) {
      this.samples.shift();
      this.times.shift();
    }
    const span = this.times[this.times.length - 1] - this.times[0];
    const full = this.samples.length >= this.opts.frames && span >= this.opts.seconds - 1e-6;
    if (this.provisional && !full) return null;
    let use = this.samples;
    if (!this.provisional && (!full || ++this.searches % FULL_EVERY !== 0)) use = this.samples.slice(-SEARCH_FRAMES);
    const cal = this.detect(use);
    if (!cal) {
      if (full && this.provisional) this.done = true;
      return null;
    }
    const fine = Math.max(1, Math.floor(cal.whiteWidth / MIN_WHITE_PX));
    if (fine < this.factor) {
      this.lastReason = `keys ${(cal.whiteWidth / this.factor).toFixed(1)} px wide at 1/${this.factor} scale; detecting at 1/${fine}`;
      this.factor = fine;
      this.samples = [];
      this.times = [];
      return null;
    }
    if (use === this.samples) {
      this.done = true;
      return { calibration: cal, final: true };
    }
    // frames from before the keyboard showed up would spoil the median
    this.samples = use;
    this.times = this.times.slice(-use.length);
    this.provisional = cal;
    return { calibration: cal, final: false };
  }

  private detect(samples: RgbaImage[]): Calibration | null {
    const opts: DetectOptions = {};
    if (this.opts.lowest !== undefined) opts.lowest = this.opts.lowest;
    const r = detectKeyboard(samples, opts);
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
