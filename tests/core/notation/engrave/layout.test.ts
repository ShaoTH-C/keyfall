import { describe, expect, it } from 'vitest';
import { TPQ, type ScoreModel } from '../../../../src/core/contracts.ts';
import { engrave } from '../../../../src/core/notation/engrave/layout.ts';
import type { EngravedEvent, EngravedScore } from '../../../../src/core/notation/engrave/types.ts';
import { EDGE, ch, model, n } from './models.ts';

const q = (x: number) => x * TPQ;
const LETTER: Record<string, string> = { breve: 'b', whole: 'w', half: 'h', quarter: 'q', eighth: 'e', '16th': 's', '32nd': 't', '64th': 'x', '128th': 'y' };

// "3[re e e] q~ h": r rest, ~ tied on, _2 a gap of two quarters
function rhythm(events: EngravedEvent[]): string {
  return events
    .map((e) => {
      if (e.kind === 'mrest') return 'R';
      if (e.kind === 'skip') return `_${(e.end - e.start) / TPQ}`;
      let s = (e.kind === 'rest' ? 'r' : '') + LETTER[e.type!] + '.'.repeat(e.dots);
      if (e.heads[0]?.tieStart) s += '~';
      if (e.tuplet?.first) s = `${e.tuplet.actual}[${s}`;
      if (e.tuplet?.last) s += ']';
      return s;
    })
    .join(' ');
}

const ev = (s: EngravedScore, bar: number, staff: 1 | 2 = 1, voice: 1 | 2 = 1) => s.measures[bar].staves[staff - 1].voices[voice - 1]?.events ?? [];
const bars = (s: EngravedScore, staff: 1 | 2 = 1, voice: 1 | 2 = 1) => s.measures.map((_, i) => rhythm(ev(s, i, staff, voice))).join(' | ');
const beams = (events: EngravedEvent[]) =>
  events.map((e) => (e.beams.length ? e.beams.join('+').replace(/(\w+) hook/g, (_, d: string) => d.slice(0, 3)) : '.')).join(' ');
const accidentals = (s: EngravedScore, staff: 1 | 2 = 1) =>
  s.measures.map((m) =>
    m.staves[staff - 1].voices
      .flatMap((v) => v.events.flatMap((e) => e.heads))
      .map((h) => (h.accidental ? h.accidental + (h.cautionary ? '?' : '') : '-'))
      .join(' '),
  );

const edge = (name: string) => engrave(EDGE[name]());
const octaves = (s: EngravedScore, staff: 1 | 2) =>
  s.measures.flatMap((m) =>
    m.staves[staff - 1].voices.flatMap((v) =>
      v.events.flatMap((e) => [...(e.ottavaStart ? [`${e.ottavaStart > 0 ? '8va' : '8vb'} ${e.start / TPQ}`] : []), ...(e.ottavaStop ? [`stop ${e.start / TPQ}`] : [])]),
    ),
  );

describe('ties and syncopation', () => {
  it('ties across bar lines', () => {
    const s = edge('ties-over-barlines');
    expect(bars(s)).toBe('q q q q~ | q q h~ | e e h. | w');
    expect(bars(s, 2)).toBe('w | w | w~ | h h');
    expect(ev(s, 1)[0].heads[0].tieStop).toBe(true);
    expect(ev(s, 3, 2)[0].heads.every((h) => h.tieStop && !h.tieStart)).toBe(true);
  });

  it('keeps one level of syncopation and shows the half bar', () => {
    expect(bars(edge('syncopation'))).toBe('e q e q q | q h q | re q e~ e q. | rs e s q h');
  });

  it('writes dotted values with hooks on the short notes', () => {
    const s = edge('dotted');
    expect(bars(s)).toBe('q. e e. s s e. | e. s e. s e. t t q');
    expect(beams(ev(s, 0))).toBe('. . begin end+bac begin+for end');
    expect(beams(ev(s, 1)).split(' ').slice(4, 7)).toEqual(['begin', 'continue+begin+begin', 'end+end+end']);
  });
});

