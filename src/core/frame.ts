export type PixelFormat = 'I420' | 'NV12' | 'RGBA' | 'RGBX' | 'BGRA' | 'BGRX';

export interface Plane {
  data: Uint8Array;
  offset: number;
  stride: number;
}

// sampling coordinates are source-frame pixels, also in a crop
export interface FrameView {
  format: PixelFormat;
  width: number;
  height: number;
  originX: number;
  originY: number;
  frameWidth?: number;
  frameHeight?: number;
  planes: Plane[];
  matrix?: 'bt601' | 'bt709';
  fullRange?: boolean;
}

export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8Array | Uint8ClampedArray;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function rgbaView(img: RgbaImage, originX = 0, originY = 0): FrameView {
  const data = img.data instanceof Uint8Array ? img.data : new Uint8Array(img.data.buffer, img.data.byteOffset, img.data.byteLength);
  return { format: 'RGBA', width: img.width, height: img.height, originX, originY, planes: [{ data, offset: 0, stride: img.width * 4 }] };
}

function packedOrder(format: PixelFormat): [number, number, number] {
  return format === 'BGRA' || format === 'BGRX' ? [2, 1, 0] : [0, 1, 2];
}

export function yuvToRgb(y: number, u: number, v: number, matrix: 'bt601' | 'bt709' = 'bt709', fullRange = false, out: number[] = [0, 0, 0]): number[] {
  let yy: number, cb: number, cr: number;
  if (fullRange) {
    yy = y;
    cb = u - 128;
    cr = v - 128;
  } else {
    yy = (y - 16) * (255 / 219);
    cb = (u - 128) * (255 / 224);
    cr = (v - 128) * (255 / 224);
  }
  if (matrix === 'bt601') {
    out[0] = yy + 1.402 * cr;
    out[1] = yy - 0.344136 * cb - 0.714136 * cr;
    out[2] = yy + 1.772 * cb;
  } else {
    out[0] = yy + 1.5748 * cr;
    out[1] = yy - 0.187324 * cb - 0.468124 * cr;
    out[2] = yy + 1.8556 * cb;
  }
  out[0] = out[0] < 0 ? 0 : out[0] > 255 ? 255 : out[0];
  out[1] = out[1] < 0 ? 0 : out[1] > 255 ? 255 : out[1];
  out[2] = out[2] < 0 ? 0 : out[2] > 255 ? 255 : out[2];
  return out;
}

function clampRect(view: FrameView, x0: number, y0: number, x1: number, y1: number): [number, number, number, number] | null {
  let a = Math.floor(x0 - view.originX);
  let b = Math.floor(y0 - view.originY);
  let c = Math.ceil(x1 - view.originX);
  let d = Math.ceil(y1 - view.originY);
  if (a < 0) a = 0;
  if (b < 0) b = 0;
  if (c > view.width) c = view.width;
  if (d > view.height) d = view.height;
  if (c <= a || d <= b) return null;
  return [a, b, c, d];
}

// averaged in YUV, the conversion is affine
export function meanRgb(view: FrameView, x0: number, y0: number, x1: number, y1: number, out: number[]): boolean {
  const r = clampRect(view, x0, y0, x1, y1);
  if (!r) return false;
  const [a, b, c, d] = r;
  const fmt = view.format;
  if (fmt === 'I420' || fmt === 'NV12') {
    const Y = view.planes[0];
    let sy = 0;
    for (let y = b; y < d; y++) {
      let i = Y.offset + y * Y.stride + a;
      const e = i + (c - a);
      for (; i < e; i++) sy += Y.data[i];
    }
    const n = (c - a) * (d - b);
    const ca = a >> 1;
    const cb = b >> 1;
    const cc = (c + 1) >> 1;
    const cd = (d + 1) >> 1;
    let su = 0;
    let sv = 0;
    if (fmt === 'I420') {
      const U = view.planes[1];
      const V = view.planes[2];
      for (let y = cb; y < cd; y++) {
        let iu = U.offset + y * U.stride + ca;
        let iv = V.offset + y * V.stride + ca;
        for (let x = ca; x < cc; x++) {
          su += U.data[iu++];
          sv += V.data[iv++];
        }
      }
    } else {
      const UV = view.planes[1];
      for (let y = cb; y < cd; y++) {
        let i = UV.offset + y * UV.stride + ca * 2;
        for (let x = ca; x < cc; x++) {
          su += UV.data[i];
          sv += UV.data[i + 1];
          i += 2;
        }
      }
    }
    const m = (cc - ca) * (cd - cb);
    yuvToRgb(sy / n, su / m, sv / m, view.matrix, view.fullRange, out);
    return true;
  }
  const P = view.planes[0];
  const [ri, gi, bi] = packedOrder(fmt);
  let sr = 0;
  let sg = 0;
  let sb = 0;
  for (let y = b; y < d; y++) {
    let i = P.offset + y * P.stride + a * 4;
    for (let x = a; x < c; x++) {
      sr += P.data[i + ri];
      sg += P.data[i + gi];
      sb += P.data[i + bi];
      i += 4;
    }
  }
  const n = (c - a) * (d - b);
  out[0] = sr / n;
  out[1] = sg / n;
  out[2] = sb / n;
  return true;
}

export function toRgba(view: FrameView, factor = 1, rect?: Rect): RgbaImage {
  const sx = rect ? Math.max(0, Math.floor(rect.x - view.originX)) : 0;
  const sy = rect ? Math.max(0, Math.floor(rect.y - view.originY)) : 0;
  const sw = rect ? Math.min(view.width - sx, Math.floor(rect.w)) : view.width;
  const sh = rect ? Math.min(view.height - sy, Math.floor(rect.h)) : view.height;
  const w = Math.max(1, Math.floor(sw / factor));
  const h = Math.max(1, Math.floor(sh / factor));
  const data = new Uint8Array(w * h * 4);
  const px = [0, 0, 0];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const x0 = view.originX + sx + x * factor;
      const y0 = view.originY + sy + y * factor;
      meanRgb(view, x0, y0, x0 + factor, y0 + factor, px);
      const o = (y * w + x) * 4;
      data[o] = px[0] + 0.5;
      data[o + 1] = px[1] + 0.5;
      data[o + 2] = px[2] + 0.5;
      data[o + 3] = 255;
    }
  }
  return { width: w, height: h, data };
}

export function luma(r: number, g: number, b: number): number {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}
