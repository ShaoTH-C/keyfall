import { rgbToOklab } from '../../../../src/core/color.ts';
import type { Calibration, KeyGeom } from '../../../../src/core/vision/keyboard.ts';
import type { BarRun, KeySeries, RollSummary } from '../../../../src/core/vision/types.ts';

export type Rgb = [number, number, number];

export interface SynthNote {
  pitch: number;
  onset: number;
  offset: number;
  hand?: 'L' | 'R';
  colour?: Rgb;
}

export const LH: Rgb = [255, 220, 60];
export const RH: Rgb = [70, 170, 255];
const WHITE: Rgb = [233, 233, 233];
const BLACK: Rgb = [18, 18, 22];

export const isBlack = (m: number) => [1, 3, 6, 8, 10].includes(m % 12);

export function makeCalibration(lowest = 21, highest = 108): Calibration {
  const keys: KeyGeom[] = [];
  const ww = 20;
  let x = 0;
  for (let m = lowest; m <= highest; m++) {
    if (isBlack(m)) {
      keys.push({ midi: m, black: true, x0: x - 6, x1: x + 6, roi: { x: x - 3, y: 610, w: 6, h: 40 }, lane: { x0: x - 4, x1: x + 4 } });
    } else {
      keys.push({ midi: m, black: false, x0: x, x1: x + ww, roi: { x: x + 5, y: 680, w: 10, h: 30 }, lane: { x0: x + 4, x1: x + ww - 4 } });
      x += ww;
    }
  }
  return {
    frameWidth: x,
    frameHeight: 720,
    keyboard: { x: 0, y: 600, w: x, h: 120 },
    hitY: 600,
    blackBottomY: 676,
    waterfall: { x: 0, y: 0, w: x, h: 600 },
    lowest,
    highest,
    whiteWidth: ww,
    keys,
    confidence: 1,
    rangeConfidence: 1,
    source: 'manual',
    notes: [],
  };
}

export function noteColour(n: SynthNote, shade = 0.8): Rgb {
  const c = n.colour ?? (n.hand === 'L' ? LH : RH);
  const s = isBlack(n.pitch) ? shade : 1;
  return [c[0] * s, c[1] * s, c[2] * s];
}

export interface KeyOptions {
  fps?: number;
  duration?: number;
  lit?: boolean;
  mix?: number;
  shade?: number;
  noise?: number;
  overlay?: Map<number, number>;
  bleed?: number;
  lag?: number;
  invalid?: [number, number][];
  fade?: [number, number];
  seed?: number;
}

function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export function gaussian(rand: () => number): number {
  return Math.sqrt(-2 * Math.log(rand() + 1e-12)) * Math.cos(2 * Math.PI * rand());
}

export function synthKeys(cal: Calibration, notes: SynthNote[], o: KeyOptions = {}): KeySeries {
  const fps = o.fps ?? 30;
  const duration = o.duration ?? Math.max(1, ...notes.map((n) => n.offset)) + 1;
  const mix = o.mix ?? 0.85;
  const noise = o.noise ?? 0.002;
  const rand = rng(o.seed ?? 1);
  const nKeys = cal.keys.length;
  const n = Math.round(duration * fps);
  const times = new Float64Array(n);
  const lab = new Float32Array(n * nKeys * 3);
  const invalid = new Uint8Array(n);
  const index = new Map(cal.keys.map((k, i) => [k.midi, i]));
  const lag = o.lag ?? 0;
  for (const [a, b] of o.invalid ?? []) for (let i = a; i < b && i < n; i++) invalid[i] = 1;
  const rgb = new Array<Rgb>(nKeys);
  for (let i = 0; i < n; i++) {
    const t = i / fps;
    times[i] = t;
    for (let k = 0; k < nKeys; k++) rgb[k] = [...(cal.keys[k].black ? BLACK : WHITE)] as Rgb;
    if (o.lit ?? true) {
      const sounding = new Map<number, Rgb>();
      for (const nt of notes) if (nt.onset + lag <= t && t < nt.offset + lag) sounding.set(nt.pitch, noteColour(nt, o.shade));
      for (const [p, c] of sounding) {
        const k = index.get(p);
        if (k === undefined) continue;
        const base = rgb[k];
        rgb[k] = [base[0] * (1 - mix) + c[0] * mix, base[1] * (1 - mix) + c[1] * mix, base[2] * (1 - mix) + c[2] * mix];
      }
      if (o.bleed) {
        for (const [p, c] of sounding) {
          for (const q of [p - 1, p + 1]) {
            const k = index.get(q);
            if (k === undefined || sounding.has(q)) continue;
            const base = rgb[k];
            rgb[k] = [base[0] * (1 - o.bleed) + c[0] * o.bleed, base[1] * (1 - o.bleed) + c[1] * o.bleed, base[2] * (1 - o.bleed) + c[2] * o.bleed];
          }
        }
      }
    }
    for (let k = 0; k < nKeys; k++) {
      let c = rgb[k];
      const a = o.overlay?.get(cal.keys[k].midi);
      if (a) c = [c[0] * (1 - a) + 200 * a, c[1] * (1 - a) + 200 * a, c[2] * (1 - a) + 210 * a];
      if (o.fade && i >= o.fade[0] && i < o.fade[1]) c = [c[0] * 0.4, c[1] * 0.4, c[2] * 0.4];
      if (invalid[i]) c = [rand() * 255, rand() * 255, rand() * 255];
      const off = (i * nKeys + k) * 3;
      rgbToOklab(c[0], c[1], c[2], lab, off);
      for (let ch = 0; ch < 3; ch++) lab[off + ch] += noise * gaussian(rand);
    }
  }
  return { nKeys, n, times, lab, invalid };
}