describe('tuplets', () => {
  const s = edge('triplets');
  it('finds triplets, quarter triplets and sextuplets from tick positions', () => {
    expect(bars(s)).toBe('3[e e e] q 3[q e] 6[s s s s s s] | 3[re e e] q~ 3[e e e~] q');
    expect(bars(s, 2)).toBe('e e e e h | 3[q q q] h');
  });

  it('brackets a tuplet unless one beam covers it', () => {
    const marks = ev(s, 0).filter((e) => e.tuplet?.first).map((e) => e.tuplet!.bracket);
    expect(marks).toEqual([false, true, false]);
    expect(ev(s, 1)[0].tuplet).toMatchObject({ actual: 3, normal: 2, normalType: 'eighth', bracket: true });
    expect(ev(s, 1, 2)[0].tuplet).toMatchObject({ actual: 3, normal: 2, normalType: 'quarter', start: q(4), end: q(6) });
  });

  it('writes quintuplets and two triplets of sixteenths', () => {
    const t = engrave(
      model({
        notes: [
          ...[0, 1, 2, 3, 4].map((i) => n('C5', i / 5, 1 / 5)),
          n('D5', 1, 1 / 6), n('E5', 1 + 1 / 6, 1 / 6), n('F5', 1 + 2 / 6, 1 / 6), n('G5', 1.5, 0.5),
          n('A5', 2, 2), n('C3', 0, 4),
        ],
      }),
    );
    expect(rhythm(ev(t, 0))).toBe('5[s s s s s] 3[s s s] e h');
    expect(beams(ev(t, 0)).split(' ').slice(5, 9)).toEqual(['begin+begin', 'continue+continue', 'continue+end', 'end']);
  });

  it('cuts a beam at the edge of a tuplet that starts or ends with a rest', () => {
    const v = edge('verovio-timing');
    expect(rhythm(ev(v, 0))).toBe('3[rs s s] s s s s 3[s s rs] h');
    expect(beams(ev(v, 0))).toBe('. begin+begin end+end begin+begin end+end begin+begin end+end begin+begin end+end . .');
  });
});

describe('voices', () => {
  const s = edge('two-voices');
  it('forces stems in two-voice bars and hides voice-2 gaps up to the bar line', () => {
    expect(rhythm(ev(s, 0, 1, 1))).toBe('h h');
    expect(rhythm(ev(s, 0, 1, 2))).toBe('e e e e q q');
    expect(ev(s, 0, 1, 1).every((e) => e.stem === 'up')).toBe(true);
    expect(ev(s, 0, 1, 2).every((e) => e.stem === 'down')).toBe(true);
    expect(rhythm(ev(s, 1, 1, 2))).toBe('_1 q e e _1');
    expect(rhythm(ev(s, 0, 2, 1))).toBe('q q h');
    expect(rhythm(ev(s, 0, 2, 2))).toBe('w');
    expect(ev(s, 1, 2, 1).every((e) => e.stem === undefined)).toBe(true);
  });

  it('turns hidden gaps inside a tuplet into rests', () => {
    const t = engrave(model({ notes: [n('C5', 0, 4), n('E4', 1 + 1 / 3, 1 / 3, { voice: 2 }), n('F4', 1 + 2 / 3, 1 / 3, { voice: 2 }), n('C3', 0, 4)] }));
    expect(rhythm(ev(t, 0, 1, 2))).toBe('_1 3[re e e] _2');
  });

  it('completes a tuplet that voice 2 leaves early', () => {
    const t = engrave(model({ notes: [n('C5', 0, 4), n('E4', 1, 1 / 3, { voice: 2 }), n('F4', 1 + 1 / 3, 1 / 3, { voice: 2 }), n('C3', 0, 4)] }));
    expect(rhythm(ev(t, 0, 1, 2))).toBe('_1 3[e e re] _2');
  });
});

describe('rests', () => {
  const s = edge('rests');
  it('splits rests by the beat hierarchy and uses whole-bar rests', () => {
    expect(bars(s)).toBe('rq h rq | e re re e rq q | R | re rs s q rh');
    expect(bars(s, 2)).toBe('q rq rq q | R | R | rq q rh');
  });

  it('never writes a two-beat rest in 3/4', () => {
    expect(bars(edge('waltz-3-4'), 2)).toBe('q q q | q q q | q rq rq | h.');
  });

  it('splits the last two eighths of a compound beat', () => {
    const t = engrave(model({ timeSignature: [6, 8], notes: [n('A4', 0, 0.5), n('B4', 1.5, 1.5), n('D3', 0, 3)] }));
    expect(rhythm(ev(t, 0))).toBe('e re re q.');
  });
});

