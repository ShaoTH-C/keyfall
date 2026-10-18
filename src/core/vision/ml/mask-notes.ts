// tools/ml/rollnet.py `decode` is the training copy of these rules

import type { Calibration, DetectedNote, NoteFlag } from '../../contracts.ts';
import { clusterColours, type ColourNote } from '../notes/colors.ts';
import type { NoteBuildOutput, RollImage } from '../types.ts';
import type { RollStats } from './features.ts';

export const DECODE = {
  occ: 0.5,
  onPeak: 0.35,
  splitPeak: 0.5,
  lonePeak: 0.7,
  mergeGap: 2, // output bins
  contGap: 15, // output bins
  runBins: 5,
  runOcc: 0.65,
  minBins: 1.5,
  edgeSplitPeak: 0.9,
  seamDip: 0.004,
  seamStep: 0.03,
  seamKey: 0.03,
  edgeReach: 3, // output bins
  keyLit: 0.04, // OKLab distance from idle
};

export function keyEdges(img: RollImage, n: number, stride: number): Uint8Array {
  const K = img.nKeys;
  const out = new Uint8Array(n * K);
  const r = DECODE.edgeReach;
  for (let k = 0; k < K; k++) {
    let prev = Number.isFinite(img.keyLab[k * 3]);
    for (let i = 1; i < img.bins; i++) {
      const cur = Number.isFinite(img.keyLab[(i * K + k) * 3]);
      if (cur !== prev) {
        const o = Math.floor(i / stride);
        for (let j = Math.max(0, o - r); j <= Math.min(n - 1, o + r); j++) out[j * K + k] = 1;
      }
      prev = cur;
    }
  }
  return out;
}

export interface Segment {
  key: number;
  start: number;
  end: number;
  onPeak: number;
  offPeak: number;
  restrike: boolean;
  clippedStart: boolean;
  clippedEnd: boolean;
}

function subPeak(y: Float32Array, base: number, stride: number, n: number, i: number): number {
  const at = (j: number) => (j >= 0 && j < n ? Math.max(y[base + j * stride], 1e-4) : 1e-4);
  const la = Math.log(at(i - 1));
  const lb = Math.log(at(i));
  const lc = Math.log(at(i + 1));
  const den = la - 2 * lb + lc;
  const d = den < -1e-6 ? (0.5 * (la - lc)) / den : 0;
  return i + 0.5 + Math.max(-0.5, Math.min(0.5, d));
}

function peaks(y: Float32Array, base: number, stride: number, n: number, thr: number): number[] {
  const keep: number[] = [];
  for (let i = 0; i < n; i++) {
    const v = y[base + i * stride];
    if (v < thr || (i > 0 && v < y[base + (i - 1) * stride]) || (i + 1 < n && v <= y[base + (i + 1) * stride])) continue;
    const last = keep.length - 1;
    if (last >= 0 && i - keep[last] < 2) {
      if (v > y[base + keep[last] * stride]) keep[last] = i;
      continue;
    }
    keep.push(i);
  }
  return keep;
}

