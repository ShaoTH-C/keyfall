import type { Rect, RgbaImage } from '../frame.ts';

export interface KeyGeom {
  midi: number;
  black: boolean;
  x0: number;
  x1: number;
  roi: Rect;
  lane: { x0: number; x1: number };
}

export interface Calibration {
  frameWidth: number;
  frameHeight: number;
  keyboard: Rect;
  // first row of the keys, bars end here
  hitY: number;
  blackBottomY: number;
  waterfall: Rect;
  lowest: number;
  highest: number;
  whiteWidth: number;
  keys: KeyGeom[];
  confidence: number;
  rangeConfidence: number;
  source: 'auto' | 'manual';
  notes: string[];
}

export interface DetectOptions {
  lowest?: number;
  minWhiteKeys?: number;
}

export type DetectResult =
  | { ok: true; calibration: Calibration }
  | { ok: false; reason: string; notes: string[] };

const WHITE_PCS = new Set([0, 2, 4, 5, 7, 9, 11]);
const BLACK_AFTER_LETTER = [true, true, false, true, true, true, false]; // C D E F G A B
const LETTER_PC = [0, 2, 4, 5, 7, 9, 11];
const LETTER_NAMES = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
// in white-key widths, mean of three measured renderers
const DEFAULT_BLACK_OFFSET: Record<number, number> = { 1: -0.071, 3: 0.105, 6: -0.133, 8: 0.016, 10: 0.145 };
export const DEFAULT_BLACK_WIDTH = 0.6;

const STANDARD: { whites: number; letter: number; lowest: number; name: string }[] = [
  { whites: 52, letter: 5, lowest: 21, name: '88 keys A0-C8' },
  { whites: 45, letter: 2, lowest: 28, name: '76 keys E1-G7' },
  { whites: 36, letter: 0, lowest: 36, name: '61 keys C2-C7' },
  { whites: 29, letter: 0, lowest: 36, name: '49 keys C2-C6' },
  { whites: 22, letter: 0, lowest: 48, name: '37 keys C3-C6' },
  { whites: 15, letter: 0, lowest: 48, name: '25 keys C3-C5' },
];

export function medianImage(frames: RgbaImage[]): RgbaImage {
  if (frames.length === 1) return frames[0];
  const { width, height } = frames[0];
  const n = width * height * 4;
  const out = new Uint8Array(n);
  const k = frames.length;
  const buf = new Uint8Array(k);
  const mid = k >> 1;
  for (let i = 0; i < n; i++) {
    if ((i & 3) === 3) {
      out[i] = 255;
      continue;
    }
    for (let j = 0; j < k; j++) {
      const v = frames[j].data[i];
      let m = j - 1;
      while (m >= 0 && buf[m] > v) {
        buf[m + 1] = buf[m];
        m--;
      }
      buf[m + 1] = v;
    }
    out[i] = buf[mid];
  }
  return { width, height, data: out };
}

interface Run {
  a: number;
  b: number; // exclusive
}

function rowRuns(L: Float32Array, w: number, y: number, thr: number, maxW: number): Run[] {
  const runs: Run[] = [];
  const o = y * w;
  let s = -1;
  for (let x = 0; x <= w; x++) {
    const dark = x < w && L[o + x] < thr;
    if (dark && s < 0) s = x;
    else if (!dark && s >= 0) {
      const len = x - s;
      if (len >= 2 && len <= maxW && s > 0 && x < w) runs.push({ a: s, b: x });
      s = -1;
    }
  }
  return runs;
}

function median(xs: number[]): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

const rowHist = new Uint32Array(256);

function rowPercentiles(L: Float32Array, w: number, y: number): [number, number] {
  rowHist.fill(0);
  const o = y * w;
  for (let x = 0; x < w; x++) rowHist[L[o + x] | 0]++;
  const lo = Math.floor(0.1 * (w - 1));
  const hi = Math.floor(0.9 * (w - 1));
  let acc = 0;
  let p10 = -1;
  let p90 = 255;
  for (let v = 0; v < 256; v++) {
    acc += rowHist[v];
    if (p10 < 0 && acc > lo) p10 = v;
    if (acc > hi) {
      p90 = v;
      break;
    }
  }
  return [p10, p90];
}

