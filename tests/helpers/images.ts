import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import type { RgbaImage } from '../../src/core/frame.ts';

export function loadPng(path: string): RgbaImage {
  const png = PNG.sync.read(fs.readFileSync(path));
  return { width: png.width, height: png.height, data: new Uint8Array(png.data.buffer, png.data.byteOffset, png.data.byteLength) };
}

export function fixture(name: string): string {
  return fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url));
}

const WHITE = new Set([0, 2, 4, 5, 7, 9, 11]);
const OFF: Record<number, number> = { 1: -0.12, 3: 0.12, 6: -0.15, 8: 0, 10: 0.15 };

export function drawKeyboard(opts: { width: number; height: number; lowest: number; highest: number; kbFrac?: number; lit?: Map<number, [number, number, number]>; bg?: [number, number, number]; x0?: number; x1?: number }) {
  const { width, height, lowest, highest } = opts;
  const data = new Uint8Array(width * height * 4);
  const bg = opts.bg ?? [20, 24, 40];
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = bg[0];
    data[i * 4 + 1] = bg[1];
    data[i * 4 + 2] = bg[2];
    data[i * 4 + 3] = 255;
  }
  const kbH = Math.round(height * (opts.kbFrac ?? 0.17));
  const hitY = height - kbH;
  const blackH = Math.round(kbH * 0.62);
  const ax = opts.x0 ?? 0;
  const bx = opts.x1 ?? width;
  const whites: number[] = [];
  for (let m = lowest; m <= highest; m++) if (WHITE.has(m % 12)) whites.push(m);
  const ww = (bx - ax) / whites.length;
  const xs = new Map<number, [number, number]>();
  whites.forEach((m, i) => xs.set(m, [ax + i * ww, ax + (i + 1) * ww]));
  for (let m = lowest; m <= highest; m++) {
    if (WHITE.has(m % 12)) continue;
    const b = (xs.get(m - 1) as [number, number])[1];
    const c = b + OFF[m % 12] * ww;
    xs.set(m, [c - ww * 0.29, c + ww * 0.29]);
  }
  const put = (x: number, y: number, c: readonly number[]) => {
    const o = (y * width + x) * 4;
    data[o] = c[0];
    data[o + 1] = c[1];
    data[o + 2] = c[2];
  };
  for (const m of whites) {
    const [a, b] = xs.get(m) as [number, number];
    const col = opts.lit?.get(m) ?? [242, 242, 242];
    for (let y = hitY; y < height; y++) for (let x = Math.round(a); x < Math.round(b); x++) put(x, y, x === Math.round(b) - 1 ? [70, 70, 70] : col);
  }
  for (let m = lowest; m <= highest; m++) {
    if (WHITE.has(m % 12)) continue;
    const [a, b] = xs.get(m) as [number, number];
    const col = opts.lit?.get(m) ?? [16, 16, 20];
    for (let y = hitY; y < hitY + blackH; y++) for (let x = Math.round(a); x < Math.round(b); x++) put(x, y, col);
  }
  return { image: { width, height, data } as RgbaImage, hitY, blackBottom: hitY + blackH, xs, whiteWidth: ww };
}
