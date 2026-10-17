import type { FrameView, Plane, Rect } from '../../src/core/frame.ts';
import type { DecodedFrame, VideoInfo } from './ffmpeg.ts';

export type ColorInfo = Pick<VideoInfo, 'matrix' | 'fullRange'>;

export function frameView(f: DecodedFrame, color: ColorInfo): FrameView {
  const { width: w, height: h, data } = f;
  if ((f.format ?? 'rgba') === 'rgba') {
    return { format: 'RGBA', width: w, height: h, originX: 0, originY: 0, planes: [{ data, offset: 0, stride: w * 4 }] };
  }
  const cw = (w + 1) >> 1;
  const ch = (h + 1) >> 1;
  return {
    format: 'I420',
    width: w,
    height: h,
    originX: 0,
    originY: 0,
    frameWidth: w,
    frameHeight: h,
    planes: [
      { data, offset: 0, stride: w },
      { data, offset: w * h, stride: cw },
      { data, offset: w * h + cw * ch, stride: cw },
    ],
    matrix: color.matrix,
    fullRange: color.fullRange,
  };
}

export function alignRect(r: Rect, frameWidth: number, frameHeight: number, align = 2): Rect | null {
  const x0 = Math.max(0, Math.floor(r.x / align) * align);
  const y0 = Math.max(0, Math.floor(r.y / align) * align);
  const x1 = Math.min(frameWidth, Math.ceil((r.x + r.w) / align) * align);
  const y1 = Math.min(frameHeight, Math.ceil((r.y + r.h) / align) * align);
  if (!(x1 > x0 && y1 > y0)) return null;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

function copyPlane(p: Plane, x: number, y: number, rowBytes: number, rows: number, out: Uint8Array, at: number): void {
  const s0 = p.offset + y * p.stride + x;
  if (rowBytes === p.stride) {
    out.set(p.data.subarray(s0, s0 + rowBytes * rows), at);
    return;
  }
  for (let r = 0; r < rows; r++) out.set(p.data.subarray(s0 + r * p.stride, s0 + r * p.stride + rowBytes), at + r * rowBytes);
}

export function copyRect(view: FrameView, r: Rect): FrameView {
  const fw = view.frameWidth ?? view.width;
  const fh = view.frameHeight ?? view.height;
  if (view.originX !== 0 || view.originY !== 0 || view.width !== fw || view.height !== fh) throw new Error('copyRect needs a whole-frame view');
  const { x, y, w, h } = r;
  if (view.format === 'I420') {
    if (x % 2 || y % 2) throw new Error('I420 rect must start on even pixels');
    const cw = (w + 1) >> 1;
    const ch = (h + 1) >> 1;
    const out = new Uint8Array(w * h + 2 * cw * ch);
    const [Y, U, V] = view.planes;
    const cx = x >> 1;
    const cy = y >> 1;
    copyPlane(Y, x, y, w, h, out, 0);
    copyPlane(U, cx, cy, cw, ch, out, w * h);
    copyPlane(V, cx, cy, cw, ch, out, w * h + cw * ch);
    return {
      ...view,
      width: w,
      height: h,
      originX: x,
      originY: y,
      frameWidth: fw,
      frameHeight: fh,
      planes: [
        { data: out, offset: 0, stride: w },
        { data: out, offset: w * h, stride: cw },
        { data: out, offset: w * h + cw * ch, stride: cw },
      ],
    };
  }
  if (view.format === 'NV12') throw new Error('NV12 rect copy not supported');
  const out = new Uint8Array(w * h * 4);
  copyPlane(view.planes[0], x * 4, y, w * 4, h, out, 0);
  return { ...view, width: w, height: h, originX: x, originY: y, frameWidth: fw, frameHeight: fh, planes: [{ data: out, offset: 0, stride: w * 4 }] };
}
