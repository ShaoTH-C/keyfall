import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { TPQ } from '../../../../src/core/contracts.ts';
import type { VisionResult } from '../../../../src/core/contracts.ts';
import { engrave } from '../../../../src/core/notation/engrave/index.ts';
import { buildScore } from '../../../../src/core/notation/index.ts';
import { assignVoices } from '../../../../src/core/notation/pitch/voices.ts';
import type { VoiceNote } from '../../../../src/core/notation/pitch/voices.ts';

const Q = TPQ;
const d = (spec: [number, number, number][]): VoiceNote[] => spec.map(([pitch, s, len]) => ({ pitch, start: Math.round(s * Q), end: Math.round((s + len) * Q) }));
const run = (pitches: number[], from: number, step: number): [number, number, number][] => pitches.map((p, k) => [p, from + k * step, step]);
const span = (from: number, n: number) => Array.from({ length: n }, (_, k) => from + k);
const bar4 = (t: number) => Math.floor(t / (4 * Q));

function overlaps(notes: VoiceNote[], r: ReturnType<typeof assignVoices>): number {
  let bad = 0;
  for (const voice of [1, 2]) {
    const idx = notes.map((_, i) => i).filter((i) => !r.dropped[i] && r.voice[i] === voice);
    idx.sort((a, b) => notes[a].start - notes[b].start);
    for (let k = 1; k < idx.length; k++) {
      const [a, b] = [idx[k - 1], idx[k]];
      if (notes[a].start === notes[b].start ? r.end[a] !== r.end[b] : r.end[a] > notes[b].start) bad++;
    }
  }
  return bad;
}

const BAR68 = d([
  [78, -0.25, 0.75], [66, 0, 2], [63, 0, 2], [78, 1, 0.75], [85, 1.75, 0.5], [71, 1.75, 1.25], [78, 2, 1], [75, 2, 1], [82, 2.25, 0.25], [80, 2.5, 1],
  [66, 3, 1 / 6], [68, 3 + 1 / 6, 1 / 6], [69, 3 + 1 / 3, 1 / 6], [78, 3.5, 1.5], [71, 3.5, 1 / 8], [73, 3.625, 1 / 8], [74, 3.75, 1 / 8], [76, 3.875, 1 / 8],
  [74, 4, 1], [66, 4, 1], [69, 5, 1], [62, 5, 1], [81, 6, 0.5], [78, 6, 0.5], [74, 6, 0.5],
]);

describe('fast inner runs', () => {
  it('a melody note held over a fast inner run or struck in it keeps its value, and the run stays voice 2', () => {
    const cases: [VoiceNote[], number[], number[]][] = [
      [BAR68, [10, 11, 12, 14, 15, 16, 17], [9, 13]],
      [d([[76, 0, 4], [57, 0, 1], ...run([60, 62, 64, 65, 67, 69], 1, 1 / 6), [71, 2, 2]]), span(2, 6), [0]],
      [d([[84, 0, 3], [79, 0, 3], ...run([76, 74, 72, 71, 69], 1, 1 / 6), [67, 2, 1], [72, 3, 1]]), span(2, 5), [0, 1]],
      [d([[81, 0, 2], ...run([64, 65, 67, 69, 71, 72], 0.5, 1 / 8), [79, 2, 2]]), span(1, 6), [0]],
      [d([[79, 0, 0.5], [81, 0.5, 0.5], [83, 1, 1], ...run([60, 62, 64, 65, 67, 69, 71, 72], 0, 1 / 8), [64, 1, 1]]), span(3, 8), [0, 1]],
      [d([[84, 0, 1], [83, 1, 0.5], [81, 1.5, 0.5], [79, 2, 2], ...run([64, 65, 67, 69, 71, 72, 74, 76], 1, 1 / 8), [72, 2, 2]]), span(4, 8), [1, 2]],
      [d([[79, 0, 1], [77, 1, 2.5], [55, 1, 0.5], ...run([60, 62, 64, 65, 67, 65, 64, 62, 60], 1.5, 1 / 8), [76, 3.5, 0.5], [60, 3, 1]]), span(3, 9), [1]],
    ];
    for (const [notes, inner, melody] of cases) {
      const r = assignVoices(notes, 2, Q, undefined, bar4);
      expect(overlaps(notes, r)).toBe(0);
      expect(inner.map((i) => r.voice[i])).toEqual(inner.map(() => 2));
      expect(melody.map((i) => [r.voice[i], r.end[i]])).toEqual(melody.map((i) => [1, notes[i].end]));
    }
  });
});

const cache = fileURLToPath(new URL('../../../eval/.cache/vision/', import.meta.url));
const cases = ['real', 'real-learned'].flatMap((kind) => ['yt-kzVKNVEeu7k', 'bili-BV1zvcXzAEqe'].map((name) => ({ kind, name, file: `${cache}${kind}/${name}.json` }))).filter((c) => existsSync(c.file));

describe.skipIf(!cases.length)('real target bar 68', () => {
  for (const { kind, name, file } of cases) {
    it(`${kind} ${name}: the run is one beamed figure in one voice and F#5 sounds on bar 69's downbeat`, () => {
      const notes = (JSON.parse(readFileSync(file, 'utf8')) as { result: VisionResult }).result.notes;
      const m = buildScore(notes, { title: 't' }).model;
      const beat4 = 67 * 4 * Q + 3 * Q;
      const bar69 = beat4 + Q;
      const figure = [66, 68, 69, 71, 73, 74, 76].map((p) => m.notes.find((n) => n.staff === 1 && n.pitch === p && n.start >= beat4 && n.start < bar69));
      const voice = figure[0]?.voice;
      expect(figure.map((n) => n?.voice)).toEqual(figure.map(() => voice));
      expect(m.notes.some((n) => n.staff === 1 && n.pitch === 78 && n.start <= bar69 && n.end > bar69)).toBe(true);
      const events = engrave(m).measures.find((x) => x.number === 68)!.staves[0].voices.find((v) => v.voice === voice)!.events.filter((e) => e.kind === 'chord' && e.start >= beat4);
      expect(events.map((e) => e.beams[0])).toEqual(['begin', ...events.slice(2).map(() => 'continue'), 'end']);
      expect(events.length).toBe(7);
    });
  }
});
