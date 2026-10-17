import type { Hand } from '../../../../src/core/contracts.ts';
import { rng } from './degrade.ts';
import type { Piece, TruthNote } from './pieces.ts';

export interface PieceSpec {
  tempo: number;
  time: [number, number];
  bars: number;
  pickup?: number;
  triplets?: boolean;
  gate?: number;
  seed?: number;
}

const PROGRESSION = [
  [48, 52, 55],
  [43, 47, 50],
  [45, 48, 52],
  [41, 45, 48],
];

export function makePiece(spec: PieceSpec): Piece {
  const r = rng(spec.seed ?? 7);
  const [num, den] = spec.time;
  const compound = den === 8 && num % 3 === 0;
  const beatQ = compound ? 1.5 : 4 / den;
  const perBar = compound ? num / 3 : num;
  const barQ = perBar * beatQ;
  const pickup = spec.pickup ?? 0;
  const notes: { pitch: number; hand: Hand; beat: number; dur: number }[] = [];
  const simple = [[1], [0.5, 0.5], [0.5, 0.25, 0.25], [0.75, 0.25], [0.25, 0.25, 0.5]];
  const ternary = [[1.5], [1, 0.5], [0.5, 0.5, 0.5]];
  let mel = 72;
  for (let b = -pickup; b < (spec.bars - 1) * barQ - 1e-9; b += beatQ) {
    const bar = Math.max(0, Math.floor(b / barQ + 1e-9));
    const chord = PROGRESSION[bar % 4].map((p) => p + 24);
    let pat = compound ? ternary[Math.floor(r() * ternary.length)] : simple[Math.floor(r() * simple.length)];
    if (!compound && spec.triplets && r() < 0.25) pat = [1 / 3, 1 / 3, 1 / 3];
    let t = b;
    pat.forEach((d, i) => {
      mel = i === 0 ? chord[Math.floor(r() * 3)] + (r() < 0.5 ? 0 : 12) : mel + (r() < 0.5 ? 2 : -1);
      notes.push({ pitch: mel, hand: 'R', beat: t, dur: d });
      t += d;
    });
  }
  for (let bar = 0; bar < spec.bars - 1; bar++) {
    const [root, third, fifth] = PROGRESSION[bar % 4];
    const b0 = bar * barQ;
    if (compound) {
      const seq = [root, fifth, root + 12, third + 12, root + 12, fifth];
      for (let k = 0; k < perBar * 3; k++) notes.push({ pitch: seq[k % 6], hand: 'L', beat: b0 + k * 0.5, dur: 0.5 });
    } else {
      notes.push({ pitch: root - 12, hand: 'L', beat: b0, dur: beatQ });
      for (let k = 1; k < perBar; k++) for (const p of [third, fifth]) notes.push({ pitch: p, hand: 'L', beat: b0 + k * beatQ, dur: beatQ });
    }
  }
  const last = (spec.bars - 1) * barQ;
  for (const p of [36, 48, 64, 67, 72]) notes.push({ pitch: p, hand: p < 60 ? 'L' : 'R', beat: last, dur: barQ });
  const spq = 60 / spec.tempo;
  const gate = spec.gate ?? 0.95;
  const truth: TruthNote[] = notes
    .map((n) => {
      const onset = (n.beat + pickup) * spq;
      return { ...n, onset, offset: onset + n.dur * spq * gate };
    })
    .sort((a, b) => a.onset - b.onset || a.pitch - b.pitch);
  return {
    name: `${spec.time.join('/')}@${spec.tempo}`,
    tempo: spec.tempo,
    time: spec.time,
    pickup,
    measures: spec.bars,
    humanizeMs: 0,
    drift: 0,
    legato: gate,
    notes: truth,
  };
}
