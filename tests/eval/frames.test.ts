import { describe, expect, it } from 'vitest';
import { meanRgb, rgbaView } from '../../src/core/frame.ts';
import { alignRect, copyRect, frameView } from '../../tools/eval/frames.ts';
import { blocks, rgbaToI420 } from './helpers.ts';

const W = 37;
const H = 22;
const colour = (bx: number, by: number): [number, number, number] => [(bx * 53 + 40) % 256, (by * 97 + 20) % 256, ((bx + by) * 31 + 90) % 256];

describe('alignRect', () => {
  it('grows to even pixels and clips to the frame', () => {
    expect(alignRect({ x: 3.4, y: 5, w: 10, h: 4.2 }, W, H)).toEqual({ x: 2, y: 4, w: 12, h: 6 });
    expect(alignRect({ x: 30, y: 20, w: 50, h: 50 }, W, H)).toEqual({ x: 30, y: 20, w: 7, h: 2 });
    expect(alignRect({ x: 40, y: 0, w: 5, h: 5 }, W, H)).toBeNull();
  });
});

describe('frame views over decoded I420', () => {
  const rgba = blocks(W, H, 4, colour);
  const i420 = rgbaToI420(rgba, W, H, 'bt601');
  const full = frameView({ index: 0, t: 0, width: W, height: H, format: 'i420', data: i420 }, { matrix: 'bt601', fullRange: false });
  const ref = rgbaView({ width: W, height: H, data: rgba });

  it('reads block colours back through the YUV planes', () => {
    const a = [0, 0, 0];
    const b = [0, 0, 0];
    for (const [bx, by] of [[0, 0], [3, 2], [8, 4]]) {
      expect(meanRgb(full, bx * 4, by * 4, bx * 4 + 2, by * 4 + 2, a)).toBe(true);
      meanRgb(ref, bx * 4, by * 4, bx * 4 + 2, by * 4 + 2, b);
      for (let k = 0; k < 3; k++) expect(Math.abs(a[k] - b[k])).toBeLessThan(3);
    }
  });

  it('a rect copy samples exactly like the whole frame, in source coordinates', () => {
    const r = alignRect({ x: 5, y: 3, w: 31, h: 18 }, W, H);
    if (!r) throw new Error('empty rect');
    const crop = copyRect(full, r);
    expect(crop.originX).toBe(4);
    expect(crop.originY).toBe(2);
    expect(crop.frameWidth).toBe(W);
    expect(crop.frameHeight).toBe(H);
    expect(crop.planes[0].data.byteLength).toBe(r.w * r.h + 2 * Math.ceil(r.w / 2) * Math.ceil(r.h / 2));
    const a = [0, 0, 0];
    const b = [0, 0, 0];
    for (const [x0, y0, x1, y1] of [[6, 4, 10, 8], [20, 10, 24, 12], [32, 16, 36, 20]]) {
      meanRgb(crop, x0, y0, x1, y1, a);
      meanRgb(full, x0, y0, x1, y1, b);
      expect(a).toEqual(b);
    }
    expect(meanRgb(crop, 0, 0, 2, 2, a)).toBe(false);
  });

  it('copies RGBA rects too', () => {
    const crop = copyRect(ref, { x: 8, y: 4, w: 12, h: 8 });
    const a = [0, 0, 0];
    const b = [0, 0, 0];
    meanRgb(crop, 9, 5, 13, 9, a);
    meanRgb(ref, 9, 5, 13, 9, b);
    expect(a).toEqual(b);
  });

  it('refuses odd I420 origins', () => {
    expect(() => copyRect(full, { x: 3, y: 2, w: 4, h: 4 })).toThrow();
  });
});
