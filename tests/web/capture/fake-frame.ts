import type { FrameLike, FrameRect } from '../../../src/web/worker/frames.ts';

export type Rgb = [number, number, number];

export interface FakeImage {
  width: number;
  height: number;
  rgb: Uint8Array;
}

export function quadImage(width: number, height: number, colors: [Rgb, Rgb, Rgb, Rgb]): FakeImage {
  const rgb = new Uint8Array(width * height * 3);
  const mx = (width >> 2) * 2;
  const my = (height >> 2) * 2;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const c = colors[(y < my ? 0 : 2) + (x < mx ? 0 : 1)];
      rgb.set(c, (y * width + x) * 3);
    }
  }
  return { width, height, rgb };
}

function toYuv(r: number, g: number, b: number): Rgb {
  const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return [16 + (y * 219) / 255, 128 + ((b - y) / 1.8556) * (224 / 255), 128 + ((r - y) / 1.5748) * (224 / 255)];
}

const SUB_420 = new Set(['I420', 'I420A', 'NV12']);
const RGB_FORMATS = new Set(['RGBA', 'RGBX', 'BGRA', 'BGRX']);

export interface FakeFrameInit {
  image: FakeImage;
  format: VideoPixelFormat | null;
  timestamp: number;
  visibleRect?: FrameRect;
  colorSpace?: { matrix: string | null; fullRange: boolean | null };
}

export class FakeFrame implements FrameLike {
  readonly format: VideoPixelFormat | null;
  readonly codedWidth: number;
  readonly codedHeight: number;
  readonly visibleRect: FrameRect;
  readonly colorSpace: { matrix: string | null; fullRange: boolean | null };
  readonly timestamp: number;
  readonly image: FakeImage;
  closes = 0;
  copies = 0;
  rects: FrameRect[] = [];

  constructor(init: FakeFrameInit) {
    this.image = init.image;
    this.format = init.format;
    this.timestamp = init.timestamp;
    this.codedWidth = init.image.width;
    this.codedHeight = init.image.height;
    this.visibleRect = init.visibleRect ?? { x: 0, y: 0, width: init.image.width, height: init.image.height };
    this.colorSpace = init.colorSpace ?? { matrix: init.format && RGB_FORMATS.has(init.format) ? 'rgb' : 'bt709', fullRange: false };
  }

  private target(options?: VideoFrameCopyToOptions): { rect: FrameRect; format: string } {
    if (this.closes) throw new DOMException('closed', 'InvalidStateError');
    const r = options?.rect ?? this.visibleRect;
    const rect = { x: r.x ?? 0, y: r.y ?? 0, width: r.width ?? 0, height: r.height ?? 0 };
    if (!Number.isInteger(rect.x) || !Number.isInteger(rect.y) || !Number.isInteger(rect.width) || !Number.isInteger(rect.height)) throw new TypeError('non-integer rect');
    if (rect.x < 0 || rect.y < 0 || rect.width <= 0 || rect.height <= 0 || rect.x + rect.width > this.codedWidth || rect.y + rect.height > this.codedHeight) {
      throw new TypeError('rect outside the coded frame');
    }
    const src = String(this.format);
    if (!RGB_FORMATS.has(src) && rect.x % 2) throw new TypeError('rect.x not sample-aligned');
    if (SUB_420.has(src) && rect.y % 2) throw new TypeError('rect.y not sample-aligned');
    const format = options?.format ?? src;
    if (options?.format && !RGB_FORMATS.has(options.format)) throw new DOMException('format', 'NotSupportedError');
    if (format === 'null' || (!SUB_420.has(format) && !RGB_FORMATS.has(format))) throw new DOMException('copy of this format needs a conversion', 'NotSupportedError');
    return { rect, format };
  }

