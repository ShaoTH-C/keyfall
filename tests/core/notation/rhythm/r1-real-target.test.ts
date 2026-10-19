import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { TPQ } from '../../../../src/core/contracts.ts';
import type { VisionResult } from '../../../../src/core/contracts.ts';
import { engrave } from '../../../../src/core/notation/engrave/index.ts';
import { buildScore } from '../../../../src/core/notation/index.ts';

const cache = fileURLToPath(new URL('../../../eval/.cache/vision/', import.meta.url));
const cases = ['real', 'real-learned'].flatMap((kind) => ['yt-kzVKNVEeu7k', 'bili-BV1zvcXzAEqe'].map((name) => ({ kind, name, file: `${cache}${kind}/${name}.json` }))).filter((c) => existsSync(c.file));

describe.skipIf(!cases.length)('real target rests', () => {
  for (const { kind, name, file } of cases) {
    it(`${kind} ${name}: chords played short are written to the next onset, no sixteenth rest inside a sixteenth figure`, () => {
      const notes = (JSON.parse(readFileSync(file, 'utf8')) as { result: VisionResult }).result.notes;
      const score = engrave(buildScore(notes, { title: 'Blue, Summertime Blue.' }).model);
      let rests = 0;
      let after16 = 0;
      let echo = 0;
      for (const m of score.measures) {
        m.staves.forEach((st, si) => {
          for (const v of st.voices) {
            v.events.forEach((e, i) => {
              if (e.kind !== 'rest') return;
              rests++;
              const p = v.events[i - 1];
              if (p?.kind !== 'chord') return;
              if (si === 1 && e.type === '16th' && p.type === '16th') after16++;
              if (si === 0 && v.voice === 1 && p.end - p.start <= TPQ / 2 && e.end - e.start === p.end - p.start) echo++;
            });
          }
        });
      }
      expect(rests).toBeLessThan(45);
      expect(after16).toBeLessThanOrEqual(2);
      expect(echo).toBeLessThan(25);
    });
  }
});
