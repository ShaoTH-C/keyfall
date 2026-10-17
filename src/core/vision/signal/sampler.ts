import type { FrameView, RgbaImage } from '../../frame.ts';
import { meanRgb, rgbaView, yuvToRgb } from '../../frame.ts';
import { rgbToOklab } from '../../color.ts';
import type { LanePlan } from './plan.ts';
import { rgbToYcc709, type Matrix } from './ycc.ts';

// cell = key * nBins + bin, U and V are Cb and Cr + 128
export interface LaneFrame {
  Y: Uint8Array;
  U: Uint8Array;
  V: Uint8Array;
}

export function newLaneFrame(plan: LanePlan): LaneFrame {
  const n = plan.nKeys * plan.nBins;
  return { Y: new Uint8Array(n), U: new Uint8Array(n), V: new Uint8Array(n) };
}

export function copyLaneFrame(src: LaneFrame, dst: LaneFrame): void {
  dst.Y.set(src.Y);
  dst.U.set(src.U);
  dst.V.set(src.V);
}

export function viewMatrix(view: FrameView): Matrix {
  return view.format === 'I420' || view.format === 'NV12' ? (view.matrix ?? 'bt709') : 'bt709';
}

export function covers(view: FrameView, x0: number, y0: number, x1: number, y1: number): boolean {
  return view.originX <= x0 && view.originY <= y0 && view.originX + view.width >= x1 && view.originY + view.height >= y1;
}

const little = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

const c8 = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : (v + 0.5) | 0);

interface Cols {
  x0s: Int32Array;
  x1s: Int32Array;
  cx0s: Int32Array;
  cx1s: Int32Array;
  steps: Int32Array;
  ky: Float64Array;
  kc: Float64Array;
}

export class LaneSampler {
  readonly plan: LanePlan;
  private readonly xMin: number;
  private readonly xMax: number;
  private readonly cu: Float64Array;
  private readonly cv: Float64Array;
  private readonly nl: Float64Array;
  private colsKey = '';
  private colsCache: Cols = { x0s: new Int32Array(0), x1s: new Int32Array(0), cx0s: new Int32Array(0), cx1s: new Int32Array(0), steps: new Int32Array(0), ky: new Float64Array(0), kc: new Float64Array(0) };

  constructor(plan: LanePlan) {
    this.plan = plan;
    this.cu = new Float64Array(plan.nKeys);
    this.cv = new Float64Array(plan.nKeys);
    this.nl = new Float64Array(plan.nKeys);
    let a = plan.width;
    let b = 0;
    for (let k = 0; k < plan.nKeys; k++) {
      a = Math.min(a, plan.laneX0[k]);
      b = Math.max(b, plan.laneX1[k]);
    }
    this.xMin = a;
    this.xMax = b;
  }

  sample(view: FrameView, out: LaneFrame, rFrom = 0, rTo = this.plan.nBins): boolean {
    const p = this.plan;
    if (!covers(view, this.xMin, p.hitRow - rTo * p.hb, this.xMax, p.hitRow - rFrom * p.hb)) return false;
    if (view.format === 'I420' || view.format === 'NV12') this.yuv(view, out, rFrom, rTo);
    else this.rgb(view, out, rFrom, rTo);
    return true;
  }