  private layout(format: string, w: number, h: number): { planes: PlaneLayout[]; size: number } {
    const cw = (w + 1) >> 1;
    const ch = (h + 1) >> 1;
    if (format === 'I420' || format === 'I420A') {
      const planes = [
        { offset: 0, stride: w },
        { offset: w * h, stride: cw },
        { offset: w * h + cw * ch, stride: cw },
      ];
      if (format === 'I420A') planes.push({ offset: w * h + 2 * cw * ch, stride: w });
      return { planes, size: w * h + 2 * cw * ch + (format === 'I420A' ? w * h : 0) };
    }
    if (format === 'NV12') return { planes: [{ offset: 0, stride: w }, { offset: w * h, stride: 2 * cw }], size: w * h + 2 * cw * ch };
    return { planes: [{ offset: 0, stride: 4 * w }], size: 4 * w * h };
  }

  allocationSize(options?: VideoFrameCopyToOptions): number {
    const { rect, format } = this.target(options);
    return this.layout(format, rect.width, rect.height).size;
  }

  async copyTo(destination: AllowSharedBufferSource, options?: VideoFrameCopyToOptions): Promise<PlaneLayout[]> {
    const { rect, format } = this.target(options);
    const { planes, size } = this.layout(format, rect.width, rect.height);
    const dst = ArrayBuffer.isView(destination) ? new Uint8Array(destination.buffer, destination.byteOffset, destination.byteLength) : new Uint8Array(destination);
    if (dst.byteLength < size) throw new TypeError('destination too small');
    this.copies++;
    this.rects.push(rect);
    const { width: W, rgb } = this.image;
    const px = (x: number, y: number) => {
      const i = (y * W + x) * 3;
      return [rgb[i], rgb[i + 1], rgb[i + 2]] as Rgb;
    };
    const { x: rx, y: ry, width: w, height: h } = rect;
    if (RGB_FORMATS.has(format)) {
      const bgr = format.startsWith('B');
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const [r, g, b] = px(rx + x, ry + y);
          const o = y * 4 * w + x * 4;
          dst[o] = bgr ? b : r;
          dst[o + 1] = g;
          dst[o + 2] = bgr ? r : b;
          dst[o + 3] = 255;
        }
      }
      return planes;
    }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) dst[y * w + x] = Math.round(toYuv(...px(rx + x, ry + y))[0]);
    const cw = (w + 1) >> 1;
    const ch = (h + 1) >> 1;
    for (let cy = 0; cy < ch; cy++) {
      for (let cx = 0; cx < cw; cx++) {
        let u = 0;
        let v = 0;
        let n = 0;
        for (let dy = 0; dy < 2; dy++) {
          for (let dx = 0; dx < 2; dx++) {
            const x = rx + cx * 2 + dx;
            const y = ry + cy * 2 + dy;
            if (x >= this.codedWidth || y >= this.codedHeight) continue;
            const yuv = toYuv(...px(x, y));
            u += yuv[1];
            v += yuv[2];
            n++;
          }
        }
        u = Math.round(u / n);
        v = Math.round(v / n);
        if (format === 'NV12') {
          dst[planes[1].offset + cy * planes[1].stride + cx * 2] = u;
          dst[planes[1].offset + cy * planes[1].stride + cx * 2 + 1] = v;
        } else {
          dst[planes[1].offset + cy * planes[1].stride + cx] = u;
          dst[planes[2].offset + cy * planes[2].stride + cx] = v;
        }
      }
    }
    if (format === 'I420A') dst.fill(255, planes[3].offset, planes[3].offset + w * h);
    return planes;
  }

  close(): void {
    this.closes++;
  }
}

export function frameStream<T>(frames: T[], opts: { onPull?: (i: number) => void; holdOpen?: boolean } = {}): { stream: ReadableStream<T>; cancelled: () => boolean } {
  let i = 0;
  let cancelled = false;
  const stream = new ReadableStream<T>(
    {
      pull(ctrl) {
        if (i < frames.length) {
          opts.onPull?.(i);
          ctrl.enqueue(frames[i++]);
          return;
        }
        if (opts.holdOpen) return new Promise<void>(() => {});
        ctrl.close();
      },
      cancel() {
        cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  return { stream, cancelled: () => cancelled };
}

export async function until(pred: () => boolean, ms = 2000): Promise<void> {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error('timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 1));
  }
}