describe('bars', () => {
  it('writes a pickup as an implicit bar 0', () => {
    const s = edge('pickup');
    expect(s.measures.map((m) => [m.number, m.implicit, m.start, m.end])).toEqual([
      [0, true, -q(1), 0],
      [1, false, 0, q(4)],
      [2, false, q(4), q(8)],
    ]);
    expect(rhythm(ev(s, 0))).toBe('e e');
    expect(beams(ev(s, 0))).toBe('begin end');
    expect(rhythm(ev(s, 0, 2))).toBe('rq');
  });

  it('beams 3/4 by the beat and 6/8 by the dotted quarter', () => {
    const w = edge('waltz-3-4');
    expect(beams(ev(w, 1))).toBe('begin end begin end .');
    const c = edge('compound-6-8');
    expect(bars(c)).toBe('e e e q e | q. s s s s e | re q q. | h.');
    expect(beams(ev(c, 0))).toBe('begin continue end . .');
    expect(beams(ev(c, 1))).toBe('. begin+begin continue+continue continue+continue continue+end end');
    expect(bars(c, 2)).toBe('q. q. | e e e q. | h. | h.');
  });

  it('joins eighths across beats 1-2 or 3-4 only when both beats hold eighths', () => {
    const s = edge('sixteenths-4-4');
    expect(beams(ev(s, 0))).toBe(
      'begin+begin continue+continue continue+continue end+end begin continue+begin end+end begin+for continue end+bac begin end',
    );
    expect(beams(ev(s, 1))).toBe('begin continue continue end begin+begin+begin continue+continue+end continue+end end .');
    expect(beams(ev(s, 0, 2))).toBe('begin continue continue end begin continue continue end');
  });

  it('extends the score to hold every note and writes an empty score as rests', () => {
    const s = engrave({ ...model({ notes: [n('C5', 0, 1), n('D5', 9, 1)] }), measures: 1 });
    expect(s.measures.length).toBe(3);
    const empty = engrave(model({ notes: [], measures: 1 }));
    expect(bars(empty)).toBe('R');
    expect(bars(empty, 2)).toBe('R');
  });
});

describe('accidentals', () => {
  it('follows the bar, the tie and the courtesy rules', () => {
    const s = edge('accidentals-ties');
    expect(accidentals(s)).toEqual([
      'sharp - natural sharp',
      '- natural? sharp -',
      'flat natural flat',
      'sharp natural - sharp natural?',
    ]);
    expect(accidentals(s, 2)[1]).toBe('- - flat');
  });

  it('spells F# major against its signature', () => {
    const s = edge('f-sharp-major');
    expect(accidentals(s).slice(0, 3)).toEqual(['- - - -', '- - - -', 'natural sharp - natural -']);
  });

  it('marks both notes of a chord that holds F and F#', () => {
    const s = engrave(model({ notes: [...ch('F4 F#4', 0, 4), n('C3', 0, 4)] }));
    expect(accidentals(s)[0]).toBe('natural sharp');
  });

  it('adds a courtesy sign in another octave and can turn courtesy signs off', () => {
    const m = model({ notes: [n('F#5', 0, 1), n('F4', 1, 1), n('F#4', 2, 2), n('F4', 4, 4), n('C3', 0, 8)] });
    expect(accidentals(engrave(m))).toEqual(['sharp natural? sharp', 'natural?']);
    expect(accidentals(engrave(m, { courtesy: false }))).toEqual(['sharp - sharp', '-']);
  });
});

