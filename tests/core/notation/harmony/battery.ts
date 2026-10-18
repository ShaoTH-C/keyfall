import { generate, TEXTURES } from './gen.ts';
import type { GenOptions, Generated } from './gen.ts';

export interface Case extends Generated {
  name: string;
  key: { fifths: number; mode: 'major' | 'minor' };
}

const MAJOR_FIFTHS = [0, -5, 2, -3, 4, -1, 6, 1, -4, 3, -2, 5];

export const PROGRESSIONS: { name: string; mode: 'major' | 'minor'; text: string; metres: [number, number][] }[] = [
  { name: 'pop', mode: 'major', text: 'C G Am Em F C F G', metres: [[4, 4], [3, 4], [6, 8]] },
  { name: 'royal-road', mode: 'major', text: 'Fmaj7 G7 Em7 Am7 Fmaj7 G7 Am Am', metres: [[4, 4], [6, 8]] },
  { name: 'jazz-half-bars', mode: 'major', text: 'Dm7:2 G7:2 Cmaj7 A7 Dm9:2 G9:2 Cmaj9:2 C6:2', metres: [[4, 4]] },
  { name: 'bass-line', mode: 'major', text: 'C G/B Am Am7/G F C/E Dm7 G7', metres: [[4, 4], [3, 4]] },
  { name: 'secondary', mode: 'major', text: 'C E7 Am A7 Dm7 G7 C C', metres: [[4, 4], [3, 4]] },
  { name: 'sus', mode: 'major', text: 'Csus4:2 C:2 Gsus4:2 G:2 Fsus2:2 F:2 Gsus4:2 G7:2', metres: [[4, 4]] },
  { name: 'chromatic', mode: 'major', text: 'C:2 C#dim7:2 Dm7:2 D#dim7:2 C/E:2 Caug:2 F:2 Fm6:2 C/G:2 G7:2 C', metres: [[4, 4]] },
  { name: 'mixture', mode: 'major', text: 'C Bb F C Ab Bb C C', metres: [[4, 4], [6, 8]] },
  { name: 'minor-pop', mode: 'minor', text: 'Am F C G Am F C E', metres: [[4, 4], [3, 4]] },
  { name: 'minor-cadence', mode: 'minor', text: 'Am Dm E7 Am Bm7b5 E7 Am Am', metres: [[4, 4], [6, 8]] },
  { name: 'lament', mode: 'minor', text: 'Am Em/G F E Am Am7/G Dm/F E7', metres: [[4, 4]] },
  { name: 'circle', mode: 'minor', text: 'Am7 Dm7 G7 Cmaj7 Fmaj7 Bm7b5 E7 Am', metres: [[4, 4], [3, 4]] },
];

export const TRANSPOSE = [0, 6, -3, 3, 5, -1, 1, 8];

export function battery(): Case[] {
  const out: Case[] = [];
  let seed = 1;
  PROGRESSIONS.forEach((p, pi) => {
    TRANSPOSE.forEach((shift, ki) => {
      p.metres.forEach((ts, mi) => {
        if (ts[0] !== 4 && /:/.test(p.text)) return;
        const texture = TEXTURES[(pi + ki + mi) % TEXTURES.length];
        const opts: GenOptions = { seed: seed++, transpose: shift, mode: p.mode, ts, texture, passing: 0.4 };
        const tonic = (((shift + (p.mode === 'minor' ? 9 : 0)) % 12) + 12) % 12;
        const fifths = MAJOR_FIFTHS[p.mode === 'minor' ? (tonic + 3) % 12 : tonic];
        out.push({ name: `${p.name} +${shift} ${ts.join('/')} ${texture}`, key: { fifths, mode: p.mode }, ...generate(p.text, opts) });
      });
    });
  });
  return out;
}
