import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { TPQ } from '../../../../src/core/contracts.ts';
import type { NoteInput, VisionResult } from '../../../../src/core/contracts.ts';
import { engrave } from '../../../../src/core/notation/engrave/index.ts';
import { buildScore } from '../../../../src/core/notation/index.ts';
import { analyzeRhythm } from '../../../../src/core/notation/rhythm/index.ts';
import { primePrior, quantize } from '../../../../src/core/notation/rhythm/quantize.ts';
import type { QuantSpec } from '../../../../src/core/notation/rhythm/quantize.ts';
import { degrade, rng } from './degrade.ts';
import { makePiece } from './fixtures.ts';

const NOISY: QuantSpec = { subdivs: [1, 2, 3, 4, 6], beatPrior: primePrior(1.5), depthWeight: 1, switchCost: 1, support: { base: [1, 2, 4], min: 2 } };
const SIXTEENTH = TPQ / 4;
const q = (phases: number[], spec = NOISY, beat = 0.75) => {
  const x = phases.map((p) => 1 + p);
  return quantize(x, x.map(() => 0.01), () => beat, spec, 12);
};

describe('tuplet support', () => {
  it('two onsets on one tuplet slot are one support; onsets on two slots still buy the grid', () => {
    const split = q([0.0066, 0.495, 0.5917, 0.6575]);
    expect(split.sub.get(1)).toBe(4);
    expect(Array.from(split.u)).toEqual([12, 18, 18, 21]);
    expect(q([0, 1 / 3 - 0.01, 2 / 3 + 0.01]).sub.get(1)).toBe(3);
    expect(q([0, 0.5, 2 / 3 - 0.01, 5 / 6 + 0.01]).sub.get(1)).toBe(6);
  });

  it('a compound beat counts its duplet slots the same way', () => {
    const COMPOUND: QuantSpec = { ...NOISY, beatPrior: primePrior(1.5, 3), support: { base: [1, 3, 6], min: 2 } };
    expect(q([0, 0.25 - 0.004, 0.25 + 0.004], COMPOUND, 1.125).sub.get(1)).toBe(3);
    expect(q([0, 0.25 + 0.01, 0.75 - 0.01], COMPOUND, 1.125).sub.get(1)).toBe(4);
  });

  it('the cost: a shuffle note struck by both hands as two events supports the triplet once, like one event', () => {
    const twice = q([0, 2 / 3 - 0.0053, 2 / 3 + 0.0053]);
    expect(twice.sub.get(1)).toBe(4);
    expect(Array.from(twice.u)).toEqual([12, 21, 21]);
    expect(q([0, 2 / 3]).sub.get(1)).toBe(4);
  });

  it('a held note split into pieces around a triplet slot stays on the sixteenth grid', () => {
    for (const seed of [2, 3, 4]) {
      const piece = makePiece({ tempo: 80, time: [4, 4], bars: 16, seed });
      const input: NoteInput[] = degrade(piece, { seed, jitterMs: 15, gate: [0.85, 1] }).input.map((n) => ({ ...n, onsetSigma: 0.002 }));
      const r0 = rng(seed + 30);
      const t0 = piece.notes[0].onset;
      const beat = 0.75;
      const pieces: number[] = [];
      for (const b of [6, 17, 29, 42, 51]) {
        const t = t0 + b * beat + 0.004 * (r0() - 0.5);
        const parts: [number, number][] = [[0.5, 0.595], [0.625, 0.67], [0.7, 0.95]];
        for (const [a, z] of parts) pieces.push(input.push({ pitch: 98, onset: t + a * beat, offset: t + z * beat, hand: 'R', onsetSigma: 0.002 }) - 1);
      }
      const r = analyzeRhythm(input, { title: 't' });
      expect(r.notes.filter((n) => n.start % SIXTEENTH !== 0)).toEqual([]);
      const ids = new Set(pieces);
      expect(new Set(r.notes.filter((n) => ids.has(n.id)).map((n) => (n.start % TPQ) / TPQ))).toEqual(new Set([0.5, 0.75]));
    }
  });
});

const cache = fileURLToPath(new URL('../../../eval/.cache/vision/', import.meta.url));
const cases = ['real', 'real-learned'].flatMap((kind) => ['yt-kzVKNVEeu7k', 'bili-BV1zvcXzAEqe'].map((name) => ({ kind, name, file: `${cache}${kind}/${name}.json` }))).filter((c) => existsSync(c.file));

describe.skipIf(!cases.length)('real target tuplets', () => {
  for (const { kind, name, file } of cases) {
    it(`${kind} ${name}: bar 9 is plain sixteenths; the sextuplet runs of bars 96-97 stay`, () => {
      const notes = (JSON.parse(readFileSync(file, 'utf8')) as { result: VisionResult }).result.notes;
      const r = buildScore(notes, { title: 't' });
      const bar = 4 * TPQ;
      expect(r.model.notes.filter((n) => n.start >= 8 * bar && n.start < 9 * bar && n.start % SIXTEENTH !== 0)).toEqual([]);
      const tuplets = new Map<number, number>();
      for (const m of engrave(r.model).measures) {
        for (const st of m.staves) for (const v of st.voices) for (const e of v.events) if (e.tuplet?.first) tuplets.set(m.number, (tuplets.get(m.number) ?? 0) + 1);
      }
      expect(tuplets.has(9)).toBe(false);
      expect(tuplets.get(96)).toBe(4);
      expect(tuplets.get(97)).toBeGreaterThanOrEqual(1);
    });
  }
});
