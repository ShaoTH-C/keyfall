import type { Rect } from '../../frame.ts';
import type { Calibration } from '../keyboard.ts';

export interface LanePlan {
  width: number;
  height: number;
  nKeys: number;
  midi: Int32Array;
  black: Uint8Array;
  // -1 for white keys
  left: Int32Array;
  right: Int32Array;
  spillGeoL: Float32Array;
  spillGeoR: Float32Array;
  laneX0: Int32Array;
  laneX1: Int32Array;
  // bin r covers rows [hitRow - (r + 1) * hb, hitRow - r * hb), only its bottom row is read
  hb: number;
  laneStep: Int32Array;
  nBins: number;
  hitRow: number;
  top: number;
  roiX0: Int32Array;
  roiX1: Int32Array;
  roiY0: Int32Array;
  roiY1: Int32Array;
  rect: Rect;
  whiteWidth: number;
}

const MAX_BINS = 640;

export function buildPlan(cal: Calibration): LanePlan {
  const keys = cal.keys;
  const n = keys.length;
  const W = cal.whiteWidth;
  const width = cal.frameWidth;
  const height = cal.frameHeight;
  const midi = new Int32Array(n);
  const black = new Uint8Array(n);
  const left = new Int32Array(n).fill(-1);
  const right = new Int32Array(n).fill(-1);
  const laneX0 = new Int32Array(n);
  const laneX1 = new Int32Array(n);
  const byMidi = new Map<number, number>();
  keys.forEach((k, i) => byMidi.set(k.midi, i));
  const clampX = (x: number) => Math.max(0, Math.min(width, x));
  for (let i = 0; i < n; i++) {
    const k = keys[i];
    midi[i] = k.midi;
    black[i] = k.black ? 1 : 0;
    if (k.black) {
      left[i] = byMidi.get(k.midi - 1) ?? -1;
      right[i] = byMidi.get(k.midi + 1) ?? -1;
    }
    const c = (k.lane.x0 + k.lane.x1) / 2;
    const w = k.lane.x1 - k.lane.x0;
    let a = Math.round(c - 0.3 * w);
    let b = Math.round(c + 0.3 * w);
    if (b - a < 2) {
      a = Math.round(c - 1);
      b = a + 2;
    }
    laneX0[i] = clampX(a);
    laneX1[i] = Math.max(laneX0[i] + 1, clampX(b));
  }
  const spillGeoL = new Float32Array(n);
  const spillGeoR = new Float32Array(n);
  const share = (k: number, wk: number) => {
    if (wk < 0) return 0;
    const a = Math.max(laneX0[k], keys[wk].x0 + 0.05 * W);
    const b = Math.min(laneX1[k], keys[wk].x1 - 0.05 * W);
    return Math.max(0, b - a) / (laneX1[k] - laneX0[k]);
  };
  for (let i = 0; i < n; i++) {
    if (!black[i]) continue;
    spillGeoL[i] = share(i, left[i]);
    spillGeoR[i] = share(i, right[i]);
  }

  const hitRow = Math.round(cal.hitY);
  const top = Math.max(0, Math.floor(cal.waterfall.y));
  const span = Math.max(1, hitRow - top);
  const hb = Math.max(1, Math.ceil(span / MAX_BINS));
  const nBins = Math.max(1, Math.floor(span / hb));

  const roiX0 = new Int32Array(n);
  const roiX1 = new Int32Array(n);
  const roiY0 = new Int32Array(n);
  const roiY1 = new Int32Array(n);
  const kbBottom = Math.min(height, Math.round(cal.keyboard.y + cal.keyboard.h));
  const bb = cal.blackBottomY;
  const whiteZone = Math.max(1, kbBottom - bb);
  const blackLen = Math.max(1, bb - cal.hitY);
  for (let i = 0; i < n; i++) {
    const k = keys[i];
    const w = k.x1 - k.x0;
    let x0: number, x1: number, y0: number, y1: number;
    if (k.black) {
      x0 = k.x0 + 0.3 * w;
      x1 = k.x1 - 0.3 * w;
      y0 = cal.hitY + 0.35 * blackLen;
      y1 = cal.hitY + 0.8 * blackLen;
    } else {
      x0 = k.x0 + 0.25 * w;
      x1 = k.x1 - 0.25 * w;
      // the bottom 3 rows are the player's progress bar
      y0 = bb + 0.4 * whiteZone;
      y1 = Math.min(kbBottom - 3, bb + 0.95 * whiteZone);
    }
    roiX0[i] = clampX(Math.round(x0));
    roiX1[i] = Math.max(roiX0[i] + 1, clampX(Math.round(x1)));
    roiY0[i] = Math.max(0, Math.min(height - 1, Math.round(y0)));
    roiY1[i] = Math.max(roiY0[i] + 1, Math.min(height, Math.round(y1)));
  }

  let x0 = width;
  let x1 = 0;
  for (let i = 0; i < n; i++) {
    x0 = Math.min(x0, laneX0[i], roiX0[i]);
    x1 = Math.max(x1, laneX1[i], roiX1[i]);
  }
  const y0 = hitRow - nBins * hb;
  let y1 = hitRow;
  for (let i = 0; i < n; i++) y1 = Math.max(y1, roiY1[i]);
  const rect = evenRect(x0, y0, x1, y1, width, height);
  const laneStep = Int32Array.from(laneX0, (a, i) => (laneX1[i] - a >= 8 ? 2 : 1));
  return { width, height, nKeys: n, midi, black, left, right, spillGeoL, spillGeoR, laneX0, laneX1, laneStep, hb, nBins, hitRow, top: y0, roiX0, roiX1, roiY0, roiY1, rect, whiteWidth: W };
}

export function evenRect(x0: number, y0: number, x1: number, y1: number, width: number, height: number): Rect {
  const ax = Math.max(0, Math.floor(x0 / 2) * 2);
  const ay = Math.max(0, Math.floor(y0 / 2) * 2);
  const bx = Math.min(width, Math.ceil(x1 / 2) * 2);
  const by = Math.min(height, Math.ceil(y1 / 2) * 2);
  return { x: ax, y: ay, w: Math.max(0, bx - ax), h: Math.max(0, by - ay) };
}