export interface BarOptions {
  colour?: boolean;
  shade?: number;
  coverage?: number;
  observations?: number;
  jitter?: number;
  seed?: number;
}

export function barsFrom(cal: Calibration, notes: SynthNote[], o: BarOptions = {}): BarRun[] {
  const index = new Map(cal.keys.map((k, i) => [k.midi, i]));
  const rand = rng(o.seed ?? 2);
  const sorted = [...notes].sort((a, b) => a.pitch - b.pitch || a.onset - b.onset);
  return sorted.map((n, i) => {
    const prev = i > 0 && sorted[i - 1].pitch === n.pitch ? sorted[i - 1] : null;
    let lab: [number, number, number] = [NaN, NaN, NaN];
    if (o.colour) {
      const c = noteColour(n, o.shade);
      const core = c.map((v) => v * 0.55 + 255 * 0.45);
      lab = rgbToOklab(core[0], core[1], core[2]) as [number, number, number];
    }
    const j = o.jitter ?? 0.002;
    return {
      key: index.get(n.pitch) as number,
      onset: n.onset + j * gaussian(rand),
      offset: n.offset + j * gaussian(rand),
      onsetSigma: 0.003,
      offsetSigma: 0.004,
      lab,
      coverage: o.coverage ?? 0.95,
      observations: o.observations ?? 30,
      junctionBefore: !!prev && n.onset - prev.offset < 0.02,
      clippedStart: false,
      clippedEnd: false,
    };
  });
}

export function bar(cal: Calibration, midi: number, onset: number, offset: number, o: Partial<BarRun> = {}): BarRun {
  return { key: cal.keys.findIndex((k) => k.midi === midi), onset, offset, onsetSigma: 0.003, offsetSigma: 0.004, lab: [NaN, NaN, NaN], coverage: 0.95, observations: 30, junctionBefore: false, clippedStart: false, clippedEnd: false, ...o };
}

export function dropFrames(ks: KeySeries, t0: number, t1: number): KeySeries {
  const keep: number[] = [];
  for (let i = 0; i < ks.n; i++) if (ks.times[i] < t0 || ks.times[i] >= t1) keep.push(i);
  const w = ks.nKeys * 3;
  const lab = new Float32Array(keep.length * w);
  keep.forEach((i, j) => lab.set(ks.lab.subarray(i * w, (i + 1) * w), j * w));
  return { nKeys: ks.nKeys, n: keep.length, times: Float64Array.from(keep, (i) => ks.times[i]), lab, invalid: Uint8Array.from(keep, (i) => ks.invalid[i]) };
}

export function makeRoll(cal: Calibration, bars: BarRun[], occluded: number[] = []): RollSummary {
  const laneOccluded = new Uint8Array(cal.keys.length);
  for (const m of occluded) laneOccluded[cal.keys.findIndex((k) => k.midi === m)] = 1;
  return { speed: 260, speedVaries: false, direction: 1, guardBand: 60, cleanZone: { y0: 40, y1: 540 }, bars, laneOccluded };
}

export function twoHandPiece(seconds = 16, seed = 3): SynthNote[] {
  const rand = rng(seed);
  const notes: SynthNote[] = [];
  const beat = 0.5;
  for (let t = 0.5; t < seconds; t += beat) {
    const lp = 36 + Math.floor(rand() * 18);
    notes.push({ pitch: lp, onset: t, offset: t + beat * (rand() < 0.5 ? 0.9 : 1.8), hand: 'L' });
    if (rand() < 0.3) notes.push({ pitch: lp + 7, onset: t, offset: t + beat * 0.9, hand: 'L' });
    const rp = 62 + Math.floor(rand() * 20);
    if (rand() < 0.25) {
      notes.push({ pitch: rp, onset: t, offset: t + beat / 2 - 0.02, hand: 'R' });
      notes.push({ pitch: rp, onset: t + beat / 2, offset: t + beat * 0.95, hand: 'R' });
    } else {
      notes.push({ pitch: rp, onset: t, offset: t + beat * 0.95, hand: 'R' });
      if (rand() < 0.3) notes.push({ pitch: rp + 4, onset: t, offset: t + beat * 0.95, hand: 'R' });
    }
  }
  const seen = new Set<string>();
  const out = notes.filter((n) => {
    const k = `${n.pitch}@${n.onset}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  out.sort((a, b) => a.pitch - b.pitch || a.onset - b.onset);
  for (let i = 1; i < out.length; i++) if (out[i].pitch === out[i - 1].pitch && out[i - 1].offset > out[i].onset - 0.03) out[i - 1].offset = out[i].onset - 0.03;
  return out.filter((n) => n.offset - n.onset > 0.05).sort((a, b) => a.onset - b.onset || a.pitch - b.pitch);
}