interface Band {
  y0: number;
  y1: number; // inclusive
  runs: Run[];
  thr: number;
}

function uniformRuns(runs: Run[]): Run[] {
  if (runs.length < 5) return [];
  const mw = median(runs.map((r) => r.b - r.a));
  return runs.filter((r) => {
    const len = r.b - r.a;
    return len >= mw * 0.6 && len <= mw * 1.5;
  });
}

function findBlackBand(L: Float32Array, w: number, h: number, minRuns: number): Band | null {
  const rowRunsCache: (Run[] | null)[] = new Array(h).fill(null);
  const rowThr = new Float32Array(h);
  const good = new Uint8Array(h);
  for (let y = 0; y < h; y++) {
    const [p10, p90] = rowPercentiles(L, w, y);
    if (p90 - p10 < 70 || p90 < 140) continue;
    const thr = (p10 + p90) / 2;
    rowThr[y] = thr;
    const runs = uniformRuns(rowRuns(L, w, y, thr, Math.max(4, w / 12)));
    if (runs.length >= minRuns) {
      rowRunsCache[y] = runs;
      good[y] = 1;
    }
  }
  const consistent = (r1: Run[], r2: Run[]) => {
    let hit = 0;
    let j = 0;
    for (const r of r1) {
      const c = (r.a + r.b) / 2;
      while (j < r2.length && (r2[j].a + r2[j].b) / 2 < c - 2) j++;
      if (j < r2.length && Math.abs((r2[j].a + r2[j].b) / 2 - c) <= 2) hit++;
    }
    return hit >= 0.75 * Math.min(r1.length, r2.length);
  };
  let best: Band | null = null;
  let bestScore = 0;
  let y = 0;
  while (y < h) {
    if (!good[y]) {
      y++;
      continue;
    }
    let y1 = y;
    while (y1 + 1 < h && good[y1 + 1] && consistent(rowRunsCache[y1] as Run[], rowRunsCache[y1 + 1] as Run[])) y1++;
    const rows = y1 - y + 1;
    if (rows >= 4) {
      const mid = (y + y1) >> 1;
      const runs = rowRunsCache[mid] as Run[];
      const score = rows * runs.length;
      if (score > bestScore) {
        bestScore = score;
        best = { y0: y, y1, runs, thr: rowThr[mid] };
      }
    }
    y = y1 + 1;
  }
  return best;
}

function brightFraction(L: Float32Array, w: number, y: number, x0: number, x1: number, thr: number): number {
  let n = 0;
  for (let x = x0; x < x1; x++) if (L[y * w + x] >= thr) n++;
  return n / Math.max(1, x1 - x0);
}

function countDips(L: Float32Array, w: number, y: number, x0: number, x1: number): number {
  let n = 0;
  const o = y * w;
  for (let x = Math.max(2, x0); x < Math.min(w - 2, x1); x++) {
    const v = L[o + x];
    if (v <= L[o + x - 1] && v < L[o + x + 1] && Math.max(L[o + x - 2], L[o + x + 2]) - v > 18) n++;
  }
  return n;
}

function periodOf(sig: Float64Array, minLag: number, maxLag: number): number {
  const n = sig.length;
  let mean = 0;
  for (let i = 0; i < n; i++) mean += sig[i];
  mean /= n;
  const ac = new Float64Array(maxLag + 2);
  for (let lag = minLag - 1; lag <= maxLag + 1; lag++) {
    let s = 0;
    for (let i = 0; i + lag < n; i++) s += (sig[i] - mean) * (sig[i + lag] - mean);
    ac[lag] = s / (n - lag);
  }
  // First local maximum over half the global one, to avoid 2w
  let gmax = -Infinity;
  for (let lag = minLag; lag <= maxLag; lag++) gmax = Math.max(gmax, ac[lag]);
  for (let lag = minLag; lag <= maxLag; lag++) {
    if (ac[lag] >= 0.5 * gmax && ac[lag] >= ac[lag - 1] && ac[lag] >= ac[lag + 1]) {
      const a = ac[lag - 1];
      const b = ac[lag];
      const c = ac[lag + 1];
      const den = a - 2 * b + c;
      return lag + (den !== 0 ? (0.5 * (a - c)) / den : 0);
    }
  }
  return NaN;
}

