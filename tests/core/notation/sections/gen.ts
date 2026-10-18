import { TPQ } from '../../../../src/core/contracts.ts';
import type { QNote, Spelling } from '../../../../src/core/contracts.ts';

export type Texture = 'sparse' | 'medium' | 'dense' | 'thick';

export interface BarNote {
  pitch: number;
  // ticks from the bar start
  off: number;
  dur: number;
  staff: 1 | 2;
}

export type Block = BarNote[][];

export const BAR = 4 * TPQ;
export const GRID = (measures: number, pickupTicks = 0) => ({ beatTicks: TPQ, barTicks: BAR, pickupTicks, measures });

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

const SCALE = [0, 2, 4, 5, 7, 9, 11];
const E = TPQ / 2;
const Q = TPQ;
const H = 2 * TPQ;

export function phrase(seed: number, bars: number, texture: Texture, o: { lhOctave?: number } = {}): Block {
  const r = rng(seed);
  const deg = () => SCALE[Math.floor(r() * 7)];
  const lo = 12 * ((o.lhOctave ?? 2) + 1);
  const out: Block = [];
  for (let b = 0; b < bars; b++) {
    const root = lo + deg();
    const third = root + 4;
    const fifth = root + 7;
    const rh = (off: number, dur: number): BarNote => ({ pitch: 60 + deg() + 12 * Math.floor(r() * 2), off, dur, staff: 1 });
    const lh = (pitch: number, off: number, dur: number): BarNote => ({ pitch, off, dur, staff: 2 });
    const notes: BarNote[] = [];
    if (texture === 'sparse') {
      notes.push(rh(0, H), rh(H, H), lh(root, 0, BAR), lh(root + 12, 0, BAR));
    } else if (texture === 'medium') {
      for (let k = 0; k < 4; k++) notes.push(rh(k * Q, Q));
      notes.push(lh(root, 0, Q), lh(third + 12, Q, Q), lh(fifth + 12, Q, Q), lh(root, H, Q), lh(third + 12, 3 * Q, Q), lh(fifth + 12, 3 * Q, Q));
    } else {
      const pattern = [root, fifth, root + 12, third + 12, fifth + 12, third + 12, root + 12, fifth];
      for (let k = 0; k < 8; k++) {
        const top = rh(k * E, E);
        notes.push(top, lh(pattern[k], k * E, E));
        if (texture === 'thick') notes.push({ ...top, pitch: top.pitch - 3 - (SCALE.includes((top.pitch - 3) % 12) ? 0 : 1) });
      }
    }
    out.push(notes);
  }
  return out;
}

export function vary(block: Block, seed: number): Block {
  const r = rng(seed);
  return block.map((bar) => {
    const idx = bar.map((n, i) => (n.staff === 1 ? i : -1)).filter((i) => i >= 0);
    if (!idx.length) return bar;
    const i = idx[Math.floor(r() * idx.length)];
    return bar.map((n, k) => (k === i ? { ...n, pitch: n.pitch + (r() < 0.5 ? 2 : -2) } : n));
  });
}

function spell(pitch: number): Spelling {
  const steps: Spelling['step'][] = ['C', 'C', 'D', 'D', 'E', 'F', 'F', 'G', 'G', 'A', 'A', 'B'];
  const sharp = [0, 1, 0, 1, 0, 0, 1, 0, 1, 0, 1, 0];
  const pc = ((pitch % 12) + 12) % 12;
  return { step: steps[pc], alter: sharp[pc] ? 1 : 0, octave: Math.floor(pitch / 12) - 1 };
}

export function assemble(blocks: Block[], extra: { pitch: number; start: number; end: number; staff: 1 | 2 }[] = []): QNote[] {
  const out: QNote[] = [];
  let bar = 0;
  for (const block of blocks) {
    for (const notes of block) {
      for (const n of notes) {
        const start = bar * BAR + n.off;
        out.push({ id: out.length, pitch: n.pitch, start, end: start + n.dur, staff: n.staff, voice: 1, velocity: 80, spelling: spell(n.pitch) });
      }
      bar++;
    }
  }
  for (const n of extra) out.push({ id: out.length, pitch: n.pitch, start: n.start, end: n.end, staff: n.staff, voice: 1, velocity: 80, spelling: spell(n.pitch) });
  return out;
}

export const barsOf = (blocks: Block[]): number => blocks.reduce((s, b) => s + b.length, 0);
