import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CONFIGS, evaluate, summarise } from './eval.ts';
import { loadDir } from './pieces.ts';

const media = (dir: string) => fileURLToPath(new URL(`../../../media/${dir}/`, import.meta.url));
// compose.py's tempo drift takes E and U from 75 to 220 bpm
const corpus = [...loadDir(media('corpus'), 'piece-'), ...loadDir(media('corpus-v2'), 'piece-')].filter((p) => !['piece-E', 'piece-U'].includes(p.name));

describe.skipIf(!corpus.length)('corpus pieces', () => {
  for (const name of ['exact', 'fps60', 'fps30', 'video30', 'video60nohands', 'human15', 'drift']) {
    it(name, () => {
      const rows = evaluate(corpus, CONFIGS[name]);
      for (const r of rows) {
        expect(r.meterOk, `${r.name} metre ${r.meterEst}`).toBe(true);
        expect(r.pickupOk, `${r.name} pickup ${r.pickupEst}`).toBe(true);
        if (name !== 'drift') expect(r.tempoOk, `${r.name} tempo ${r.tempoEst}`).toBe(true);
        expect(r.pos, `${r.name} positions`).toBeGreaterThanOrEqual(name === 'human15' ? 0.97 : name === 'drift' ? 0.98 : 0.99);
      }
    });
  }
});

const sweepDir = process.env.KEYFALL_RHYTHM_PIECES;
describe.skipIf(!process.env.KEYFALL_SLOW || !sweepDir || !existsSync(sweepDir))('generated sweep', () => {
  it('quantised and degraded configs stay above the targets', () => {
    const pieces = loadDir(sweepDir!, 'gen-');
    for (const name of ['exact', 'fps30', 'video30', 'human15']) {
      const s = summarise(evaluate(pieces, CONFIGS[name]));
      const [ok, n] = s.allThree.split('/').map(Number);
      expect(ok / n, `${name} ${JSON.stringify(s)}`).toBeGreaterThanOrEqual(0.9);
      expect(Number(s['pos%']), name).toBeGreaterThanOrEqual(name === 'human15' ? 90 : 93);
    }
  });
});