export function detectKeyboard(frames: RgbaImage[], opts: DetectOptions = {}): DetectResult {
  const notes: string[] = [];
  if (!frames.length) return { ok: false, reason: 'no frames', notes };
  const img = medianImage(frames);
  const { width: w, height: h, data } = img;
  const L = new Float32Array(w * h);
  for (let i = 0, j = 0; i < L.length; i++, j += 4) L[i] = 0.299 * data[j] + 0.587 * data[j + 1] + 0.114 * data[j + 2];

  const minWhite = opts.minWhiteKeys ?? 14;
  const band = findBlackBand(L, w, h, Math.max(6, Math.round(minWhite * 0.6)));
  if (!band) return { ok: false, reason: 'no black-key band found', notes };
  notes.push(`black band rows ${band.y0}-${band.y1}, ${band.runs.length} dark runs`);

  const runs = band.runs;
  const bwMed = median(runs.map((r) => r.b - r.a));
  const spanA = Math.max(0, Math.floor(runs[0].a - 3 * bwMed));
  const spanB = Math.min(w, Math.ceil(runs[runs.length - 1].b + 3 * bwMed));
  const brightThr = band.thr;
  const minDips = Math.max(4, Math.round(runs.length * 0.4));
  const whiteRow = (y: number) => brightFraction(L, w, y, spanA, spanB, brightThr) >= 0.6 && countDips(L, w, y, spanA, spanB) >= minDips;
  let wz0 = band.y1 + 1;
  while (wz0 < h && wz0 <= band.y1 + 3 && !whiteRow(wz0)) wz0++;
  if (wz0 >= h || !whiteRow(wz0)) return { ok: false, reason: 'no white-key zone under the black keys', notes };
  let wz1 = wz0;
  while (wz1 + 1 < h && whiteRow(wz1 + 1)) wz1++;
  const blackH = band.y1 - band.y0 + 1;
  if (wz1 - wz0 + 1 < Math.max(2, 0.12 * blackH)) return { ok: false, reason: 'white-key zone too short', notes };

  const sepRows: number[] = [];
  for (let y = Math.round(wz0 + 0.2 * (wz1 - wz0)); y <= Math.round(wz1 - 0.2 * (wz1 - wz0)); y++) sepRows.push(y);
  if (!sepRows.length) sepRows.push(wz0);
  const prof = new Float64Array(spanB - spanA);
  for (const y of sepRows) for (let x = spanA; x < spanB; x++) prof[x - spanA] += L[y * w + x] / sepRows.length;
  const rawValley = new Float64Array(prof.length);
  for (let x = 0; x < prof.length; x++) {
    let m = -Infinity;
    for (let d = -3; d <= 3; d++) {
      const v = prof[Math.min(prof.length - 1, Math.max(0, x + d))];
      if (v > m) m = v;
    }
    rawValley[x] = Math.max(0, m - prof[x]);
  }
  const valley = new Float64Array(prof.length);
  for (let x = 0; x < prof.length; x++) {
    let s = 0;
    let n = 0;
    for (let d = -2; d <= 2; d++) {
      const i = x + d;
      if (i < 0 || i >= prof.length) continue;
      const k = 3 - Math.abs(d);
      s += k * rawValley[i];
      n += k;
    }
    valley[x] = s / n;
  }
  const centers = runs.map((r) => (r.a + r.b) / 2);
  let ww = periodOf(valley, Math.max(4, Math.floor(bwMed * 1.2)), Math.max(8, Math.ceil(bwMed * 3.5)));
  if (!Number.isFinite(ww)) {
    const perOct = (centers[centers.length - 1] - centers[0]) / Math.max(1, (centers.length - 1) / 5);
    ww = perOct / 7;
    notes.push('white width from black-key spacing (no separators)');
  }

  let phaseX = 0;
  {
    let bestS = -Infinity;
    for (let d = 0; d < ww; d += 0.25) {
      let s = 0;
      for (let x = d; x < valley.length; x += ww) s += valley[Math.round(x)] ?? 0;
      if (s > bestS) {
        bestS = s;
        phaseX = d;
      }
    }
  }
  const lineVals: { k: number; v: number }[] = [];
  for (let k = 0; phaseX + k * ww < valley.length; k++) {
    const c = Math.round(phaseX + k * ww);
    let v = 0;
    for (let d = -1; d <= 1; d++) v = Math.max(v, valley[c + d] ?? 0);
    lineVals.push({ k, v });
  }
  const sortedV = lineVals.map((l) => l.v).sort((a, b) => b - a);
  const strong = median(sortedV.slice(0, Math.max(1, Math.floor(sortedV.length / 2))));
  const lines = lineVals.filter((l) => l.v >= 0.35 * strong).map((l) => l.k);
  if (lines.length < 2) return { ok: false, reason: 'no white-key separators', notes };
  let xa = spanA + phaseX + lines[0] * ww;
  let xb = spanA + phaseX + lines[lines.length - 1] * ww;
  // No outer separator when the keyboard touches the frame edge
  const yMid = Math.round((wz0 + wz1) / 2);
  const brightSpan = (a: number, b: number) => brightFraction(L, w, yMid, Math.max(0, Math.round(a)), Math.min(w, Math.round(b)), brightThr) > 0.8;
  if (xa >= 0.85 * ww && xa <= 1.15 * ww && brightSpan(0, xa)) xa = 0;
  if (w - xb >= 0.85 * ww && w - xb <= 1.15 * ww && brightSpan(xb, w)) xb = w;
  const nWhite = Math.max(1, Math.round((xb - xa) / ww));
  ww = (xb - xa) / nWhite;
  const x0 = xa;
  notes.push(`keyboard x ${xa.toFixed(1)}-${xb.toFixed(1)}, white zone rows ${wz0}-${wz1}`);
  if (nWhite < minWhite) return { ok: false, reason: `only ${nWhite} white keys`, notes };
  notes.push(`${nWhite} white keys, width ${ww.toFixed(2)}px`);

  const hasBlack = new Array<boolean>(nWhite + 1).fill(false);
  const offsetAt = new Array<number>(nWhite + 1).fill(NaN);
  const widthAt = new Array<number>(nWhite + 1).fill(NaN);
  for (const r of runs) {
    const c = (r.a + r.b) / 2;
    const b = Math.round((c - x0) / ww);
    const off = (c - x0) / ww - b;
    if (b >= 1 && b <= nWhite - 1 && Math.abs(off) < 0.4) {
      hasBlack[b] = true;
      offsetAt[b] = off;
      widthAt[b] = r.b - r.a;
    }
  }
  const scores: number[] = [];
  for (let p = 0; p < 7; p++) {
    let s = 0;
    for (let b = 1; b < nWhite; b++) {
      const expect = BLACK_AFTER_LETTER[(p + b - 1) % 7];
      if (hasBlack[b] && expect) s += 1;
      else if (hasBlack[b] && !expect) s -= 2;
    }
    scores.push(s);
  }
  const order = [...scores.keys()].sort((a, b) => scores[b] - scores[a]);
  const phase = order[0];
  const expected = Array.from({ length: nWhite - 1 }, (_, i) => BLACK_AFTER_LETTER[(phase + i) % 7]).filter(Boolean).length;
  const detected = hasBlack.filter(Boolean).length;
  const wrong = hasBlack.reduce((n, v, b) => n + (v && b >= 1 && !BLACK_AFTER_LETTER[(phase + b - 1) % 7] ? 1 : 0), 0);
  const margin = (scores[order[0]] - scores[order[1]]) / Math.max(1, expected);
  notes.push(`lowest white key letter ${LETTER_NAMES[phase]}, black keys ${detected}/${expected}, wrong ${wrong}, margin ${margin.toFixed(2)}`);
  if (detected < 0.5 * expected || margin < 0.15) return { ok: false, reason: 'black-key pattern unclear', notes };

  let lowest: number;
  let rangeConfidence: number;
  if (opts.lowest !== undefined) {
    lowest = opts.lowest;
    rangeConfidence = 1;
    if ((((lowest % 12) + 12) % 12) !== LETTER_PC[phase]) notes.push(`forced lowest ${lowest} disagrees with detected letter ${LETTER_NAMES[phase]}`);
  } else {
    const std = STANDARD.find((s) => s.whites === nWhite && s.letter === phase);
    if (std) {
      lowest = std.lowest;
      rangeConfidence = std.whites === 52 ? 0.99 : 0.8;
      notes.push(`matches standard ${std.name}`);
    } else {
      let best = NaN;
      let bestD = Infinity;
      for (let oct = 0; oct <= 8; oct++) {
        const lo = 12 * (oct + 1) + LETTER_PC[phase];
        const hi = lo + whiteSpanSemis(phase, nWhite);
        if (lo < 21 || hi > 108) continue;
        const d = Math.abs((lo + hi) / 2 - 62);
        if (d < bestD) {
          bestD = d;
          best = lo;
        }
      }
      if (!Number.isFinite(best)) return { ok: false, reason: 'keyboard does not fit the 88-key range', notes };
      lowest = best;
      rangeConfidence = 0.4;
      notes.push('non-standard keyboard: octave guessed around middle C');
    }
  }

  const offsByPc: Record<number, number[]> = {};
  const blackWidths: number[] = [];
  for (let b = 1; b < nWhite; b++) {
    if (!hasBlack[b] || !BLACK_AFTER_LETTER[(phase + b - 1) % 7]) continue;
    const pc = (LETTER_PC[(phase + b - 1) % 7] + 1) % 12;
    (offsByPc[pc] ??= []).push(offsetAt[b]);
    blackWidths.push(widthAt[b]);
  }
  const bw = median(blackWidths);
  const hitY = band.y0;
  const blackBottomY = band.y1 + 1;
  const kbBottom = wz1 + 1;
  const whiteLetterMidi = (i: number) => {
    const letter = (phase + i) % 7;
    const octaves = Math.floor((phase + i) / 7);
    return lowest + octaves * 12 + LETTER_PC[letter] - LETTER_PC[phase];
  };
  const blackGeom = new Map<number, { x0: number; x1: number }>();
  for (let b = 1; b < nWhite; b++) {
    const letter = (phase + b - 1) % 7;
    if (!BLACK_AFTER_LETTER[letter]) continue;
    const midi = whiteLetterMidi(b - 1) + 1;
    const pc = midi % 12;
    const off = hasBlack[b] ? offsetAt[b] : (offsByPc[pc] ? median(offsByPc[pc]) : DEFAULT_BLACK_OFFSET[pc]);
    const c = x0 + (b + off) * ww;
    const width = hasBlack[b] && Number.isFinite(widthAt[b]) ? widthAt[b] : bw;
    blackGeom.set(midi, { x0: c - width / 2, x1: c + width / 2 });
  }
  const keys = layoutKeys({ lowest, highest: whiteLetterMidi(nWhite - 1), x0, whiteWidth: ww, hitY, blackBottomY, kbBottom, black: blackGeom });
  const top = findVideoTop(L, w, xa, xb, hitY);
  const confidence = Math.max(0, Math.min(1, (detected / expected) * 0.6 + Math.min(1, margin) * 0.4 - wrong * 0.1));
  return {
    ok: true,
    calibration: {
      frameWidth: w,
      frameHeight: h,
      keyboard: { x: x0, y: hitY, w: nWhite * ww, h: kbBottom - hitY },
      hitY,
      blackBottomY,
      waterfall: { x: x0, y: top, w: nWhite * ww, h: Math.max(1, hitY - top) },
      lowest: keys[0].midi,
      highest: keys[keys.length - 1].midi,
      whiteWidth: ww,
      keys,
      confidence,
      rangeConfidence,
      source: 'auto',
      notes,
    },
  };
}