  private yuv(view: FrameView, out: LaneFrame, rFrom: number, rTo: number): void {
    const { nKeys, nBins, hb, hitRow } = this.plan;
    const { x0s, x1s, cx0s, cx1s, steps, ky, kc } = this.cols(view);
    const Yp = view.planes[0];
    const Yd = Yp.data;
    const nv12 = view.format === 'NV12';
    const Up = view.planes[1];
    const Vp = nv12 ? view.planes[1] : view.planes[2];
    const Ud = Up.data;
    const Vd = Vp.data;
    const oy = view.originY;
    const full = !!view.fullRange;
    const yo = full ? 0 : 16;
    const co = full ? 128 : 128 * (255 / 224);
    const cu = this.cu;
    const cv = this.cv;
    const Y = out.Y;
    const U = out.U;
    const V = out.V;
    let lastCy = -1;
    for (let r = rTo - 1; r >= rFrom; r--) {
      const ly = hitRow - 1 - r * hb - oy;
      const row = Yp.offset + ly * Yp.stride;
      const cy = ly >> 1;
      if (cy !== lastCy) {
        lastCy = cy;
        const ur = Up.offset + cy * Up.stride;
        const vr = Vp.offset + cy * Vp.stride;
        for (let k = 0; k < nKeys; k++) {
          let s1 = 0;
          let s2 = 0;
          if (nv12) {
            for (let i = ur + 2 * cx0s[k], e = ur + 2 * cx1s[k]; i < e; i += 2) {
              s1 += Ud[i];
              s2 += Ud[i + 1];
            }
          } else {
            for (let i = ur + cx0s[k], j = vr + cx0s[k], e = ur + cx1s[k]; i < e; i++, j++) {
              s1 += Ud[i];
              s2 += Vd[j];
            }
          }
          cu[k] = s1;
          cv[k] = s2;
        }
      }
      for (let k = 0, c = r; k < nKeys; k++, c += nBins) {
        let s = 0;
        const st = steps[k];
        for (let i = row + x0s[k], e = row + x1s[k]; i < e; i += st) s += Yd[i];
        const y = (s - yo * this.nl[k]) * ky[k];
        const u = cu[k] * kc[k] - co + 128;
        const v = cv[k] * kc[k] - co + 128;
        Y[c] = y < 0 ? 0 : y > 255 ? 255 : (y + 0.5) | 0;
        U[c] = u < 0 ? 0 : u > 255 ? 255 : (u + 0.5) | 0;
        V[c] = v < 0 ? 0 : v > 255 ? 255 : (v + 0.5) | 0;
      }
    }
  }

  private cols(view: FrameView) {
    const ox = view.originX;
    const full = !!view.fullRange;
    const yuv = view.format === 'I420' || view.format === 'NV12';
    const key = `${ox}|${full}|${yuv}`;
    if (key === this.colsKey) return this.colsCache;
    const p = this.plan;
    const n = p.nKeys;
    const x0s = new Int32Array(n);
    const x1s = new Int32Array(n);
    const cx0s = new Int32Array(n);
    const cx1s = new Int32Array(n);
    const steps = new Int32Array(n);
    const ky = new Float64Array(n);
    const kc = new Float64Array(n);
    const ys = yuv && !full ? 255 / 219 : 1;
    const cs = yuv && !full ? 255 / 224 : 1;
    for (let k = 0; k < n; k++) {
      x0s[k] = p.laneX0[k] - ox;
      x1s[k] = p.laneX1[k] - ox;
      steps[k] = p.laneStep[k];
      this.nl[k] = Math.ceil((x1s[k] - x0s[k]) / steps[k]);
      ky[k] = ys / this.nl[k];
      cx0s[k] = x0s[k] >> 1;
      cx1s[k] = (x1s[k] + 1) >> 1;
      kc[k] = cs / (cx1s[k] - cx0s[k]);
    }
    this.colsKey = key;
    this.colsCache = { x0s, x1s, cx0s, cx1s, steps, ky, kc };
    return this.colsCache;
  }

