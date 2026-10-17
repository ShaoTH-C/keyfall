import { describe, expect, it } from 'vitest';
import { meanRgb } from '../../../src/core/frame.ts';
import { Scratch, frameViewOf, isWholeFrame, planCopy, planCovers, previewOf, yuvOf } from '../../../src/web/worker/frames.ts';
import type { Yuv } from '../../../src/web/worker/frames.ts';
import { FakeFrame, quadImage } from './fake-frame.ts';
import type { Rgb } from './fake-frame.ts';

const COLORS: [Rgb, Rgb, Rgb, Rgb] = [
  [230, 190, 40],
  [40, 120, 230],
  [20, 20, 30],
  [245, 245, 245],
];
const BT709: Yuv = { matrix: 'bt709', fullRange: false };

async function view(frame: FakeFrame, want: { x: number; y: number; w: number; h: number } | null) {
  const plan = planCopy(frame, want, BT709);
  const data = new Uint8Array(frame.allocationSize(plan.options));
  const layout = await frame.copyTo(data, plan.options);
  return { plan, view: frameViewOf(plan, data, layout) };
}

function mean(v: ReturnType<typeof frameViewOf>, x0: number, y0: number, x1: number, y1: number): number[] {
  const out = [0, 0, 0];
  expect(meanRgb(v, x0, y0, x1, y1, out)).toBe(true);
  return out;
}

function close(a: number[], b: readonly number[], tol: number): void {
  for (let i = 0; i < 3; i++) expect(Math.abs(a[i] - b[i])).toBeLessThanOrEqual(tol);
}

describe('planCopy', () => {
  const frame = (format: VideoPixelFormat | null, w = 64, h = 48, vr?: { x: number; y: number; width: number; height: number }) =>
    new FakeFrame({ image: quadImage(w, h, COLORS), format, timestamp: 0, visibleRect: vr });

  it('copies the whole visible frame for null', () => {
    const p = planCopy(frame('NV12'), null, BT709);
    expect(p.rect).toEqual({ x: 0, y: 0, w: 64, h: 48 });
    expect(p.options).toEqual({ rect: { x: 0, y: 0, width: 64, height: 48 } });
    expect(p.format).toBe('NV12');
    expect(isWholeFrame(p)).toBe(true);
  });

  it('grows 4:2:0 rects to even coordinates', () => {
    const p = planCopy(frame('I420'), { x: 5.3, y: 11.7, w: 20.2, h: 9 }, BT709);
    expect(p.rect).toEqual({ x: 4, y: 10, w: 22, h: 12 });
    expect(isWholeFrame(p)).toBe(false);
  });

  it('keeps packed RGB rects at pixel precision', () => {
    const p = planCopy(frame('BGRA'), { x: 5.3, y: 11.7, w: 20.2, h: 9 }, BT709);
    expect(p.rect).toEqual({ x: 5, y: 11, w: 21, h: 10 });
    expect(p.options.format).toBeUndefined();
  });

  it('clamps to odd frame sizes without leaving the coded frame', () => {
    const p = planCopy(frame('I420', 855, 633), { x: 801, y: 600, w: 100, h: 100 }, BT709);
    expect(p.rect).toEqual({ x: 800, y: 600, w: 55, h: 33 });
  });

  it('aligns in coded space when the visible rect is offset', () => {
    const p = planCopy(frame('NV12', 64, 48, { x: 2, y: 4, width: 60, height: 40 }), { x: 3, y: 3, w: 10, h: 10 }, BT709);
    // coded 5..15 / 7..17, grown to even
    expect(p.options.rect).toEqual({ x: 4, y: 6, width: 12, height: 12 });
    expect(p.rect).toEqual({ x: 2, y: 2, w: 12, h: 12 });
    expect(p.frameWidth).toBe(60);
    expect(p.frameHeight).toBe(40);
  });

  it('falls back to the whole frame when the rect misses it', () => {
    expect(planCopy(frame('NV12'), { x: 100, y: 100, w: 10, h: 10 }, BT709).rect).toEqual({ x: 0, y: 0, w: 64, h: 48 });
    expect(planCopy(frame('NV12'), { x: 10, y: 10, w: 0, h: 10 }, BT709).rect).toEqual({ x: 0, y: 0, w: 64, h: 48 });
  });

  it('asks Chrome to convert formats and matrices frame.ts cannot read', () => {
    expect(planCopy(frame('I422'), null, BT709)).toMatchObject({ format: 'RGBX', options: { format: 'RGBX' } });
    expect(planCopy(frame(null), null, BT709).format).toBe('RGBX');
    const hdr = new FakeFrame({ image: quadImage(8, 8, COLORS), format: 'NV12', timestamp: 0, colorSpace: { matrix: 'bt2020-ncl', fullRange: false } });
    expect(planCopy(hdr, null, BT709).format).toBe('RGBX');
    expect(planCopy(frame('I420A'), null, BT709).format).toBe('I420');
  });
});

