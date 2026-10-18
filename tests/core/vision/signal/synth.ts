import type { FrameView } from '../../../../src/core/frame.ts';

const WHITE = new Set([0, 2, 4, 5, 7, 9, 11]);
const OFF: Record<number, number> = { 1: -0.12, 3: 0.12, 6: -0.15, 8: 0, 10: 0.15 };

export interface SynthNote {
  pitch: number;
  onset: number;
  offset: number;
  hand?: 'L' | 'R';
}

export interface SynthStyle {
  width: number;
  height: number;
  lowest: number;
  highest: number;
  // px/s
  speed: number;
  kbFrac?: number;
  background?: 'black' | 'texture' | 'static';
  rising?: boolean;
  lit?: boolean;
  glow?: number;
  overlay?: { x: number; y: number; w: number; h: number; alpha: number; from?: number };
  gapPx?: number;
  // comments scrolling over the video
  danmaku?: { rows: number[]; speed: number; w: number; h: number };
}

export interface SynthOverlay {
  x: number;
  y: number;
  w: number;
  h: number;
  rgb: [number, number, number];
  alpha: number;
}

export function drawOverlays(img: Uint8Array, W: number, overlays: SynthOverlay[]): void {
  for (const o of overlays) {
    for (let y = o.y; y < o.y + o.h; y++) {
      for (let x = o.x; x < o.x + o.w; x++) {
        const i = (y * W + x) * 4;
        for (let c = 0; c < 3; c++) img[i + c] = img[i + c] * (1 - o.alpha) + o.rgb[c] * o.alpha;
      }
    }
  }
}

export interface Layout {
  hitY: number;
  blackBottom: number;
  whiteWidth: number;
  xs: Map<number, [number, number]>;
}

export function layout(s: SynthStyle): Layout {
  const kbH = Math.round(s.height * (s.kbFrac ?? 0.17));
  const hitY = s.height - kbH;
  const whites: number[] = [];
  for (let m = s.lowest; m <= s.highest; m++) if (WHITE.has(m % 12)) whites.push(m);
  const ww = s.width / whites.length;
  const xs = new Map<number, [number, number]>();
  whites.forEach((m, i) => xs.set(m, [i * ww, (i + 1) * ww]));
  for (let m = s.lowest; m <= s.highest; m++) {
    if (WHITE.has(m % 12)) continue;
    const b = (xs.get(m - 1) as [number, number])[1];
    const c = b + OFF[m % 12] * ww;
    xs.set(m, [c - 0.29 * ww, c + 0.29 * ww]);
  }
  return { hitY, blackBottom: hitY + Math.round(kbH * 0.62), whiteWidth: ww, xs };
}

const RH: [number, number, number] = [70, 170, 255];
const LH: [number, number, number] = [255, 215, 60];

function bg(s: SynthStyle, x: number, y: number, t: number): number[] {
  if (s.background === 'black') return [8, 8, 12];
  const pan = s.background === 'static' ? 0 : 6 * t;
  const u = x + pan;
  const v = y + 0.5 * pan;
  const a = 45 + 30 * Math.sin(u / 41) * Math.cos(v / 29) + 12 * Math.sin((u + 2 * v) / 13);
  return [a * 0.8, a * 0.6 + 10, a + 20];
}

const bgCache = new WeakMap<SynthStyle, Uint8Array>();

function background(s: SynthStyle, hit: number, t: number, img: Uint8Array): void {
  const W = s.width;
  const cached = s.background !== 'texture' ? bgCache.get(s) : undefined;
  if (cached) {
    img.set(cached.subarray(0, W * hit * 4));
    return;
  }
  for (let y = 0; y < hit; y++) {
    for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 4;
      const b = bg(s, x, y, t);
      img[o] = b[0];
      img[o + 1] = b[1];
      img[o + 2] = b[2];
      img[o + 3] = 255;
    }
  }
  if (s.background !== 'texture') bgCache.set(s, img.slice(0, W * hit * 4));
}

