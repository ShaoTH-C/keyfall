import { describe, expect, it } from 'vitest';
import {
  addPrf,
  eventKey,
  matchCount,
  prf,
  scoreDynamics,
  scoreEvents,
  scorePerNote,
  scoreSections,
  scoreSlurEnds,
  scoreSlurs,
  scoreSlursContained,
  scoreWedges,
  type PlacedLevel,
  type SlurSpan,
} from '../../tools/marks-eval/score.ts';

const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const slur = (staff: 1 | 2, first: number, last: number): SlurSpan => ({ staff, first, last, notes: new Set(range(first, last)) });

describe('precision / recall', () => {
  it('leaves undefined ratios as NaN and sums as micro averages', () => {
    expect(prf(0, 0, 0)).toMatchObject({ precision: NaN, recall: NaN, f1: NaN });
    expect(prf(5, 0, 0)).toMatchObject({ precision: NaN, recall: 0, f1: 0 });
    expect(prf(0, 3, 0)).toMatchObject({ precision: 0, recall: NaN, f1: 0 });
    expect(prf(4, 4, 2)).toMatchObject({ precision: 0.5, recall: 0.5, f1: 0.5 });
    expect(addPrf(prf(4, 4, 2), prf(6, 2, 2))).toMatchObject({ truth: 10, predicted: 6, hits: 4, found: 4, recall: 0.4 });
  });

  it('matches one to one as many pairs as the allowed ones admit', () => {
    const allowed = [[0, 1], [0]];
    expect(matchCount(2, (p) => allowed[p])).toBe(2);
    expect(matchCount(3, () => [0])).toBe(1);
    expect(matchCount(2, () => [])).toBe(0);
  });
});

describe('slurs', () => {
  it('hits when each slur holds at least 70 % of the other', () => {
    const truth = [slur(1, 1, 10)];
    expect(scoreSlurs([slur(1, 1, 12)], truth)).toMatchObject({ hits: 1, found: 1 });
    expect(scoreSlurs([slur(1, 4, 13)], truth)).toMatchObject({ hits: 1 });
    expect(scoreSlurs([slur(1, 5, 14)], truth)).toMatchObject({ hits: 0 });
    expect(scoreSlurs([slur(2, 1, 10)], truth)).toMatchObject({ hits: 0 });
  });

  it('does not take a fragment of a long slur, or a long slur over a short one, for the written slur', () => {
    const long = [slur(1, 1, 40)];
    expect(scoreSlurs([slur(1, 1, 10), slur(1, 11, 20)], long)).toMatchObject({ predicted: 2, hits: 0, found: 0 });
    expect(scoreSlurs([slur(1, 1, 40)], [slur(1, 5, 6), slur(1, 9, 10)])).toMatchObject({ truth: 2, hits: 0, found: 0 });
  });

  it('pairs one to one: a slur predicted twice finds the written one once', () => {
    const r = scoreSlurs([slur(1, 1, 8), slur(1, 1, 8)], [slur(1, 1, 8)]);
    expect(r).toMatchObject({ truth: 1, predicted: 2, hits: 1, found: 1, precision: 0.5, recall: 1 });
  });

  it('keeps the first run rule: one side held at 70 %, recall from the true side, not one to one', () => {
    const truth = [slur(1, 1, 10)];
    expect(scoreSlursContained([slur(1, 1, 10)], truth)).toMatchObject({ hits: 1, found: 1 });
    expect(scoreSlursContained([slur(1, 1, 3), slur(1, 4, 6)], truth)).toMatchObject({ hits: 2, found: 0 });
    const r = scoreSlursContained([slur(1, 1, 2), slur(1, 20, 23)], [slur(1, 1, 10), slur(1, 20, 22)]);
    expect(r).toMatchObject({ truth: 2, predicted: 2, hits: 2, found: 1, precision: 1, recall: 0.5 });
  });

  it('scores ends within one onset of the staff at both ends, one to one', () => {
    const truth = [slur(1, 10, 20)];
    expect(scoreSlurEnds([slur(1, 9, 21)], truth)).toMatchObject({ hits: 1 });
    expect(scoreSlurEnds([slur(1, 10, 22)], truth)).toMatchObject({ hits: 0 });
    expect(scoreSlurEnds([slur(1, 10, 19), slur(1, 11, 20)], truth)).toMatchObject({ predicted: 2, hits: 1, found: 1 });
    expect(scoreSlurEnds([slur(1, 10, 12)], [slur(1, 10, 11)])).toMatchObject({ hits: 1 });
    expect(scoreSlurs([slur(1, 10, 12)], [slur(1, 10, 11)])).toMatchObject({ hits: 0 });
  });
});

describe('dynamics', () => {
  const bar = 3840;
  const at = (b: number, beat: number, level: PlacedLevel['level']): PlacedLevel => ({ tick: (b - 1) * bar + beat * 960, bar: b, level });
  const truth = [at(2, 0, 'p'), at(2, 2, 'f'), at(5, 0, 'mf')];

  it('matches in the same bar within one step, one to one', () => {
    const pred = [at(2, 0, 'mp'), at(2, 1, 'mp'), at(5, 0, 'ff'), at(6, 0, 'mf')];
    expect(scoreDynamics(pred, truth, 1)).toMatchObject({ truth: 3, predicted: 4, hits: 1 });
    expect(scoreDynamics(pred, truth, 0)).toMatchObject({ hits: 0 });
    expect(scoreDynamics([at(5, 3, 'mf')], truth, 0)).toMatchObject({ hits: 1, recall: 1 / 3 });
  });

  it('finds the pairing that matches the most marks', () => {
    const two = [at(2, 0, 'mp'), at(2, 2, 'f')];
    expect(scoreDynamics([at(2, 0, 'mf'), at(2, 1, 'mp')], two, 1)).toMatchObject({ hits: 2 });
    expect(scoreDynamics([at(2, 0, 'f'), at(2, 1, 'mp')], truth, 1)).toMatchObject({ hits: 2 });
  });

  it('takes a mark a beat early in the previous bar within one bar, not in the same bar', () => {
    const early = [at(4, 3, 'mf')];
    expect(scoreDynamics(early, truth, 0)).toMatchObject({ hits: 0 });
    expect(scoreDynamics(early, truth, 0, bar)).toMatchObject({ hits: 1 });
    expect(scoreDynamics([at(3, 2, 'mf')], truth, 0, bar)).toMatchObject({ hits: 0 });
    expect(scoreDynamics([at(4, 0, 'mf')], truth, 0, bar)).toMatchObject({ hits: 1 });
  });
});

