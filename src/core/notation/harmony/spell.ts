import type { ChordKind, ChordSymbol } from '../../contracts.ts';
import { STEPS, accidentalCost, diatonicSpelling, keyAlter, mod, samePc, spellAbove, spellFromTonic, spellingsOf, tonicOf } from '../pitch/theory.ts';
import type { Pc } from '../pitch/theory.ts';
import type { KeyRef } from './match.ts';
import { CHORD_TONES } from './templates.ts';

type Name = ChordSymbol['root'];

const toName = (p: Pc): Name => ({ step: STEPS[p.step], alter: p.alter as Name['alter'] });

const cost = (p: Pc, fifths: number) => (Math.abs(p.alter) > 2 ? 9 : accidentalCost(p, fifths));

function lexLess(a: number[], b: number[]): boolean {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] < b[i];
  return false;
}

function single(pc: number, fifths: number): Pc {
  const cands = spellingsOf(pc).filter((s) => Math.abs(s.alter) <= 1);
  return cands.reduce((a, b) => (cost(b, fifths) < cost(a, fifths) ? b : a));
}

// chromatic roots get the spelling with the fewest accidentals (C major: Ab, but G#dim)
export function spellChord(root: number, kind: ChordKind, bass: number | null, key: KeyRef): { root: Name; bass?: Name } {
  const pc = mod(root, 12);
  const tones = CHORD_TONES[kind];
  const pref = spellFromTonic(pc, tonicOf(key.fifths, key.mode));
  const dir = Math.sign(key.fifths);
  let best: Pc | null = null;
  let bestKey: number[] = [];
  const bassTone = bass === null ? undefined : tones.find((t) => mod(pc + t.iv, 12) === mod(bass, 12) && t.iv !== 0);
  const inKey = diatonicSpelling(pc, key.fifths);
  for (const r of inKey ? [inKey] : spellingsOf(pc)) {
    if (Math.abs(r.alter) > 1) continue;
    let c = 0;
    for (const t of tones) c += cost(spellAbove(r, t.steps, mod(pc + t.iv, 12)), key.fifths);
    if (bassTone && Math.abs(spellAbove(r, bassTone.steps, mod(bass!, 12)).alter) > 1) c += 10;
    const rank = [c, samePc(r, pref) ? 0 : 1, dir ? -dir * r.alter : 0, Math.abs(r.alter - keyAlter(key.fifths, r.step))];
    if (!best || lexLess(rank, bestKey)) {
      best = r;
      bestKey = rank;
    }
  }
  const r = best!;
  const out: { root: Name; bass?: Name } = { root: toName(r) };
  if (bass === null || mod(bass, 12) === pc) return out;
  const b = mod(bass, 12);
  const tone = tones.find((t) => mod(pc + t.iv, 12) === b);
  let s = tone ? spellAbove(r, tone.steps, b) : single(b, key.fifths);
  if (Math.abs(s.alter) > 1) s = single(b, key.fifths);
  out.bass = toName(s);
  return out;
}
