import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { TPQ } from '../../../src/core/contracts.ts';
import type { VisionResult } from '../../../src/core/contracts.ts';
import { engrave } from '../../../src/core/notation/engrave/index.ts';
import { buildScore } from '../../../src/core/notation/index.ts';

const dir = fileURLToPath(new URL('../../eval/.cache/vision/real/', import.meta.url));
const uploads = ['yt-kzVKNVEeu7k', 'bili-BV1zvcXzAEqe'].filter((n) => existsSync(`${dir}${n}.json`));

describe.skipIf(!uploads.length)('real target from cached vision', () => {
  for (const name of uploads) {
    it(`${name}: quarter = 80, 4/4, F# major, sixteenth writing, few tuplets and second voices`, () => {
      const notes = (JSON.parse(readFileSync(`${dir}${name}.json`, 'utf8')) as { result: VisionResult }).result.notes;
      const r = buildScore(notes, { title: 'Blue, Summertime Blue.' });
      expect(r.summary.tempo).toBe(80);
      expect(r.summary.timeSignature).toEqual([4, 4]);
      expect(r.summary.keyFifths).toBe(6);
      expect(r.summary.regime).toBe('quantised');
      const onsets = [...new Set(r.model.notes.map((n) => n.start))];
      expect(onsets.filter((t) => t % (TPQ / 4) === 0).length / onsets.length).toBeGreaterThan(0.95);
      expect(r.model.notes.filter((n) => n.voice === 2).length / r.model.notes.length).toBeLessThan(0.15);
      const score = engrave(r.model);
      let tuplets = 0;
      let short = 0;
      for (const m of score.measures) {
        for (const st of m.staves) {
          for (const v of st.voices) {
            for (const e of v.events) {
              if (e.tuplet?.first) tuplets++;
              if (e.kind === 'rest' && (e.type === '32nd' || e.type === '64th' || e.type === '128th')) short++;
            }
          }
        }
      }
      expect(tuplets).toBeLessThan(30);
      expect(short).toBe(0);
    });
  }
});
