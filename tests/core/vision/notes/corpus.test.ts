import { describe, expect, it } from 'vitest';
import { buildNotes } from '../../../../src/core/vision/notes/index.ts';
import type { BarRun } from '../../../../src/core/vision/types.ts';
import { matchNotes } from '../../../../tools/eval/metrics.ts';
import { calibrateVideo, corpusCases, corpusDir, emptyRoll, keySeriesFromVideo, loadTruth } from './corpus.ts';

const cases = corpusCases();
const run = !!process.env.KEYFALL_SLOW && cases.length > 0;

describe.skipIf(!run)('note builder on the synthetic corpus', () => {
  it.each(cases.map((c) => [c.name, c] as const))('%s', async (_name, c) => {
    const video = corpusDir + c.video;
    const cal = await calibrateVideo(video);
    const keys = await keySeriesFromVideo(video, cal);
    const { notes: truth, style } = loadTruth(c);
    const fps = Number(style.fps);
    const lit = style.lit_keys !== 'none';

    const alone = buildNotes({ calibration: cal, keys, roll: emptyRoll(cal.keys.length) });
    const m = matchNotes(truth, alone.notes);
    const m1 = matchNotes(truth, alone.notes, { onsetTol: 1.01 / fps });

    const index = new Map(cal.keys.map((k, i) => [k.midi, i]));
    const bars: BarRun[] = truth.map((n) => ({ key: index.get(n.pitch) as number, onset: n.onset, offset: n.offset, onsetSigma: 0.003, offsetSigma: 0.004, lab: [NaN, NaN, NaN], coverage: 0.95, observations: 30, junctionBefore: false, clippedStart: false, clippedEnd: false }));
    const fused = buildNotes({ calibration: cal, keys, roll: { ...emptyRoll(cal.keys.length), speed: 260, guardBand: 60, bars } });
    const f = matchNotes(truth, fused.notes);
    console.log(
      `${c.name.padEnd(13)} keys: F1 ${m.f1.toFixed(3)} P ${m.precision.toFixed(3)} R ${m.recall.toFixed(3)} F1@1frame ${m1.f1.toFixed(3)} onset med ${m.onsetErrMedianMs.toFixed(1)} ms p95 ${m.onsetErrP95Ms.toFixed(1)} ms offset med ${m.offsetErrMedianMs.toFixed(1)} ms hands ${m.handAgreement?.toFixed(3) ?? '-'} ${alone.colorScheme} | fused: F1 ${f.f1.toFixed(3)} hands ${f.handAgreement?.toFixed(3) ?? '-'}`,
    );

    if (!lit) {
      expect(alone.notes.length).toBe(0);
      expect(fused.notes.every((n) => n.evidence.bar && !n.evidence.keys)).toBe(true);
      expect(fused.warnings.some((w) => w.startsWith('keys do not light up'))).toBe(true);
      return;
    }
    expect(m.precision).toBeGreaterThan(0.98);
    expect(m.f1).toBeGreaterThan(0.95);
    expect(m1.f1).toBeGreaterThan(0.95);
    expect(m.onsetErrP95Ms).toBeLessThanOrEqual(1000 / fps / 2 + 1);
    expect(f.f1).toBeGreaterThan(0.985);
    if (style.color_mode === 'pitchclass') expect(alone.colorScheme).toBe('pitch');
    else {
      expect(alone.colorScheme).toBe('hands');
      expect(m.handAgreement).toBeGreaterThan(0.97);
    }
  }, 180_000);
});