export interface KeyLayout {
  lowest: number;
  highest: number;
  x0: number;
  whiteWidth: number;
  hitY: number;
  blackBottomY: number;
  kbBottom: number;
  black?: Map<number, { x0: number; x1: number }>;
}

export function layoutKeys(l: KeyLayout): KeyGeom[] {
  const ww = l.whiteWidth;
  const whites: number[] = [];
  for (let m = l.lowest; m <= l.highest; m++) if (WHITE_PCS.has(((m % 12) + 12) % 12)) whites.push(m);
  const black = new Map(l.black ?? []);
  whites.forEach((m, i) => {
    const bm = m + 1;
    if (bm > l.highest || WHITE_PCS.has(bm % 12) || black.has(bm)) return;
    const c = l.x0 + (i + 1 + DEFAULT_BLACK_OFFSET[bm % 12]) * ww;
    black.set(bm, { x0: c - (DEFAULT_BLACK_WIDTH * ww) / 2, x1: c + (DEFAULT_BLACK_WIDTH * ww) / 2 });
  });
  const whiteRoiY0 = l.blackBottomY + 0.2 * (l.kbBottom - l.blackBottomY);
  const whiteRoiY1 = l.kbBottom - 0.2 * (l.kbBottom - l.blackBottomY);
  const blackRoiY0 = l.hitY + 0.25 * (l.blackBottomY - l.hitY);
  const blackRoiY1 = l.hitY + 0.8 * (l.blackBottomY - l.hitY);
  const keys: KeyGeom[] = [];
  whites.forEach((midi, i) => {
    const kx0 = l.x0 + i * ww;
    const kx1 = kx0 + ww;
    const left = black.get(midi - 1);
    const right = black.get(midi + 1);
    const laneX0 = Math.max(kx0, left ? left.x1 : kx0) + 0.08 * ww;
    const laneX1 = Math.min(kx1, right ? right.x0 : kx1) - 0.08 * ww;
    keys.push({
      midi,
      black: false,
      x0: kx0,
      x1: kx1,
      roi: { x: kx0 + 0.25 * ww, y: whiteRoiY0, w: 0.5 * ww, h: Math.max(1, whiteRoiY1 - whiteRoiY0) },
      lane: laneX1 - laneX0 >= 1 ? { x0: laneX0, x1: laneX1 } : { x0: kx0 + 0.4 * ww, x1: kx1 - 0.4 * ww },
    });
  });
  for (const [midi, g] of black) {
    const bwk = g.x1 - g.x0;
    keys.push({
      midi,
      black: true,
      x0: g.x0,
      x1: g.x1,
      roi: { x: g.x0 + 0.25 * bwk, y: blackRoiY0, w: 0.5 * bwk, h: Math.max(1, blackRoiY1 - blackRoiY0) },
      lane: { x0: g.x0 + 0.2 * bwk, x1: g.x1 - 0.2 * bwk },
    });
  }
  return keys.sort((a, b) => a.midi - b.midi);
}