export function renderFrame(s: SynthStyle, lay: Layout, notes: SynthNote[], t: number, out?: Uint8Array): Uint8Array {
  const { width: W, height: H } = s;
  const img = out ?? new Uint8Array(W * H * 4);
  const hit = lay.hitY;
  background(s, hit, t, img);
  const glow = s.glow ?? 0;
  const layer = glow > 0 ? new Float32Array(W * hit * 4) : null;
  const ww = lay.whiteWidth;
  const order = [...notes].sort((a, b) => a.onset - b.onset);
  for (const n of order) {
    let y0: number;
    let y1: number;
    if (s.rising) {
      if (t < n.onset) continue;
      y1 = hit - Math.max(0, t - n.offset) * s.speed;
      y0 = hit - (t - n.onset) * s.speed;
    } else {
      y1 = hit - (n.onset - t) * s.speed;
      y0 = hit - (n.offset - t) * s.speed + (s.gapPx ?? 0);
    }
    y1 = Math.min(y1, hit);
    y0 = Math.max(y0, 0);
    if (y1 <= y0) continue;
    const [kx0, kx1] = lay.xs.get(n.pitch) as [number, number];
    const black = !WHITE.has(n.pitch % 12);
    const pad = 0.06 * ww;
    const x0 = Math.round(kx0 + pad);
    const x1 = Math.round(kx1 - pad);
    const base = n.hand === 'L' ? LH : RH;
    const col = black ? base.map((c) => c * 0.8) : base;
    const core = col.map((c) => c * 0.6 + 255 * 0.4);
    const rim = col.map((q) => q * 0.6);
    for (let y = Math.floor(y0); y < Math.ceil(y1); y++) {
      const a = Math.min(y + 1, y1) - Math.max(y, y0);
      if (a <= 0) continue;
      const edgeRow = y < y0 + 1.5 || y + 1 > y1 - 1.5;
      for (let x = x0; x < x1; x++) {
        const c = edgeRow || x === x0 || x === x1 - 1 ? rim : core;
        const o = (y * W + x) * 4;
        for (let i = 0; i < 3; i++) {
          img[o + i] = img[o + i] * (1 - a) + c[i] * a;
          if (layer) layer[o + i] = layer[o + i] * (1 - a) + c[i] * a;
        }
      }
    }
  }
  if (layer) {
    const blur = boxBlur(layer, W, hit, 6);
    for (let i = 0; i < W * hit * 4; i++) {
      if ((i & 3) === 3) continue;
      const v = img[i] + glow * blur[i];
      img[i] = v > 255 ? 255 : v;
    }
  }
  drawKeys(s, lay, notes, t, img);
  if (s.danmaku) {
    const d = s.danmaku;
    d.rows.forEach((y0, i) => {
      const span = W + d.w;
      const x0 = Math.round(W - ((t * d.speed + i * 0.37 * span) % span));
      for (let y = y0; y < Math.min(y0 + d.h, hit); y++) {
        const mid = y - y0 > 0.15 * d.h && y - y0 < 0.85 * d.h;
        for (let x = Math.max(0, x0); x < Math.min(W, x0 + d.w); x++) {
          const c = (x - x0) % 9;
          const v = c < 2 && mid ? 250 : (c === 2 || c === 8) && mid ? 15 : -1;
          if (v < 0) continue;
          const o = (y * W + x) * 4;
          img[o] = v;
          img[o + 1] = v;
          img[o + 2] = v;
        }
      }
    });
  }
  if (s.overlay && t >= (s.overlay.from ?? -Infinity)) {
    const ov = s.overlay;
    for (let y = ov.y; y < ov.y + ov.h; y++) {
      for (let x = ov.x; x < ov.x + ov.w; x++) {
        const o = (y * W + x) * 4;
        for (let i = 0; i < 3; i++) img[o + i] = img[o + i] * (1 - ov.alpha) + 230 * ov.alpha;
      }
    }
  }
  return img;
}

function boxBlur(src: Float32Array, W: number, H: number, r: number): Float32Array {
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  const k = 1 / (2 * r + 1);
  for (let y = 0; y < H; y++) {
    for (let c = 0; c < 3; c++) {
      let s = 0;
      for (let x = -r; x <= r; x++) s += src[(y * W + Math.min(W - 1, Math.max(0, x))) * 4 + c];
      for (let x = 0; x < W; x++) {
        tmp[(y * W + x) * 4 + c] = s * k;
        s += src[(y * W + Math.min(W - 1, x + r + 1)) * 4 + c] - src[(y * W + Math.max(0, x - r)) * 4 + c];
      }
    }
  }
  for (let x = 0; x < W; x++) {
    for (let c = 0; c < 3; c++) {
      let s = 0;
      for (let y = -r; y <= r; y++) s += tmp[(Math.min(H - 1, Math.max(0, y)) * W + x) * 4 + c];
      for (let y = 0; y < H; y++) {
        out[(y * W + x) * 4 + c] = s * k;
        s += tmp[(Math.min(H - 1, y + r + 1) * W + x) * 4 + c] - tmp[(Math.max(0, y - r) * W + x) * 4 + c];
      }
    }
  }
  return out;
}

