import { describe, expect, it } from 'vitest';
import { runCase } from '../../tools/eval/corpus.ts';
import { ffmpegAvailable } from '../../tools/eval/ffmpeg.ts';
import { loadImpl } from '../../tools/eval/stages.ts';
import { loadCorpus } from '../../tools/eval/truth.ts';
import { loadSchemas } from '../../tools/eval/xsd.ts';

const corpus = loadCorpus();
const run = !!process.env.KEYFALL_SLOW && !!corpus && ffmpegAvailable();

describe.skipIf(!run)('corpus harness end to end (KEYFALL_SLOW=1, corpus, ffmpeg)', () => {
  it('runs one case through decode, session and score without throwing', async () => {
    const c = (corpus ?? []).find((x) => x.name === 'danmaku-G') ?? (corpus ?? [])[0];
    const impl = await loadImpl();
    const r = await runCase(c, impl, { reuse: false, score: true, every: 1, format: 'i420', maxSeconds: 8, schemas: loadSchemas(), commit: 'test', code: { vision: 'test', score: 'test' } });
    expect(r.name).toBe(c.name);
    expect(['ok', 'not-implemented', 'error']).toContain(r.vision.status);
    if (r.vision.stats && r.vision.status === 'ok') {
      expect(r.vision.stats.frames).toBeGreaterThan(7 * r.video.fps);
      expect(r.vision.notes?.ref).toBeGreaterThan(0);
    }
    if (r.score.status === 'ok') expect(r.score.xml).toBeDefined();
  }, 120000);
});