describe('hairpins', () => {
  const truth = [{ start: 0, end: 1000, kind: 'crescendo' as const }];
  it('hits on the same direction with an overlap of at least half the shorter span', () => {
    expect(scoreWedges([{ start: 500, end: 2000, kind: 'crescendo' }], truth, [], 960).hairpins).toMatchObject({ hits: 1 });
    expect(scoreWedges([{ start: 800, end: 2000, kind: 'crescendo' }], truth, [], 960).hairpins).toMatchObject({ hits: 0 });
    expect(scoreWedges([{ start: 0, end: 1000, kind: 'diminuendo' }], truth, [], 960).hairpins).toMatchObject({ hits: 0 });
    expect(scoreWedges([{ start: 200, end: 300, kind: 'crescendo' }], truth, [], 960).hairpins).toMatchObject({ hits: 1 });
  });

  it('matches one to one and explains a hairpin by a text cresc. within a bar', () => {
    const r = scoreWedges(
      [
        { start: 0, end: 900, kind: 'crescendo' },
        { start: 100, end: 1000, kind: 'crescendo' },
        { start: 5000, end: 6000, kind: 'diminuendo' },
        { start: 9000, end: 9500, kind: 'crescendo' },
      ],
      truth,
      [
        { tick: 4500, kind: 'diminuendo' },
        { tick: 20000, kind: 'crescendo' },
      ],
      960,
    );
    expect(r.hairpins).toMatchObject({ truth: 1, predicted: 3, hits: 1 });
    expect(r.onText).toBe(1);
    expect(r.texts).toEqual({ truth: 2, found: 1 });
  });
});

describe('marks on notes', () => {
  const at: Record<number, [1 | 2, number]> = { 0: [1, 0], 1: [1, 0], 2: [1, 0], 3: [2, 0], 4: [1, 0], 5: [1, 480], 6: [1, 480] };
  const eventOf = (id: number) => (at[id] ? eventKey(...at[id]) : undefined);

  it('reads a staccato chord marked on its lowest note in the edition and on every note by the analyzer as one hit', () => {
    const truth = [{ id: 0, kind: 'staccato' }];
    const pred = [0, 1, 2].map((id) => ({ id, kind: 'staccato' }));
    expect(scoreEvents(pred, truth, eventOf)).toMatchObject({ truth: 1, predicted: 1, hits: 1, precision: 1, recall: 1 });
    expect(scorePerNote(pred.map((m) => `${m.id}:${m.kind}`), ['0:staccato'])).toMatchObject({ predicted: 3, hits: 1 });
  });

  it('reads an accent on the lowest note and one on the top note of the same chord as the same mark', () => {
    expect(scoreEvents([{ id: 2, kind: 'accent' }], [{ id: 0, kind: 'accent' }], eventOf)).toMatchObject({ hits: 1 });
    expect(scoreEvents([{ id: 2, kind: 'accent' }], [{ id: 0, kind: 'staccato' }], eventOf)).toMatchObject({ hits: 0 });
  });

  it('keeps the staves apart and merges the voices of one staff', () => {
    expect(scoreEvents([{ id: 3, kind: 'accent' }], [{ id: 0, kind: 'accent' }], eventOf)).toMatchObject({ hits: 0 });
    expect(scoreEvents([{ id: 4, kind: 'accent' }], [{ id: 1, kind: 'accent' }], eventOf)).toMatchObject({ hits: 1 });
    expect(scoreEvents([{ id: 5, kind: 'arpeggio' }, { id: 6, kind: 'arpeggio' }], [{ id: 0, kind: 'arpeggio' }], eventOf)).toMatchObject({ truth: 1, predicted: 1, hits: 0 });
  });

  it('leaves out notes without a position', () => {
    expect(scoreEvents([{ id: 99, kind: 'staccato' }], [{ id: 0, kind: 'staccato' }], eventOf)).toMatchObject({ predicted: 0, truth: 1 });
  });

  it('counts exact note and kind pairs once on the note level', () => {
    expect(scorePerNote(['1:staccato', '1:staccato', '2:accent', '3:tenuto'], ['1:staccato', '2:tenuto'])).toMatchObject({ truth: 2, predicted: 3, hits: 1 });
    expect(scorePerNote(['4', '5'], ['4', '5', '6'])).toMatchObject({ precision: 1, recall: 2 / 3 });
  });
});

describe('sections', () => {
  it('matches rehearsal bars within one bar, nearest first and one to one', () => {
    expect(scoreSections([8, 9, 17, 30], [8, 16, 24])).toMatchObject({ truth: 3, predicted: 4, hits: 2 });
    expect(scoreSections([9], [8])).toMatchObject({ hits: 1 });
    expect(scoreSections([10], [8])).toMatchObject({ hits: 0 });
    expect(scoreSections([], [8])).toMatchObject({ recall: 0 });
  });
});
