// the published listing says F-sharp major, 80 bpm, 4/4
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { TPQ } from '../../../src/core/contracts.ts';
import type { VisionResult } from '../../../src/core/contracts.ts';
import { engrave } from '../../../src/core/notation/engrave/index.ts';
import { buildScore } from '../../../src/core/notation/index.ts';

const cache = fileURLToPath(new URL('../../eval/.cache/vision/', import.meta.url));
const cases = ['real', 'real-learned'].flatMap((kind) => ['yt-kzVKNVEeu7k', 'bili-BV1zvcXzAEqe'].map((name) => ({ kind, name, file: `${cache}${kind}/${name}.json` }))).filter((c) => existsSync(c.file));

describe.skipIf(!cases.length)('real target from cached vision', () => {
  for (const { kind, name, file } of cases) {
    it(`${kind} ${name}: quarter = 80, 4/4, 108-111 bars, F# major, sixteenth writing, few tuplets and second voices`, () => {
      const notes = (JSON.parse(readFileSync(file, 'utf8')) as { result: VisionResult }).result.notes;
      const r = buildScore(notes, { title: 'Blue, Summertime Blue.' });
      expect(Math.abs(r.summary.tempo - 80)).toBeLessThanOrEqual(1.6);
      expect(r.summary.timeSignature).toEqual([4, 4]);
      expect(r.summary.measures).toBeGreaterThanOrEqual(108);
      expect(r.summary.measures).toBeLessThanOrEqual(111);
      expect(r.summary.keyFifths).toBe(6);
      expect(r.summary.regime).toBe('quantised');
      expect(r.alternatives[0]).toMatchObject({ tempoScale: 1, timeSignature: [4, 4] });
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