describe('planCovers', () => {
  const nv12 = new FakeFrame({ image: quadImage(64, 48, COLORS), format: 'NV12', timestamp: 0 });

  it('serves a request inside the copied rect, including its even-aligned growth', () => {
    const p = planCopy(nv12, { x: 5, y: 11, w: 20, h: 9 }, BT709);
    expect(planCovers(p, { x: 5, y: 11, w: 20, h: 9 })).toBe(true);
    expect(planCovers(p, { x: 4, y: 10, w: 22, h: 10 })).toBe(true);
    expect(planCovers(p, { x: 3, y: 11, w: 20, h: 9 })).toBe(false);
    expect(planCovers(p, null)).toBe(false);
  });

  it('a whole-frame copy serves anything; an empty request means the whole frame', () => {
    const whole = planCopy(nv12, null, BT709);
    expect(planCovers(whole, { x: 10, y: 10, w: 5, h: 5 })).toBe(true);
    expect(planCovers(whole, null)).toBe(true);
    expect(planCovers(planCopy(nv12, { x: 0, y: 0, w: 8, h: 8 }, BT709), { x: 100, y: 100, w: 5, h: 5 })).toBe(false);
  });
});

describe('yuvOf', () => {
  it('maps WebCodecs matrices and falls back for untagged frames', () => {
    expect(yuvOf({ matrix: 'bt709', fullRange: true }, BT709)).toEqual({ matrix: 'bt709', fullRange: true });
    expect(yuvOf({ matrix: 'smpte170m', fullRange: false }, BT709)).toEqual({ matrix: 'bt601', fullRange: false });
    expect(yuvOf({ matrix: 'bt470bg', fullRange: null }, BT709)).toEqual({ matrix: 'bt601', fullRange: false });
    expect(yuvOf({ matrix: null, fullRange: null }, { matrix: 'bt601', fullRange: false })).toEqual({ matrix: 'bt601', fullRange: false });
  });
});

describe('frameViewOf', () => {
  const formats: VideoPixelFormat[] = ['I420', 'I420A', 'NV12', 'RGBA', 'RGBX', 'BGRA', 'BGRX', 'I422'];
  for (const format of formats) {
    it(`samples the right pixels from a cropped ${format} copy`, async () => {
      const frame = new FakeFrame({ image: quadImage(64, 48, COLORS), format, timestamp: 0 });
      const { view: v } = await view(frame, { x: 13, y: 9, w: 37, h: 29 });
      expect(v.originX).toBeLessThanOrEqual(13);
      expect(v.originY).toBeLessThanOrEqual(9);
      const tol = format.startsWith('I') || format === 'NV12' ? 2 : 0;
      close(mean(v, 14, 10, 30, 22), COLORS[0], tol);
      close(mean(v, 34, 10, 48, 22), COLORS[1], tol);
      close(mean(v, 14, 26, 30, 36), COLORS[2], tol);
      close(mean(v, 34, 26, 48, 36), COLORS[3], tol);
      expect(v.frameWidth).toBe(64);
      expect(v.frameHeight).toBe(48);
    });
  }

  it('maps visible-rect coordinates, not coded ones', async () => {
    const frame = new FakeFrame({ image: quadImage(64, 48, COLORS), format: 'NV12', timestamp: 0, visibleRect: { x: 2, y: 4, width: 60, height: 40 } });
    const { view: v } = await view(frame, { x: 26, y: 16, w: 12, h: 8 });
    close(mean(v, 26, 16, 30, 20), COLORS[0], 2);
    close(mean(v, 30, 20, 38, 24), COLORS[3], 2);
  });

  it('rejects a layout with too few planes', () => {
    const p = planCopy(new FakeFrame({ image: quadImage(8, 8, COLORS), format: 'I420', timestamp: 0 }), null, BT709);
    expect(() => frameViewOf(p, new Uint8Array(96), [{ offset: 0, stride: 8 }])).toThrow(/planes/);
  });
});

describe('previewOf', () => {
  it('downscales to at most the given width', async () => {
    const frame = new FakeFrame({ image: quadImage(200, 100, COLORS), format: 'I420', timestamp: 0 });
    const { view: v } = await view(frame, null);
    const p = previewOf(v, 64);
    expect(p.width).toBe(50);
    expect(p.height).toBe(25);
    expect(p.data).toBeInstanceOf(Uint8ClampedArray);
    expect(p.data.length).toBe(50 * 25 * 4);
    const px = (x: number, y: number) => [...p.data.subarray((y * p.width + x) * 4, (y * p.width + x) * 4 + 3)];
    close(px(5, 5), COLORS[0], 2);
    close(px(45, 20), COLORS[3], 2);
  });
});

describe('Scratch', () => {
  it('reuses its buffer and grows on demand', () => {
    const s = new Scratch();
    const a = s.take(100);
    expect(a.length).toBe(100);
    const b = s.take(50);
    expect(b.buffer).toBe(a.buffer);
    const c = s.take(1000);
    expect(c.length).toBe(1000);
    expect(s.capacity).toBeGreaterThanOrEqual(1000);
  });
});
