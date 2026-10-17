import type { Hand, NoteInput } from '../../../../src/core/contracts.ts';
import type { Piece } from './pieces.ts';

export interface Degradation {
  fps?: number;
  jitterMs?: number;
  gate?: [number, number];
  mergeSame?: boolean;
  dropout?: number;
  handSwap?: number;
  noHands?: boolean;
  drift?: { depth: number; period: number; rit?: number };
  reportSigma?: boolean;
  cut?: boolean;
  seed?: number;
}

export interface Degraded {
  input: NoteInput[];
  truth: number[];
  durValid: boolean[];
}

export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gauss(r: () => number): number {
  return Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
}

function warp(p: Piece, d: NonNullable<Degradation['drift']>): (b: number) => number {
  const spb = 60 / p.tempo;
  const start = -p.pickup;
  const end = Math.max(...p.notes.map((n) => n.beat + n.dur));
  const ritFrom = end - 4;
  const step = 1 / 48;
  const xs: number[] = [];
  let t = 0;
  for (let b = start; b <= end + 1e-9; b += step) {
    xs.push(t);
    let rate = 1 + d.depth * Math.sin((2 * Math.PI * (b - start)) / d.period);
    if (d.rit && b > ritFrom) rate *= 1 - (d.rit * (b - ritFrom)) / 4;
    t += step * spb / rate;
  }
  return (b) => {
    const x = (b - start) / step;
    const i = Math.min(xs.length - 2, Math.max(0, Math.floor(x)));
    return xs[i] + (x - i) * (xs[i + 1] - xs[i]);
  };
}

export function degrade(p: Piece, d: Degradation = {}): Degraded {
  const r = rng(d.seed ?? 1);
  const w = d.drift ? warp(p, d.drift) : null;
  let notes = p.notes.map((n, i) => {
    let on = n.onset;
    let off = n.offset;
    if (w) {
      on = w(n.beat);
      off = on + (w(n.beat + n.dur) - on) * ((n.offset - n.onset) / ((n.dur * 60) / p.tempo));
    }
    return { i, pitch: n.pitch, hand: n.hand as Hand | null, on, off, valid: true };
  });
  if (d.gate) {
    const [g0, g1] = d.gate;
    for (const n of notes) n.off = n.on + (n.off - n.on) * (g0 + (g1 - g0) * r());
  }
  if (d.jitterMs) {
    const s = d.jitterMs / 1000;
    for (const n of notes) {
      n.on += s * gauss(r);
      n.off = Math.max(n.on + 0.01, n.off + s * gauss(r));
    }
  }
  if (d.fps) {
    const f = d.fps;
    const ph = r() / f;
    const q = (t: number) => Math.ceil((t - ph) * f - 1e-9) / f + ph;
    for (const n of notes) {
      n.on = q(n.on);
      n.off = Math.max(n.on + 1 / f, q(n.off));
    }
  }
  if (d.mergeSame) {
    const gap = d.fps ? 1 / d.fps + 1e-6 : 0.02;
    const byPitch = [...notes].sort((a, b) => a.pitch - b.pitch || a.on - b.on);
    const gone = new Set<number>();
    for (let k = 0; k + 1 < byPitch.length; k++) {
      const a = byPitch[k];
      const b = byPitch[k + 1];
      if (a.pitch === b.pitch && !gone.has(a.i) && b.on - a.off < gap && b.on > a.on) {
        a.off = Math.max(a.off, b.off);
        a.valid = false;
        gone.add(b.i);
        byPitch[k + 1] = a;
      }
    }
    notes = notes.filter((n) => !gone.has(n.i));
  }
  if (d.dropout) notes = notes.filter(() => r() >= d.dropout!);
  if (d.handSwap) for (const n of notes) if (r() < d.handSwap) n.hand = n.hand === 'L' ? 'R' : 'L';
  if (d.noHands) for (const n of notes) n.hand = null;
  if (d.cut) {
    const t0 = Math.min(...notes.map((n) => n.on));
    const t1 = Math.max(...notes.map((n) => n.on));
    const a = t0 + (0.1 + 0.2 * r()) * (t1 - t0);
    const b = t0 + (0.7 + 0.2 * r()) * (t1 - t0);
    notes = notes.filter((n) => n.on >= a && n.on <= b);
    for (const n of notes) {
      n.valid = n.valid && n.off <= b + 0.2;
      n.on -= a;
      n.off = Math.min(n.off, b + 0.2) - a;
    }
  }
  const sigma = d.reportSigma ? (d.fps ? 1 / (d.fps * Math.sqrt(12)) : (d.jitterMs ?? 0) / 1000 || undefined) : undefined;
  notes.sort((a, b) => a.on - b.on || a.pitch - b.pitch);
  return {
    input: notes.map((n) => ({ pitch: n.pitch, onset: n.on, offset: n.off, hand: n.hand, onsetSigma: sigma })),
    truth: notes.map((n) => n.i),
    durValid: notes.map((n) => n.valid),
  };
}