function whiteSpanSemis(phase: number, nWhite: number): number {
  const lastLetter = (phase + nWhite - 1) % 7;
  const octaves = Math.floor((phase + nWhite - 1) / 7);
  return octaves * 12 + LETTER_PC[lastLetter] - LETTER_PC[phase];
}

function findVideoTop(L: Float32Array, w: number, xl: number, xr: number, hitY: number): number {
  const x0 = Math.max(0, Math.floor(xl));
  const x1 = Math.min(w, Math.ceil(xr));
  const n = x1 - x0;
  for (let y = hitY - 4; y >= 3; y--) {
    let edge = 0;
    for (let x = x0; x < x1; x++) if (Math.abs(L[y * w + x] - L[(y - 1) * w + x]) > 25) edge++;
    if (edge < 0.6 * n) continue;
    let flat = true;
    for (let yy = y - 3; yy < y && flat; yy++) {
      let m = 0;
      let m2 = 0;
      for (let x = x0; x < x1; x++) {
        const v = L[yy * w + x];
        m += v;
        m2 += v * v;
      }
      m /= n;
      if (m2 / n - m * m > 60) flat = false;
    }
    if (flat) return y;
  }
  return 0;
}

export function midiName(m: number): string {
  const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  return names[m % 12] + (Math.floor(m / 12) - 1);
}
