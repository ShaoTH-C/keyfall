import { TPQ } from '../../../src/core/contracts.ts';
import type { ArrangeContext, ArrangeNote } from '../../../src/core/contracts.ts';
import { corpusPieces, pieceRhythm } from '../notation/pitch/pieces.ts';

export const Q = TPQ;

export function ctxOf(time: [number, number] = [4, 4], bpm = 100, pickupTicks = 0): ArrangeContext {
  const [num, den] = time;
  const compound = den === 8 && num % 3 === 0 && num >= 6;
  return {
    beatTicks: compound ? 1.5 * TPQ : (4 / den) * TPQ,
    barTicks: Math.round((num * 4 * TPQ) / den),
    pickupTicks,
    timeSignature: time,
    tempos: [{ tick: -pickupTicks, bpm }],
  };
}

export function notesOf(spec: [number, number, number, 1 | 2][]): ArrangeNote[] {
  return spec.map(([pitch, start, dur, staff], id) => ({ id, pitch, start: Math.round(start * TPQ), end: Math.round((start + dur) * TPQ), staff, velocity: 64 }));
}

export interface Fixture {
  name: string;
  notes: ArrangeNote[];
  ctx: ArrangeContext;
}

export function corpusFixtures(): Fixture[] {
  return corpusPieces().map(({ name, piece }) => {
    const r = pieceRhythm(piece);
    const [num, den] = r.timeSignature;
    return {
      name,
      notes: r.notes.map((n) => ({ id: n.id, pitch: n.pitch, start: n.start, end: n.end, staff: n.hand === 'L' ? 2 : 1, velocity: n.velocity })),
      ctx: { beatTicks: r.beatTicks, barTicks: Math.round((num * 4 * TPQ) / den), pickupTicks: r.pickupTicks, timeSignature: r.timeSignature, tempos: r.tempos },
    };
  });
}

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CHORDS = [
  [0, 4, 7],
  [9, 0, 4],
  [5, 9, 0],
  [7, 11, 2],
];

export function randomPiece(seed: number): Fixture {
  const r = rng(seed);
  const pick = <T,>(xs: T[]): T => xs[Math.floor(r() * xs.length)];
  const time = pick<[number, number]>([
    [4, 4],
    [3, 4],
    [6, 8],
    [2, 4],
  ]);
  const ctx = ctxOf(time, 60 + Math.floor(r() * 90), r() < 0.3 ? TPQ : 0);
  const bars = 4 + Math.floor(r() * 5);
  const out: ArrangeNote[] = [];
  const add = (pitch: number, start: number, end: number, staff: 1 | 2) => {
    if (end > start && pitch >= 21 && pitch <= 108) out.push({ id: out.length, pitch, start, end, staff, velocity: 40 + Math.floor(r() * 80) });
  };
  const from = -ctx.pickupTicks;
  const to = bars * ctx.barTicks;
  let mel = 72 + Math.floor(r() * 7);
  for (let t = from; t < to; ) {
    const d = pick([TPQ / 4, TPQ / 2, TPQ / 2, TPQ, TPQ, 2 * TPQ, TPQ / 8]);
    mel = Math.max(60, Math.min(90, mel + pick([-2, -1, 1, 2, 3, -3, 0, 7, -7, 12])));
    add(mel, t, Math.min(to, t + d), 1);
    const x = r();
    if (x < 0.15) add(mel - 12, t, Math.min(to, t + d), 1);
    else if (x < 0.35) for (const k of [3, 7, 10].slice(0, 1 + Math.floor(r() * 3))) add(mel - k - Math.floor(r() * 2), t, Math.min(to, t + d), 1);
    if (r() < 0.05) add(mel - 5, t + d / 2, Math.min(to, t + 2 * d), 1);
    t += d;
  }
  const style = pick(['broken', 'block', 'octaves', 'line', 'alberti']);
  for (let b = 0; b < bars; b++) {
    const root = 36 + Math.floor(r() * 12);
    const ch = pick(CHORDS).map((pc) => root + ((pc - (root % 12) + 12) % 12));
    const b0 = b * ctx.barTicks;
    const step = pick([TPQ / 4, TPQ / 2, TPQ / 2, TPQ]);
    for (let t = b0, k = 0; t < b0 + ctx.barTicks; t += step, k++) {
      if (style === 'broken') add([ch[0], ch[2], ch[0] + 12, ch[1] + 12][k % 4], t, t + step, 2);
      else if (style === 'alberti') add([ch[0], ch[2], ch[1], ch[2]][k % 4], t, t + step, 2);
      else if (style === 'block' && k % 2 === 0) for (const p of ch) add(p, t, t + 2 * step, 2);
      else if (style === 'octaves') {
        add(ch[0], t, t + step, 2);
        add(ch[0] + 12, t, t + step, 2);
      } else if (style === 'line') add(root + pick([0, 2, 4, 5, 7]), t, t + step, 2);
    }
    if (r() < 0.3) add(root - 12, b0, b0 + ctx.barTicks, 2);
  }
  return { name: `random-${seed}`, notes: out, ctx };
}
