import type { Spelling } from '../../contracts.ts';
import type { Accidental, EngravedEvent, Head } from './types.ts';

const SHARP_ORDER = 'FCGDAEB';

export function keyAlter(fifths: number, step: Spelling['step']): number {
  const i = SHARP_ORDER.indexOf(step);
  if (fifths > 0) return i < fifths ? 1 : 0;
  if (fifths < 0) return 6 - i < -fifths ? -1 : 0;
  return 0;
}

const NAME: Record<string, Accidental> = { '-2': 'flat-flat', '-1': 'flat', '0': 'natural', '1': 'sharp', '2': 'double-sharp' };

const keyOf = (h: Head) => h.spelling.step + h.spelling.octave;

export interface AccidentalBar {
  fifths: number;
  voices: EngravedEvent[][];
}

// a tied-over note shows no sign and does not set the bar's state
export function assignAccidentals(bars: AccidentalBar[], courtesy: boolean): void {
  let prev = new Map<string, number>();
  for (const bar of bars) {
    const state = new Map<string, number>();
    const seen = new Set<string>();
    const explicit = new Map<string, { octave: number; alter: number }>();
    const events = bar.voices.flatMap((v) => v.filter((e) => e.kind === 'chord'));
    events.sort((a, b) => a.start - b.start);
    for (let i = 0; i < events.length; ) {
      let j = i;
      while (j < events.length && events[j].start === events[i].start) j++;
      const heads = events
        .slice(i, j)
        .flatMap((e) => e.heads)
        .sort((a, b) => a.pitch - b.pitch);
      const altersAt = new Map<string, Set<number>>();
      for (const h of heads) {
        if (h.tieStop) continue;
        const k = keyOf(h);
        let s = altersAt.get(k);
        if (!s) altersAt.set(k, (s = new Set()));
        s.add(h.spelling.alter);
      }
      for (const h of heads) {
        h.accidental = undefined;
        h.cautionary = false;
        const k = keyOf(h);
        const { step, alter, octave } = h.spelling;
        if (h.tieStop) continue;
        const inForce = state.has(k) ? state.get(k)! : keyAlter(bar.fifths, step);
        if (altersAt.get(k)!.size > 1 || alter !== inForce) {
          h.accidental = NAME[alter];
        } else if (courtesy && !seen.has(k)) {
          const other = explicit.get(step);
          const afterBar = prev.has(k) && prev.get(k) !== alter;
          const otherOctave = other !== undefined && other.octave !== octave && other.alter !== alter;
          if (afterBar || otherOctave) {
            h.accidental = NAME[alter];
            h.cautionary = true;
          }
        }
      }
      for (const h of heads) {
        const k = keyOf(h);
        if (h.tieStop) {
          if (seen.has(k)) state.set(k, h.spelling.alter);
          continue;
        }
        state.set(k, h.spelling.alter);
        seen.add(k);
        if (h.accidental && !h.cautionary) explicit.set(h.spelling.step, { octave: h.spelling.octave, alter: h.spelling.alter });
      }
      i = j;
    }
    prev = new Map([...state].filter(([k, a]) => a !== keyAlter(bar.fifths, k[0] as Spelling['step'])));
  }
}
