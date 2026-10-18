import type { Hand } from '../contracts.ts';

const RIGHT = /(?<![a-z])(?:r\.?\s?h\.?|right|treble|upper|droite|rechte?|rechts|destra|derecha)(?![a-z])|右手|高音/i;
const LEFT = /(?<![a-z])(?:l\.?\s?h\.?|left|bass|lower|gauche|linke|links|sinistra|izquierda)(?![a-z])|左手|低音/i;

export function handFromName(name: string): Hand | null {
  const r = RIGHT.test(name);
  const l = LEFT.test(name);
  return r === l ? null : r ? 'R' : 'L';
}

export interface NoteGroup {
  name: string;
  pitches: number[];
}

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

export function namedHands(groups: NoteGroup[], warnings: string[]): (Hand | null)[] | null {
  const hands = groups.map((g) => handFromName(g.name));
  if (!hands.includes('R') || !hands.includes('L')) return null;
  const of = (h: Hand) => mean(groups.flatMap((g, i) => (hands[i] === h ? g.pitches : [])));
  if (of('R') < of('L') - 12) warnings.push('hand names look swapped: the right-hand part sits more than an octave below the left');
  return hands;
}

export function labelByPitch(notes: { pitch: number; hand: Hand | null }[], warnings: string[]): void {
  let n = 0;
  for (const note of notes) {
    if (note.hand) continue;
    note.hand = note.pitch >= 60 ? 'R' : 'L';
    n++;
  }
  if (n) warnings.push(`${n} notes without a hand in the file split at middle C`);
}

export function pitchHands(a: NoteGroup, b: NoteGroup): [Hand, Hand] | null {
  const d = mean(a.pitches) - mean(b.pitches);
  if (!d) return null;
  return d > 0 ? ['R', 'L'] : ['L', 'R'];
}
