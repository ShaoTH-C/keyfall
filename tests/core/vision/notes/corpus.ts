import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { decodeFrames, probe } from '../../../../tools/eval/ffmpeg.ts';
import { detectKeyboard, type Calibration } from '../../../../src/core/vision/keyboard.ts';
import { meanRgb, rgbaView, type RgbaImage } from '../../../../src/core/frame.ts';
import { rgbToOklab } from '../../../../src/core/color.ts';
import type { KeySeries, RollSummary } from '../../../../src/core/vision/types.ts';

export const corpusDir = fileURLToPath(new URL('../../../media/corpus/', import.meta.url));

export interface TruthNote {
  pitch: number;
  onset: number;
  offset: number;
  hand: 'L' | 'R';
}

export interface CorpusCase {
  name: string;
  style: string;
  video: string;
  truth: string;
}

export function corpusCases(): CorpusCase[] {
  const manifest = corpusDir + 'corpus.json';
  if (!fs.existsSync(manifest)) return [];
  const all = JSON.parse(fs.readFileSync(manifest, 'utf8')) as CorpusCase[];
  return all.filter((c) => fs.existsSync(corpusDir + c.video) && fs.existsSync(corpusDir + c.truth));
}

export function loadTruth(c: CorpusCase): { notes: TruthNote[]; style: Record<string, unknown> } {
  const j = JSON.parse(fs.readFileSync(corpusDir + c.truth, 'utf8'));
  return { notes: j.notes.map((n: TruthNote) => ({ pitch: n.pitch, onset: n.onset, offset: n.offset, hand: n.hand })), style: j.style };
}

export async function calibrateVideo(path: string, seconds = [0.3, 0.8, 1.3, 1.8]): Promise<Calibration> {
  const frames: RgbaImage[] = [];
  for (const t of seconds) {
    for await (const f of decodeFrames(path, { start: t, duration: 0.05 })) {
      frames.push({ width: f.width, height: f.height, data: f.data });
      break;
    }
  }
  const r = detectKeyboard(frames);
  if (!r.ok) throw new Error(`calibration failed for ${path}: ${r.reason}`);
  return r.calibration;
}

export async function keySeriesFromVideo(path: string, cal: Calibration): Promise<KeySeries> {
  const info = probe(path);
  let top = Infinity;
  let bottom = 0;
  for (const k of cal.keys) {
    top = Math.min(top, k.roi.y);
    bottom = Math.max(bottom, k.roi.y + k.roi.h);
  }
  const y0 = Math.max(0, Math.floor(top) & ~1);
  const y1 = Math.min(info.height, (Math.ceil(bottom) + 1) & ~1);
  const nKeys = cal.keys.length;
  const cap = info.frames + 16;
  const times = new Float64Array(cap);
  const lab = new Float32Array(cap * nKeys * 3);
  const px = [0, 0, 0];
  let n = 0;
  for await (const f of decodeFrames(path, { crop: { x: 0, y: y0, w: info.width, h: y1 - y0 } })) {
    if (n >= cap) break;
    const view = rgbaView({ width: f.width, height: f.height, data: f.data }, 0, y0);
    for (let k = 0; k < nKeys; k++) {
      const r = cal.keys[k].roi;
      meanRgb(view, r.x, r.y, r.x + r.w, r.y + r.h, px);
      rgbToOklab(px[0], px[1], px[2], lab, (n * nKeys + k) * 3);
    }
    times[n++] = f.t;
  }
  return { nKeys, n, times, lab, invalid: new Uint8Array(cap) };
}

export function emptyRoll(nKeys: number): RollSummary {
  return { speed: 0, speedVaries: false, direction: 1, guardBand: 0, cleanZone: { y0: 0, y1: 0 }, bars: [], laneOccluded: new Uint8Array(nKeys) };
}