describe('clefs, ottavas, keys and tempo marks', () => {
  it('changes clefs only at bar lines', () => {
    const s = edge('clef-change');
    expect(s.measures.map((m) => m.staves[1].clef)).toEqual(['F', 'G', 'G', 'F']);
    expect(s.measures.map((m) => m.staves[1].clefChange)).toEqual([false, true, false, true]);
    const mid = engrave({ ...EDGE['clef-change'](), clefs: [{ staff: 2, tick: q(5), sign: 'G' }] });
    expect(mid.measures.map((m) => m.staves[1].clef)).toEqual(['F', 'G', 'G', 'G']);
  });

  it('starts and stops ottava lines on the first and last chord they cover', () => {
    const s = edge('ottava');
    expect(octaves(s, 1)).toEqual(['8va 0', 'stop 6']);
    expect(octaves(s, 2)).toEqual(['8vb 0', 'stop 4']);
    const mid = engrave({ ...EDGE.ottava(), ottavas: [{ staff: 1, start: q(1), end: q(5), shift: 8 }] });
    expect(octaves(mid, 1)).toEqual(['8va 1', 'stop 4']);
  });

  it('writes voice 2 first in a two-voice bar where the line stops after a later voice-1 chord', () => {
    const s = engrave({ ...EDGE.ottava(), notes: [...EDGE.ottava().notes, { ...n('A5', 5, 1, { voice: 2 }), id: 99 }] });
    expect(octaves(s, 1)).toEqual(['8va 0', 'stop 6']);
    expect(s.measures.map((m) => !!m.staves[0].voice2First)).toEqual([false, true, false]);
    const late = engrave({ ...EDGE.ottava(), notes: [...EDGE.ottava().notes, { ...n('A5', 7, 1, { voice: 2 }), id: 99 }] });
    expect(octaves(late, 1)).toEqual(['8va 0', 'stop 7']);
    expect(late.measures.some((m) => m.staves[0].voice2First)).toBe(false);
  });

  it('keeps a two-voice bar at pitch when an ottava ends inside it', () => {
    const s = engrave({ ...EDGE.ottava(), notes: [...EDGE.ottava().notes, { ...n('A5', 5, 1, { voice: 2 }), id: 99 }], ottavas: [{ staff: 1, start: 0, end: q(5), shift: 8 }] });
    expect(octaves(s, 1)).toEqual(['8va 0', 'stop 3']);
  });

  it('keeps a bass line that stops while a treble line is open', () => {
    const base = EDGE.ottava();
    const inside = engrave({ ...base, ottavas: [{ staff: 1, start: 0, end: q(12), shift: 8 }, { staff: 2, start: 0, end: q(4), shift: -8 }] });
    expect(octaves(inside, 1)).toEqual(['8va 0', 'stop 8']);
    expect(octaves(inside, 2)).toEqual(['8vb 0', 'stop 0']);
    const after = engrave(model({ ...base, notes: [...base.notes.filter((x) => x.staff === 1), n('C1', 0, 4), n('G1', 4, 1), n('A1', 7, 1), n('C2', 8, 4)] }));
    expect(octaves(after, 1)).toEqual(['8va 0', 'stop 6']);
    expect(octaves(after, 2)).toEqual(['8vb 0', 'stop 7']);
  });

  it('keeps two bass spans apart when a treble line sits between them over a silent bass bar', () => {
    const rh = Array.from({ length: 24 }, (_, k) => n(k >= 12 && k < 16 ? ['C7', 'D7', 'E7', 'F7'][k - 12] : 'C5', k, 1));
    const lh = Array.from({ length: 24 }, (_, k) => k).filter((k) => k < 12 || k >= 16).flatMap((k) => ch('C1 C2', k, 1));
    const ottavas = [
      { staff: 2 as const, start: 0, end: q(12), shift: -8 as const },
      { staff: 1 as const, start: q(12), end: q(16), shift: 8 as const },
      { staff: 2 as const, start: q(16), end: q(24), shift: -8 as const },
    ];
    const s = engrave(model({ notes: [...rh, ...lh], ottavas }));
    expect(octaves(s, 1)).toEqual(['8va 12', 'stop 15']);
    expect(octaves(s, 2)).toEqual(['8vb 0', 'stop 11', '8vb 16', 'stop 23']);
    const split = engrave(model({ notes: rh, ottavas: [{ staff: 1, start: q(12), end: q(14), shift: 8 }, { staff: 1, start: q(14), end: q(16), shift: 8 }] }));
    expect(octaves(split, 1)).toEqual(['8va 12', 'stop 13', '8va 14', 'stop 15']);
  });

  it('changes keys with cancellation and prints tempo changes of 4% or more', () => {
    const s = edge('key-and-tempo-change');
    expect(s.measures.map((m) => [m.fifths, m.keyChange, m.cancel])).toEqual([
      [3, true, undefined],
      [3, false, undefined],
      [-2, true, 3],
      [-2, false, undefined],
    ]);
    expect(s.measures.map((m) => m.tempos.map((t) => [t.tick / TPQ, t.bpm]))).toEqual([[[0, 120]], [], [[9, 90]], []]);
  });

  it('writes a slowdown near the end as rit. and leaves later changes unprinted', () => {
    const notes = [...[0, 1, 2, 3].flatMap((b) => [0, 1, 2, 3].map((k) => n('C5', 4 * b + k, 1))), ...ch('C4 E4 G4', 16, 8), n('C3', 0, 16), n('C2', 16, 8)];
    const tempos = (...ts: [number, number][]) =>
      engrave(model({ notes, tempos: ts.map(([t, bpm]) => ({ tick: q(t), bpm })) })).measures.flatMap((m) => m.tempos.map((t) => `${t.tick / TPQ} ${t.words ?? (t.hidden ? 'hidden' : t.bpm)}`));
    expect(tempos([0, 100], [6, 90], [13, 80], [16, 70])).toEqual(['0 100', '6 90', '13 rit.', '16 hidden']);
    expect(tempos([0, 100], [12, 120], [14, 90])).toEqual(['0 100', '12 120', '14 rit.']);
    expect(tempos([0, 100], [11, 80])).toEqual(['0 100', '11 80']);
  });

  it('opens systems every four bars from the first bar and each rehearsal letter', () => {
    const eighths = (bars: number) => [
      ...Array.from({ length: bars * 8 }, (_, k) => n(['C5', 'E5', 'G5', 'E5'][k % 4], k / 2, 0.5)),
      ...Array.from({ length: bars * 4 }, (_, k) => n(['C3', 'G3'][k % 2], k, 1)),
    ];
    const starts = (s: EngravedScore) => s.measures.filter((m) => m.newSystem).map((m) => m.number);
    expect(starts(engrave(model({ notes: eighths(12) })))).toEqual([5, 9]);
    expect(starts(engrave(model({ notes: eighths(12), sections: [{ tick: q(24), label: 'A' }] })))).toEqual([4, 7, 11]);
    expect(starts(engrave(model({ notes: eighths(12) }), { systemBars: 0 }))).toEqual([]);
    expect(starts(engrave(model({ notes: eighths(6), sections: [{ tick: q(4), label: 'A' }] })))).toEqual([5]);
  });

  it('puts eight bars of 2/4, 3/8 or a sparse 3/4 on a system, as four of 4/4', () => {
    const starts = (ts: [number, number], bars: number) => {
      const barQ = (ts[0] * 4) / ts[1];
      const notes = [
        ...Array.from({ length: bars * barQ * 2 }, (_, k) => n(['C5', 'E5', 'G5', 'E5'][k % 4], k / 2, 0.5)),
        ...Array.from({ length: bars }, (_, k) => n('C3', k * barQ, barQ)),
      ];
      return engrave(model({ timeSignature: ts, notes })).measures.filter((m) => m.newSystem).map((m) => m.number);
    };
    expect(starts([2, 4], 24)).toEqual([9, 17]);
    expect(starts([3, 8], 24)).toEqual([9, 17]);
    expect(starts([3, 4], 12)).toEqual([5, 9]);
    const minuet = [...Array.from({ length: 48 }, (_, k) => n(['C5', 'E5', 'G5'][k % 3], k, 1)), ...Array.from({ length: 16 }, (_, k) => n('C3', 3 * k, 3))];
    expect(engrave(model({ timeSignature: [3, 4], notes: minuet })).measures.filter((m) => m.newSystem).map((m) => m.number)).toEqual([9]);
  });

  it('gives bars too dense for four a system short enough to keep their natural width', () => {
    const notes = [
      ...Array.from({ length: 8 * 16 }, (_, k) => n(k % 2 ? 'F#5' : 'F5', k / 4, 0.25)),
      ...Array.from({ length: 8 * 16 }, (_, k) => n(k % 2 ? 'C#3' : 'C3', k / 4, 0.25)),
    ];
    expect(engrave(model({ notes })).measures.filter((m) => m.newSystem).map((m) => m.number)).toEqual([3, 5, 7]);
  });

  it('does not repeat the signature for a change of mode alone', () => {
    const s = engrave(
      model({
        keys: [
          { tick: 0, fifths: 2, mode: 'major' },
          { tick: q(4), fifths: 2, mode: 'minor' },
          { tick: q(8), fifths: 0, mode: 'major' },
        ],
        notes: [n('D5', 0, 4), n('B4', 4, 4), n('C5', 8, 4), n('D3', 0, 12)],
      }),
    );
    expect(s.measures.map((m) => [m.keyChange, m.cancel])).toEqual([
      [true, undefined],
      [false, undefined],
      [true, 2],
    ]);
  });
});