  private rgb(view: FrameView, out: LaneFrame, rFrom: number, rTo: number): void {
    const { nKeys, nBins, hb, hitRow } = this.plan;
    const { x0s, x1s, steps } = this.cols(view);
    const nl = this.nl;
    const P = view.planes[0];
    const d = P.data;
    const bgr = view.format === 'BGRA' || view.format === 'BGRX';
    const oy = view.originY;
    const Y = out.Y;
    const U = out.U;
    const V = out.V;
    const aligned = little && (d.byteOffset + P.offset) % 4 === 0 && P.stride % 4 === 0;
    const w32 = aligned ? new Uint32Array(d.buffer, d.byteOffset + P.offset, (d.byteLength - P.offset) >> 2) : null;
    const stride32 = P.stride >> 2;
    const sr = bgr ? 16 : 0;
    const sb = bgr ? 0 : 16;
    const ri = bgr ? 2 : 0;
    const bi = bgr ? 0 : 2;
    for (let r = rTo - 1; r >= rFrom; r--) {
      const ly = hitRow - 1 - r * hb - oy;
      for (let k = 0, c = r; k < nKeys; k++, c += nBins) {
        const st = steps[k];
        let ra = 0;
        let ga = 0;
        let ba = 0;
        if (w32) {
          const row = ly * stride32;
          for (let i = row + x0s[k], e = row + x1s[k]; i < e; i += st) {
            const px = w32[i];
            ra += (px >>> sr) & 255;
            ga += (px >>> 8) & 255;
            ba += (px >>> sb) & 255;
          }
        } else {
          const row = P.offset + ly * P.stride;
          for (let i = row + x0s[k] * 4, e = row + x1s[k] * 4; i < e; i += 4 * st) {
            ra += d[i + ri];
            ga += d[i + 1];
            ba += d[i + bi];
          }
        }
        const inv = 1 / nl[k];
        const rr = ra * inv;
        const gg = ga * inv;
        const bb = ba * inv;
        const y = 0.2126 * rr + 0.7152 * gg + 0.0722 * bb;
        const u = (bb - y) * 0.538909 + 128;
        const v = (rr - y) * 0.635001 + 128;
        Y[c] = y < 0 ? 0 : y > 255 ? 255 : (y + 0.5) | 0;
        U[c] = u < 0 ? 0 : u > 255 ? 255 : (u + 0.5) | 0;
        V[c] = v < 0 ? 0 : v > 255 ? 255 : (v + 0.5) | 0;
      }
    }
  }
}

export function sampleLanesFromImage(img: RgbaImage, factor: number, plan: LanePlan, out: LaneFrame): void {
  const view = rgbaView(img);
  const px = [0, 0, 0];
  const ycc = [0, 0, 0];
  const { nKeys, nBins, hb, hitRow, laneX0, laneX1 } = plan;
  for (let k = 0; k < nKeys; k++) {
    for (let r = 0; r < nBins; r++) {
      const y1 = hitRow - r * hb;
      const y0 = y1 - hb;
      const c = k * nBins + r;
      if (!meanRgb(view, laneX0[k] / factor, y0 / factor, Math.max(laneX1[k] / factor, laneX0[k] / factor + 1), Math.max(y1 / factor, y0 / factor + 1), px)) continue;
      rgbToYcc709(px[0], px[1], px[2], ycc);
      out.Y[c] = c8(ycc[0]);
      out.U[c] = c8(ycc[1] + 128);
      out.V[c] = c8(ycc[2] + 128);
    }
  }
}

const HB = 64;

export class KeySampler {
  readonly plan: LanePlan;
  private readonly hist = new Int32Array(HB);
  private readonly rowStep: number;

  constructor(plan: LanePlan) {
    this.plan = plan;
    let rows = 0;
    for (let k = 0; k < plan.nKeys; k++) rows = Math.max(rows, plan.roiY1[k] - plan.roiY0[k]);
    this.rowStep = rows > 48 ? 2 : 1;
  }

  sample(view: FrameView, lab: Float32Array): void {
    const p = this.plan;
    const yuv = view.format === 'I420' || view.format === 'NV12';
    const rgb = [0, 0, 0];
    for (let k = 0; k < p.nKeys; k++) {
      const x0 = Math.max(p.roiX0[k], view.originX);
      const x1 = Math.min(p.roiX1[k], view.originX + view.width);
      const y0 = Math.max(p.roiY0[k], view.originY);
      const y1 = Math.min(p.roiY1[k], view.originY + view.height);
      if (x1 <= x0 || y1 <= y0) {
        lab[k * 3] = NaN;
        lab[k * 3 + 1] = NaN;
        lab[k * 3 + 2] = NaN;
        continue;
      }
      if (yuv) this.meanYuv(view, x0, y0, x1, y1, rgb);
      else this.meanRgbTrim(view, x0, y0, x1, y1, rgb);
      rgbToOklab(rgb[0], rgb[1], rgb[2], lab, k * 3);
    }
  }

