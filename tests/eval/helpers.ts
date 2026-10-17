import type { EvalNote } from '../../tools/eval/metrics.ts';

export function rgbaToI420(rgba: Uint8Array, w: number, h: number, matrix: 'bt601' | 'bt709' = 'bt601', fullRange = false): Uint8Array {
  const [kr, kb] = matrix === 'bt709' ? [0.2126, 0.0722] : [0.299, 0.114];
  const kg = 1 - kr - kb;
  const cw = (w + 1) >> 1;
  const ch = (h + 1) >> 1;
  const out = new Uint8Array(w * h + 2 * cw * ch);
  const ys = fullRange ? 255 : 219;
  const yo = fullRange ? 0 : 16;
  const cs = fullRange ? 255 : 224;
  const clamp = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));
  const cb = new Float64Array(cw * ch);
  const cr = new Float64Array(cw * ch);
  const cn = new Float64Array(cw * ch);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      const r = rgba[o] / 255;
      const g = rgba[o + 1] / 255;
      const b = rgba[o + 2] / 255;
      const l = kr * r + kg * g + kb * b;
      out[y * w + x] = clamp(yo + ys * l);
      const c = (y >> 1) * cw + (x >> 1);
      cb[c] += (b - l) / (2 * (1 - kb));
      cr[c] += (r - l) / (2 * (1 - kr));
      cn[c]++;
    }
  }
  for (let c = 0; c < cw * ch; c++) {
    out[w * h + c] = clamp(128 + (cs * cb[c]) / cn[c]);
    out[w * h + cw * ch + c] = clamp(128 + (cs * cr[c]) / cn[c]);
  }
  return out;
}

export function blocks(w: number, h: number, size: number, f: (bx: number, by: number) => [number, number, number]): Uint8Array {
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const c = f(Math.floor(x / size), Math.floor(y / size));
      const o = (y * w + x) * 4;
      out[o] = c[0];
      out[o + 1] = c[1];
      out[o + 2] = c[2];
      out[o + 3] = 255;
    }
  }
  return out;
}

export const note = (pitch: number, onset: number, offset = onset + 0.2, hand: 'L' | 'R' | null = null): EvalNote => ({ pitch, onset, offset, hand });
