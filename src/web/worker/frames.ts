import { toRgba } from '../../core/frame.ts';
import type { FrameView, PixelFormat, Plane, Rect } from '../../core/frame.ts';

export interface FrameRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface FrameLike {
  readonly format: VideoPixelFormat | null;
  readonly codedWidth: number;
  readonly codedHeight: number;
  readonly visibleRect: FrameRect | null;
  readonly colorSpace: { readonly matrix: string | null; readonly fullRange: boolean | null };
  readonly timestamp: number;
  allocationSize(options?: VideoFrameCopyToOptions): number;
  copyTo(destination: AllowSharedBufferSource, options?: VideoFrameCopyToOptions): Promise<PlaneLayout[]>;
  close(): void;
}

export interface TimedFrame {
  frame: FrameLike;
  t: number;
}

export interface FrameSourceInfo {
  duration: number | null;
  start: number;
  width: number;
  height: number;
  codec: string | null;
  rotation: number;
  yuv: Yuv;
  decoder: string;
}

export interface FrameSource {
  info: FrameSourceInfo;
  frames(opts: { end?: number; signal?: AbortSignal }): AsyncIterable<TimedFrame>;
  close(): void;
}

export interface Yuv {
  matrix: 'bt601' | 'bt709';
  fullRange: boolean;
}

export interface CopyPlan {
  options: VideoFrameCopyToOptions;
  rect: Rect;
  format: PixelFormat;
  frameWidth: number;
  frameHeight: number;
  yuv: Yuv;
}

function nativeFormat(f: VideoPixelFormat | null): PixelFormat | null {
  switch (f) {
    case 'I420':
    case 'I420A':
      return 'I420';
    case 'NV12':
    case 'RGBA':
    case 'RGBX':
    case 'BGRA':
    case 'BGRX':
      return f;
    default:
      return null;
  }
}

function matrixOf(m: string | null): Yuv['matrix'] | null {
  if (m === 'bt709') return 'bt709';
  if (m === 'bt470bg' || m === 'smpte170m') return 'bt601';
  return null;
}

export function visibleRect(f: FrameLike): FrameRect {
  return f.visibleRect ?? { x: 0, y: 0, width: f.codedWidth, height: f.codedHeight };
}

export function yuvOf(cs: FrameLike['colorSpace'], fallback: Yuv): Yuv {
  return { matrix: matrixOf(cs.matrix) ?? fallback.matrix, fullRange: cs.fullRange ?? fallback.fullRange };
}

// grown to even coordinates, copyTo rejects 4:2:0 rects with odd origins
export function planCopy(f: FrameLike, want: Rect | null, fallback: Yuv): CopyPlan {
  const vr = visibleRect(f);
  const native = nativeFormat(f.format);
  const yuvNative = native === 'I420' || native === 'NV12';
  // frame.ts only knows bt601 and bt709, Chrome converts the rest
  const convert = native === null || (yuvNative && f.colorSpace.matrix !== null && matrixOf(f.colorSpace.matrix) === null);
  let x0 = 0;
  let y0 = 0;
  let x1 = vr.width;
  let y1 = vr.height;
  if (want) {
    const a = Math.max(0, Math.floor(want.x));
    const b = Math.max(0, Math.floor(want.y));
    const c = Math.min(vr.width, Math.ceil(want.x + want.w));
    const d = Math.min(vr.height, Math.ceil(want.y + want.h));
    if (c > a && d > b) {
      x0 = a;
      y0 = b;
      x1 = c;
      y1 = d;
    }
  }
  let cx0 = vr.x + x0;
  let cy0 = vr.y + y0;
  let cx1 = vr.x + x1;
  let cy1 = vr.y + y1;
  if (!native || yuvNative) {
    cx0 -= cx0 & 1;
    cy0 -= cy0 & 1;
    cx1 = Math.min(f.codedWidth, cx1 + (cx1 & 1));
    cy1 = Math.min(f.codedHeight, cy1 + (cy1 & 1));
  }
  const rect = { x: cx0 - vr.x, y: cy0 - vr.y, w: cx1 - cx0, h: cy1 - cy0 };
  const options: VideoFrameCopyToOptions = { rect: { x: cx0, y: cy0, width: rect.w, height: rect.h } };
  if (convert) options.format = 'RGBX';
  return {
    options,
    rect,
    format: convert ? 'RGBX' : (native as PixelFormat),
    frameWidth: vr.width,
    frameHeight: vr.height,
    yuv: yuvOf(f.colorSpace, fallback),
  };
}

export function isWholeFrame(plan: CopyPlan): boolean {
  return plan.rect.x <= 0 && plan.rect.y <= 0 && plan.rect.x + plan.rect.w >= plan.frameWidth && plan.rect.y + plan.rect.h >= plan.frameHeight;
}

export function planCovers(plan: CopyPlan, want: Rect | null): boolean {
  if (!want) return isWholeFrame(plan);
  const r = plan.rect;
  const a = Math.max(0, Math.floor(want.x));
  const b = Math.max(0, Math.floor(want.y));
  const c = Math.min(plan.frameWidth, Math.ceil(want.x + want.w));
  const d = Math.min(plan.frameHeight, Math.ceil(want.y + want.h));
  if (!(c > a && d > b)) return isWholeFrame(plan);
  return r.x <= a && r.y <= b && r.x + r.w >= c && r.y + r.h >= d;
}

export function frameViewOf(plan: CopyPlan, data: Uint8Array, layout: PlaneLayout[]): FrameView {
  const n = plan.format === 'I420' ? 3 : plan.format === 'NV12' ? 2 : 1;
  if (layout.length < n) throw new Error(`copyTo returned ${layout.length} planes for ${plan.format}`);
  const planes: Plane[] = [];
  for (let i = 0; i < n; i++) planes.push({ data, offset: layout[i].offset, stride: layout[i].stride });
  return {
    format: plan.format,
    width: plan.rect.w,
    height: plan.rect.h,
    originX: plan.rect.x,
    originY: plan.rect.y,
    frameWidth: plan.frameWidth,
    frameHeight: plan.frameHeight,
    planes,
    matrix: plan.yuv.matrix,
    fullRange: plan.yuv.fullRange,
  };
}

export interface Preview {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export function previewOf(view: FrameView, maxWidth: number): Preview {
  const factor = Math.max(1, Math.ceil(view.width / maxWidth));
  const img = toRgba(view, factor);
  return { width: img.width, height: img.height, data: new Uint8ClampedArray(img.data.buffer, img.data.byteOffset, img.data.byteLength) };
}

// reused, so a FrameView is only valid until the next frame
export class Scratch {
  private buf = new Uint8Array(0);

  take(n: number): Uint8Array {
    if (this.buf.byteLength < n) this.buf = new Uint8Array(Math.ceil(n * 1.25));
    return this.buf.subarray(0, n);
  }

  get capacity(): number {
    return this.buf.byteLength;
  }
}