// true when it cannot tell
export function seamCheck(img: RollImage, stride: number): (p: number, k: number) => boolean {
  const K = img.nKeys;
  return (p, k) => {
    const c = p * stride + stride / 2;
    const mean = (src: Float32Array, a: number, b: number, ch: number): number => {
      let s = 0;
      let m = 0;
      for (let i = Math.max(0, Math.round(c + a)); i <= Math.min(img.bins - 1, Math.round(c + b)); i++) {
        const v = src[(i * K + k) * 3 + ch];
        if (v === v) {
          s += v;
          m++;
        }
      }
      return m ? s / m : NaN;
    };
    let low = Infinity;
    for (let i = Math.max(0, Math.round(c - 2)); i <= Math.min(img.bins - 1, Math.round(c + 1)); i++) {
      const v = img.lab[(i * K + k) * 3];
      if (v !== v || img.observed[i * K + k] <= 0) return true;
      low = Math.min(low, v);
    }
    const before = mean(img.lab, -8, -3, 0);
    const after = mean(img.lab, 3, 8, 0);
    if (!(before === before && after === after)) return true;
    if (Math.min(before, after) - low >= DECODE.seamDip) return true;
    const step = Math.abs(mean(img.lab, -8, -3, 1) - mean(img.lab, 3, 8, 1)) + Math.abs(mean(img.lab, -8, -3, 2) - mean(img.lab, 3, 8, 2));
    if (step >= DECODE.seamStep) return true;
    for (const ch of [0, 1, 2]) {
      const kb = mean(img.keyLab, -8, -3, ch);
      const kc = mean(img.keyLab, -2, 1, ch);
      const ka = mean(img.keyLab, 3, 8, ch);
      if (!(kb === kb && kc === kc && ka === ka)) return true;
      if (Math.max(Math.abs(kc - kb), Math.abs(kc - ka), Math.abs(ka - kb)) >= DECODE.seamKey) return true;
    }
    return false;
  };
}

// prob is (3, n, K): occupancy, onset, offset
export function decodeSegments(prob: Float32Array, n: number, K: number, edges?: Uint8Array, seam?: (p: number, k: number) => boolean): Segment[] {
  const plane = n * K;
  const out: Segment[] = [];
  for (let k = 0; k < K; k++) {
    const occ = (i: number) => prob[i * K + k];
    const on = (i: number) => prob[plane + i * K + k];
    const off = (i: number) => prob[2 * plane + i * K + k];
    const crossing = (i: number) => {
      if (i <= 0 || i >= n) return i;
      const p = occ(i - 1);
      const q = occ(i);
      if (Math.abs(q - p) < 1e-6) return i;
      return i - 0.5 + Math.max(0, Math.min(1, (DECODE.occ - p) / (q - p)));
    };
    const runs: [number, number][] = [];
    for (let i = 0; i < n; ) {
      if (occ(i) > DECODE.occ) {
        let j = i;
        while (j < n && occ(j) > DECODE.occ) j++;
        runs.push([i, j]);
        i = j;
      } else i++;
    }
    const pk = peaks(prob, plane + k, K, n, DECODE.onPeak);
    const offPk = peaks(prob, 2 * plane + k, K, n, DECODE.onPeak);
    const merged: [number, number][] = [];
    for (const r of runs) {
      const last = merged[merged.length - 1];
      if (last && r[0] - last[1] <= DECODE.mergeGap && !pk.some((p) => p >= r[0] - 2 && p <= r[0] + 2)) last[1] = r[1];
      else merged.push([r[0], r[1]]);
    }
    const used = new Set<number>();
    const segs: Segment[] = [];
    for (const [a, b] of merged) {
      const inside = pk.filter((p) => p >= a - 2 && p < b);
      const starts: { x: number; peak: number; split: boolean }[] = [];
      let rest = inside;
      let cont: Segment | null = null;
      if (inside.length && inside[0] <= a + 2) {
        starts.push({ x: subPeak(prob, plane + k, K, n, inside[0]), peak: on(inside[0]), split: false });
        used.add(inside[0]);
        rest = inside.slice(1);
      } else {
        const prev = segs[segs.length - 1];
        let mean = 0;
        for (let i = a; i < b; i++) mean += occ(i);
        mean /= b - a;
        if (prev && a - prev.end <= DECODE.contGap) cont = prev;
        else if (a === 0 || (b - a >= DECODE.runBins && mean >= DECODE.runOcc)) starts.push({ x: crossing(a), peak: 0, split: false });
      }
      for (const p of rest) {
        const x = subPeak(prob, plane + k, K, n, p);
        const from = starts.length ? starts[starts.length - 1].x : a;
        const need = (edges && edges[p * K + k]) || (seam && on(p) < DECODE.edgeSplitPeak && !seam(p, k)) ? DECODE.edgeSplitPeak : DECODE.splitPeak;
        if (on(p) >= need && x - from >= 2) {
          starts.push({ x, peak: on(p), split: true });
          used.add(p);
        }
      }
      let end = crossing(b);
      let endPeak = 0;
      const near = offPk.filter((p) => p >= b - 3 && p <= b + 2);
      if (near.length) {
        const best = near.reduce((u, v) => (off(v) > off(u) ? v : u));
        end = subPeak(prob, 2 * plane + k, K, n, best);
        endPeak = off(best);
      }
      if (cont) {
        cont.end = starts.length ? starts[0].x : end;
        cont.offPeak = starts.length ? starts[0].peak : endPeak;
        cont.clippedEnd = !starts.length && b >= n;
      }
      starts.forEach((s, i) => {
        const last = i === starts.length - 1;
        const e = last ? end : starts[i + 1].x;
        if (e - s.x >= DECODE.minBins || on(Math.min(n - 1, Math.floor(s.x))) >= DECODE.lonePeak) {
          segs.push({ key: k, start: s.x, end: Math.max(e, s.x + 1), onPeak: s.peak, offPeak: last ? endPeak : starts[i + 1].peak, restrike: s.split || (i === 0 && !!cont), clippedStart: i === 0 && a === 0, clippedEnd: last && b >= n });
        }
      });
    }
    for (const p of pk) {
      if (used.has(p) || on(p) < DECODE.lonePeak) continue;
      const x = subPeak(prob, plane + k, K, n, p);
      if (segs.some((s) => x >= s.start - 1 && x <= s.end + 1)) continue;
      const q = offPk.find((v) => v > p && v <= p + 10);
      segs.push({ key: k, start: x, end: q !== undefined ? subPeak(prob, 2 * plane + k, K, n, q) : x + 2, onPeak: on(p), offPeak: q !== undefined ? off(q) : 0, restrike: false, clippedStart: false, clippedEnd: false });
    }
    segs.sort((u, v) => u.start - v.start);
    out.push(...segs);
  }
  return out;
}

