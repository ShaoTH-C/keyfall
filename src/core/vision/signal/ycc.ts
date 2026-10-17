import { rgbToOklab } from '../../color.ts';

export type Matrix = 'bt601' | 'bt709';

export function yccToRgb(y: number, cb: number, cr: number, matrix: Matrix, out: number[]): number[] {
  let r: number, g: number, b: number;
  if (matrix === 'bt601') {
    r = y + 1.402 * cr;
    g = y - 0.344136 * cb - 0.714136 * cr;
    b = y + 1.772 * cb;
  } else {
    r = y + 1.5748 * cr;
    g = y - 0.187324 * cb - 0.468124 * cr;
    b = y + 1.8556 * cb;
  }
  out[0] = r < 0 ? 0 : r > 255 ? 255 : r;
  out[1] = g < 0 ? 0 : g > 255 ? 255 : g;
  out[2] = b < 0 ? 0 : b > 255 ? 255 : b;
  return out;
}

const tmp = [0, 0, 0];

export function yccToOklab(y: number, cb: number, cr: number, matrix: Matrix, out: Float32Array | number[], o = 0): void {
  yccToRgb(y, cb, cr, matrix, tmp);
  rgbToOklab(tmp[0], tmp[1], tmp[2], out, o);
}

export function rgbToYcc709(r: number, g: number, b: number, out: number[]): number[] {
  const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  out[0] = y;
  out[1] = (b - y) / 1.8556;
  out[2] = (r - y) / 1.5748;
  return out;
}
