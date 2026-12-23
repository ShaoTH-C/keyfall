import type { Hand, NoteInput } from '../../src/core/contracts.ts';

export interface Degradation {
  fps?: number;
  jitterMs?: number;
  dropout?: number;
  merge?: number;
  mergeGap?: number;
  handSwap?: number;
  noHands?: boolean;
  seed?: number;
}

export interface SourceNote {
  pitch: number;
  onset: number;
  offset: number;
  hand?: Hand | null;
}

export interface Degraded {
  notes: NoteInput[];
  src: number[];
}

export function fnv1a(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

export function rng(seed: number): () => number {
  let a = seed >>> 0 || 0x9e3779b9;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gauss(r: () => number): number {
  const u = 1 - r();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * r());
}

export function degrade(truth: SourceNote[], d: Degradation = {}): Degraded {
  const r = rng(d.seed ?? 1);
  const gap = d.mergeGap ?? 0.06;
  const order = truth.map((_, i) => i).sort((a, b) => truth[a].onset - truth[b].onset || truth[a].pitch - truth[b].pitch);
  const out: { n: SourceNote; src: number }[] = [];
  const lastByPitch = new Map<number, { n: SourceNote; src: number }>();
  for (const i of order) {
    const t = truth[i];
    const prev = lastByPitch.get(t.pitch);
    if (d.merge && prev && t.onset - prev.n.offset <= gap && r() < d.merge) {
      prev.n = { ...prev.n, offset: Math.max(prev.n.offset, t.offset) };
      continue;
    }
    const cur = { n: { ...t }, src: i };
    out.push(cur);
    lastByPitch.set(t.pitch, cur);
  }
  const kept = d.dropout ? out.filter(() => r() >= (d.dropout as number)) : out;
  const phase = r();
  const frame = d.fps ? 1 / d.fps : 0;
  const quant = (x: number) => (d.fps ? (Math.floor(x * (d.fps as number) + phase) - phase) / (d.fps as number) : x);
  const jitter = (d.jitterMs ?? 0) / 1000;
  const sigma = Math.max(0.001, Math.hypot(jitter, frame / Math.sqrt(12)));
  const notes: NoteInput[] = [];
  const src: number[] = [];
  for (const { n, src: s } of kept) {
    let on = n.onset + (jitter ? jitter * gauss(r) : 0);
    let off = n.offset + (jitter ? jitter * gauss(r) : 0);
    on = Math.max(0, quant(on));
    off = Math.max(on + Math.max(frame, 0.01), quant(off));
    let hand: Hand | null = n.hand ?? null;
    if (hand && d.handSwap && r() < d.handSwap) hand = hand === 'L' ? 'R' : 'L';
    if (d.noHands) hand = null;
    notes.push({ pitch: n.pitch, onset: on, offset: off, hand, velocity: null, onsetSigma: sigma, confidence: 1 });
    src.push(s);
  }
  return { notes, src };
}

export const RUNGS: Record<string, Degradation> = {
  clean: {},
  fps60: { fps: 60 },
  fps30: { fps: 30 },
  'fps30-jitter8': { fps: 30, jitterMs: 8 },
  'fps30-drop3': { fps: 30, dropout: 0.03 },
  'fps30-merge': { fps: 30, merge: 0.5 },
  'fps30-swap5': { fps: 30, handSwap: 0.05 },
  'fps30-nohands': { fps: 30, noHands: true },
  'fps30-all': { fps: 30, jitterMs: 8, dropout: 0.02, merge: 0.3, handSwap: 0.03 },
};

export const RUNG_TEXT: Record<string, string> = {
  clean: 'exact',
  fps60: 'on the frames of a 60 fps video',
  fps30: 'on the frames of a 30 fps video',
  'fps30-jitter8': '30 fps, 8 ms of random shift',
  'fps30-drop3': '30 fps, 3 % of the notes missing',
  'fps30-merge': '30 fps, half of the repeated notes joined',
  'fps30-swap5': '30 fps, 5 % in the wrong hand',
  'fps30-nohands': '30 fps, no hands',
  'fps30-all': '30 fps, 8 ms of shift, 2 % missing, 30 % of the repeats joined, 3 % in the wrong hand',
};