  private cuts(total: number): [number, number] {
    const h = this.hist;
    const lo = 0.15 * total;
    const hi = 0.95 * total;
    let acc = 0;
    let a = -1;
    let b = HB - 1;
    for (let i = 0; i < HB; i++) {
      acc += h[i];
      if (a < 0 && acc > lo) a = i;
      if (acc >= hi) {
        b = i;
        break;
      }
    }
    if (a < 0) a = 0;
    return [a, Math.max(a, b)];
  }

  private meanYuv(view: FrameView, x0: number, y0: number, x1: number, y1: number, out: number[]): void {
    const Yp = view.planes[0];
    const Yd = Yp.data;
    const nv12 = view.format === 'NV12';
    const Up = view.planes[1];
    const Vp = nv12 ? view.planes[1] : view.planes[2];
    const ox = view.originX;
    const oy = view.originY;
    const step = this.rowStep;
    const h = this.hist;
    h.fill(0);
    let total = 0;
    for (let y = y0; y < y1; y += step) {
      const row = Yp.offset + (y - oy) * Yp.stride - ox;
      for (let x = x0; x < x1; x++) h[Yd[row + x] >> 2]++;
      total += x1 - x0;
    }
    const [a, b] = this.cuts(total);
    let sy = 0;
    let su = 0;
    let sv = 0;
    let n = 0;
    for (let y = y0; y < y1; y += step) {
      const row = Yp.offset + (y - oy) * Yp.stride - ox;
      const cy = (y - oy) >> 1;
      const ur = Up.offset + cy * Up.stride;
      const vr = Vp.offset + cy * Vp.stride;
      for (let x = x0; x < x1; x++) {
        const v = Yd[row + x];
        const bin = v >> 2;
        if (bin < a || bin > b) continue;
        const cx = (x - ox) >> 1;
        sy += v;
        if (nv12) {
          su += Up.data[ur + 2 * cx];
          sv += Up.data[ur + 2 * cx + 1];
        } else {
          su += Up.data[ur + cx];
          sv += Vp.data[vr + cx];
        }
        n++;
      }
    }
    yuvToRgb(sy / n, su / n, sv / n, view.matrix, view.fullRange, out);
  }

  private meanRgbTrim(view: FrameView, x0: number, y0: number, x1: number, y1: number, out: number[]): void {
    const P = view.planes[0];
    const d = P.data;
    const bgr = view.format === 'BGRA' || view.format === 'BGRX';
    const ri = bgr ? 2 : 0;
    const bi = bgr ? 0 : 2;
    const ox = view.originX;
    const oy = view.originY;
    const step = this.rowStep;
    const h = this.hist;
    h.fill(0);
    let total = 0;
    for (let y = y0; y < y1; y += step) {
      const row = P.offset + (y - oy) * P.stride - ox * 4;
      for (let x = x0; x < x1; x++) {
        const i = row + x * 4;
        h[(54 * d[i + ri] + 183 * d[i + 1] + 19 * d[i + bi]) >> 10]++;
      }
      total += x1 - x0;
    }
    const [a, b] = this.cuts(total);
    let sr = 0;
    let sg = 0;
    let sb = 0;
    let n = 0;
    for (let y = y0; y < y1; y += step) {
      const row = P.offset + (y - oy) * P.stride - ox * 4;
      for (let x = x0; x < x1; x++) {
        const i = row + x * 4;
        const bin = (54 * d[i + ri] + 183 * d[i + 1] + 19 * d[i + bi]) >> 10;
        if (bin < a || bin > b) continue;
        sr += d[i + ri];
        sg += d[i + 1];
        sb += d[i + bi];
        n++;
      }
    }
    out[0] = sr / n;
    out[1] = sg / n;
    out[2] = sb / n;
  }
}