function meanOcc(prob: Float32Array, n: number, K: number, s: Segment): number {
  const a = Math.max(0, Math.floor(s.start));
  const b = Math.min(n, Math.max(a + 1, Math.ceil(s.end)));
  let sum = 0;
  for (let i = a; i < b; i++) sum += prob[i * K + s.key];
  return sum / (b - a);
}

function idleColours(stats: RollStats, calibration: Calibration): Float32Array {
  const K = calibration.keys.length;
  const out = stats.idle.slice();
  for (const black of [false, true]) {
    const ks = calibration.keys.flatMap((k, i) => (k.black === black ? [i] : []));
    if (ks.length < 3) continue;
    const med = [0, 1, 2].map((c) => {
      const v = ks.map((k) => stats.idle[k * 3 + c]).sort((a, b) => a - b);
      return v[(v.length - 1) >> 1];
    });
    for (const k of ks) {
      if (k >= K) continue;
      const d = Math.hypot(stats.idle[k * 3] - med[0], stats.idle[k * 3 + 1] - med[1], stats.idle[k * 3 + 2] - med[2]);
      if (d > 0.05) out.set(med, k * 3);
    }
  }
  return out;
}

function noteColours(img: RollImage, idleLab: Float32Array, key: number, t0: number, t1: number): { bar: [number, number, number] | null; keyCol: [number, number, number] | null; lit: boolean } {
  const K = img.nKeys;
  const d = t1 - t0;
  const a = Math.max(0, Math.floor((t0 + 0.2 * d - img.t0) / img.dt));
  const b = Math.min(img.bins, Math.max(a + 1, Math.ceil((t1 - 0.2 * d - img.t0) / img.dt)));
  const kc = [0, 0, 0];
  const lane: number[] = [];
  let nk = 0;
  for (let i = a; i < b; i++) {
    const s = i * K + key;
    if (img.observed[s] > 0 && Number.isFinite(img.lab[s * 3])) lane.push(s);
    if (Number.isFinite(img.keyLab[s * 3])) {
      for (let c = 0; c < 3; c++) kc[c] += img.keyLab[s * 3 + c];
      nk++;
    }
  }
  let keyCol: [number, number, number] | null = null;
  let lit = false;
  if (nk) {
    const m = kc.map((v) => v / nk);
    const id = [idleLab[key * 3], idleLab[key * 3 + 1], idleLab[key * 3 + 2]];
    lit = Math.hypot(m[0] - id[0], m[1] - id[1], m[2] - id[2]) >= DECODE.keyLit;
    if (lit) keyCol = [m[0], m[1] - id[1], m[2] - id[2]];
  }
  if (!lane.length) return { bar: null, keyCol, lit };
  const chroma = (s: number) => Math.hypot(img.lab[s * 3 + 1], img.lab[s * 3 + 2]);
  lane.sort((u, v) => chroma(v) - chroma(u));
  const top = lane.slice(0, Math.max(1, Math.ceil(lane.length / 2)));
  const bar: [number, number, number] = [0, 0, 0];
  for (const s of top) for (let c = 0; c < 3; c++) bar[c] += img.lab[s * 3 + c] / top.length;
  return { bar, keyCol, lit };
}