function drawKeys(s: SynthStyle, lay: Layout, notes: SynthNote[], t: number, img: Uint8Array): void {
  const W = s.width;
  const lit = new Map<number, number[]>();
  if (s.lit !== false) {
    for (const n of notes) {
      if (n.onset <= t && t < n.offset) {
        const base = n.hand === 'L' ? LH : RH;
        lit.set(n.pitch, WHITE.has(n.pitch % 12) ? base : base.map((c) => c * 0.8));
      }
    }
  }
  const put = (x0: number, x1: number, y0: number, y1: number, c: number[]) => {
    for (let y = y0; y < y1; y++) {
      for (let x = Math.round(x0); x < Math.round(x1); x++) {
        const o = (y * W + x) * 4;
        img[o] = c[0];
        img[o + 1] = c[1];
        img[o + 2] = c[2];
        img[o + 3] = 255;
      }
    }
  };
  for (let m = s.lowest; m <= s.highest; m++) {
    if (!WHITE.has(m % 12)) continue;
    const [a, b] = lay.xs.get(m) as [number, number];
    const c = lit.get(m);
    put(a, b, lay.hitY, s.height, c ? c.map((q) => q * 0.85 + 245 * 0.15) : [244, 244, 244]);
    put(b - 1, b, lay.hitY, s.height, [70, 70, 70]);
  }
  for (let m = s.lowest; m <= s.highest; m++) {
    if (WHITE.has(m % 12)) continue;
    const [a, b] = lay.xs.get(m) as [number, number];
    const c = lit.get(m);
    put(a, b, lay.hitY, lay.blackBottom, c ? c.map((q) => q * 0.85 + 18 * 0.15) : [18, 18, 22]);
  }
}

// BT.709 limited range, Y then U then V
export function toI420(rgba: Uint8Array, W: number, H: number): Uint8Array {
  const cw = (W + 1) >> 1;
  const ch = (H + 1) >> 1;
  const out = new Uint8Array(W * H + 2 * cw * ch);
  for (let i = 0; i < W * H; i++) {
    const r = rgba[i * 4];
    const g = rgba[i * 4 + 1];
    const b = rgba[i * 4 + 2];
    out[i] = 16 + (219 / 255) * (0.2126 * r + 0.7152 * g + 0.0722 * b);
  }
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let dy = 0; dy < 2; dy++) {
        for (let dx = 0; dx < 2; dx++) {
          const xx = Math.min(W - 1, 2 * x + dx);
          const yy = Math.min(H - 1, 2 * y + dy);
          const o = (yy * W + xx) * 4;
          r += rgba[o];
          g += rgba[o + 1];
          b += rgba[o + 2];
          n++;
        }
      }
      r /= n;
      g /= n;
      b /= n;
      const yl = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      out[W * H + y * cw + x] = 128 + (224 / 255) * ((b - yl) / 1.8556);
      out[W * H + cw * ch + y * cw + x] = 128 + (224 / 255) * ((r - yl) / 1.5748);
    }
  }
  return out;
}

export function rgbaFrame(data: Uint8Array, W: number, H: number): FrameView {
  return { format: 'RGBA', width: W, height: H, originX: 0, originY: 0, planes: [{ data, offset: 0, stride: W * 4 }] };
}

export function i420Frame(data: Uint8Array, W: number, H: number): FrameView {
  const cw = (W + 1) >> 1;
  const ch = (H + 1) >> 1;
  return {
    format: 'I420',
    width: W,
    height: H,
    originX: 0,
    originY: 0,
    matrix: 'bt709',
    fullRange: false,
    planes: [
      { data, offset: 0, stride: W },
      { data, offset: W * H, stride: cw },
      { data, offset: W * H + cw * ch, stride: cw },
    ],
  };
}

export function cropView(v: FrameView, rect: { x: number; y: number; w: number; h: number } | null): FrameView {
  if (!rect) return v;
  const W = v.width;
  const H = v.height;
  if (v.format === 'I420') {
    const [Yp, Up, Vp] = v.planes;
    return {
      ...v,
      width: rect.w,
      height: rect.h,
      originX: rect.x,
      originY: rect.y,
      frameWidth: W,
      frameHeight: H,
      planes: [
        { data: Yp.data, offset: Yp.offset + rect.y * Yp.stride + rect.x, stride: Yp.stride },
        { data: Up.data, offset: Up.offset + (rect.y >> 1) * Up.stride + (rect.x >> 1), stride: Up.stride },
        { data: Vp.data, offset: Vp.offset + (rect.y >> 1) * Vp.stride + (rect.x >> 1), stride: Vp.stride },
      ],
    };
  }
  const P = v.planes[0];
  return { ...v, width: rect.w, height: rect.h, originX: rect.x, originY: rect.y, frameWidth: W, frameHeight: H, planes: [{ data: P.data, offset: P.offset + rect.y * P.stride + rect.x * 4, stride: P.stride }] };
}