describe('robustness', () => {
  const clean = (m: ScoreModel) => engrave(m);

  it('cuts overlapping notes of one voice and drops duplicates and empty notes', () => {
    const s = clean(model({ notes: [n('C5', 0, 2), n('C5', 0, 1), n('E5', 1, 1), n('G5', 2, 0), n('C3', 0, 4)] }));
    expect(rhythm(ev(s, 0))).toBe('q q rh');
    expect(ev(s, 0)[0].heads.length).toBe(1);
  });

  it('snaps positions no tuplet explains to the 32nd grid', () => {
    const s = clean(model({ notes: [n('C5', 0, 1), { ...n('D5', 1, 1), start: q(1) + 70 }, n('E5', 2, 2), n('C3', 0, 4)] }));
    expect(rhythm(ev(s, 0))).toBe('q rt s.~ e h');
  });

  it('respells notes whose spelling does not match the pitch', () => {
    const bad = { ...n('C5', 0, 4), pitch: 73 };
    const s = clean(model({ notes: [bad, n('C3', 0, 4)] }));
    expect(ev(s, 0)[0].heads[0].spelling).toEqual({ step: 'C', alter: 1, octave: 5 });
  });

  it('clamps notes that start before the first bar', () => {
    const s = clean(model({ pickupTicks: q(1), notes: [n('G4', -2, 2.5), n('C5', 0, 4), n('C3', 0, 4)] }));
    expect(s.measures[0].start).toBe(-q(1));
    expect(rhythm(ev(s, 0))).toBe('q');
  });

  it('starts an upbeat of triplet eighths on the beat before it', () => {
    const s = clean(model({ pickupTicks: q(2 / 3), notes: [n('G4', -2 / 3, 1 / 3), n('A4', -1 / 3, 1 / 3), n('C5', 0, 4), n('C3', 0, 4)] }));
    expect(s.measures[0].start).toBe(-q(1));
    expect(rhythm(ev(s, 0))).toBe('3[re e e]');
    expect(rhythm(ev(s, 0, 2))).toBe('rq');
  });

  it('drops ties whose other end the 32nd snapping removed', () => {
    const into = clean(model({ notes: [{ ...n('C5', 0, 4), end: q(4) + 10 }, { ...n('D5', 4, 2), start: q(4) + 10 }, n('C3', 0, 8)] }));
    expect(bars(into)).toBe('w | h rh');
    const from = clean(model({ notes: [n('C5', 0, 4), { ...n('C5', 4, 1), start: q(4) - 10, end: q(5) }, n('C3', 0, 8)] }));
    expect(bars(from)).toBe('w | q rq rh');
    expect(ev(from, 1)[0].heads[0].tieStop).toBe(false);
  });

  it('skips notes with an unusable pitch or time', () => {
    const bad = [{ ...n('C5', 0, 1), pitch: 72.5 }, { ...n('C5', 0, 1), pitch: 200 }, { ...n('D5', 1, 1), end: Infinity }, { ...n('E5', 2, 1), start: NaN }];
    const s = clean(model({ notes: [...bad, n('C3', 0, 4)], measures: 1 }));
    expect(s.measures.length).toBe(1);
    expect(bars(s)).toBe('R');
  });

  it('gives every head a unique id and numbers tied pieces', () => {
    const s = edge('ties-over-barlines');
    const ids = s.measures.flatMap((m) => m.staves.flatMap((st) => st.voices.flatMap((v) => v.events.flatMap((e) => e.heads.map((h) => h.id)))));
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain('n3');
    expect(ids).toContain('n3-2');
  });

  it('reduces divisions from TPQ', () => {
    expect(edge('ties-over-barlines').divisions).toBe(2);
    expect(edge('triplets').divisions).toBe(6);
    expect(edge('dotted').divisions).toBe(8);
  });
});