// Glow whitens white-key bars, black-key bars keep their hue
function dropWhitened(notes: ColourNote[]): void {
  const chroma = (c: [number, number, number]) => Math.hypot(c[1], c[2]);
  const grey = notes.filter((n) => n.bar && chroma(n.bar) < 0.03);
  const coloured = notes.filter((n) => n.bar && chroma(n.bar) >= 0.03);
  if (grey.length < 8 || coloured.length < 8) return;
  const greyWhite = grey.filter((n) => !n.black).length / grey.length;
  const colBlack = coloured.filter((n) => n.black).length / coloured.length;
  if (greyWhite >= 0.9 && colBlack >= 0.2) for (const n of grey) n.bar = null;
}

export function buildFromSegments(segs: Segment[], prob: Float32Array, n: number, img: RollImage, stats: RollStats, calibration: Calibration, outDt: number): NoteBuildOutput {
  const K = img.nKeys;
  const idle = idleColours(stats, calibration);
  const raw = segs.map((s) => {
    const onset = img.t0 + s.start * outDt;
    const offset = img.t0 + s.end * outDt;
    return { s, onset, offset, cov: meanOcc(prob, n, K, s), col: noteColours(img, idle, s.key, onset, offset) };
  });
  const colourNotes: ColourNote[] = raw.map((r) => ({
    pitch: calibration.keys[r.s.key].midi,
    black: calibration.keys[r.s.key].black,
    onset: r.onset,
    bar: r.col.bar,
    key: r.col.keyCol,
  }));
  dropWhitened(colourNotes);
  const colours = clusterColours(colourNotes);
  const notes: DetectedNote[] = raw.map((r, i) => {
    const flags: NoteFlag[] = [];
    if (r.s.restrike) flags.push('restrike');
    if (r.s.clippedStart) flags.push('clipped-start');
    if (r.s.clippedEnd) flags.push('clipped-end');
    if (r.cov < 0.6) flags.push('low-coverage');
    const peak = r.s.onPeak || 0.5;
    return {
      pitch: calibration.keys[r.s.key].midi,
      onset: r.onset,
      offset: r.offset,
      onsetSigma: outDt * (0.25 + 0.75 * (1 - Math.min(1, peak))),
      offsetSigma: outDt * (0.25 + 0.75 * (1 - Math.min(1, r.s.offPeak || 0.5))),
      hand: colours.hand[i],
      handConfidence: colours.handConfidence[i],
      cluster: colours.cluster[i],
      confidence: Math.max(0, Math.min(1, r.cov * (0.5 + 0.5 * Math.min(1, peak)))),
      velocity: null,
      evidence: { bar: true, keys: r.col.lit, audio: false },
      flags,
    };
  });
  notes.sort((a, b) => a.onset - b.onset || a.pitch - b.pitch);
  return { notes, clusters: colours.clusters, colorScheme: colours.scheme, warnings: [...colours.warnings] };
}
