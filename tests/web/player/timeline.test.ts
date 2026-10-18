import { describe, expect, it } from 'vitest';
import type { QNote, ScoreModel } from '../../../src/core/contracts.ts';
import { TPQ } from '../../../src/core/contracts.ts';
import { readMidi, toScoreMidi } from '../../../src/core/midi/index.ts';
import {
  barAt,
  barStart,
  barTicks,
  buildTimeline,
  isOmitted,
  lowerBound,
  OMITTED_COLOR,
  omittedNotes,
  separate,
  tempoMap,
  tickToSec,
  upperBound,
  visibleRange,
} from '../../../src/web/player/timeline.ts';
import type { PlayNote } from '../../../src/web/player/timeline.ts';

const spell = { step: 'C', alter: 0, octave: 4 } as const;

function note(id: number, pitch: number, start: number, end: number, extra: Partial<QNote> = {}): QNote {
  return { id, pitch, start, end, staff: pitch >= 60 ? 1 : 2, voice: 1, velocity: 80, spelling: spell, ...extra };
}

function model(over: Partial<ScoreModel> = {}): ScoreModel {
  return {
    title: 't',
    timeSignature: [4, 4],
    pickupTicks: 0,
    measures: 2,
    tempos: [{ tick: 0, bpm: 120 }],
    keys: [{ tick: 0, fifths: 0, mode: 'major' }],
    notes: [],
    clefs: [],
    ottavas: [],
    ...over,
  };
}

const play = (pitch: number, start: number, end: number, velocity = 80, staff: 1 | 2 = 1): PlayNote => ({ id: 0, pitch, start, end, velocity, staff });

describe('tempo map', () => {
  it('converts ticks to seconds at one tempo', () => {
    const map = tempoMap([{ tick: 0, bpm: 120 }], 0);
    expect(tickToSec(map, TPQ)).toBeCloseTo(0.5, 12);
    expect(tickToSec(map, 4 * TPQ)).toBeCloseTo(2, 12);
  });

  it('is piecewise across tempo changes', () => {
    const map = tempoMap(
      [
        { tick: 0, bpm: 120 },
        { tick: 4 * TPQ, bpm: 60 },
        { tick: 6 * TPQ, bpm: 240 },
      ],
      0,
    );
    expect(tickToSec(map, 4 * TPQ)).toBeCloseTo(2, 12);
    expect(tickToSec(map, 5 * TPQ)).toBeCloseTo(3, 12);
    expect(tickToSec(map, 6 * TPQ)).toBeCloseTo(4, 12);
    expect(tickToSec(map, 8 * TPQ)).toBeCloseTo(4.5, 12);
  });

  it('starts the pickup at time 0 with the first tempo, as the score MIDI does', () => {
    const map = tempoMap([{ tick: 0, bpm: 120 }], -TPQ);
    expect(tickToSec(map, -TPQ)).toBe(0);
    expect(tickToSec(map, 0)).toBeCloseTo(0.5, 12);
  });

  it('takes the last tempo at or before the origin as the starting tempo', () => {
    const map = tempoMap(
      [
        { tick: -2000, bpm: 100 },
        { tick: -1000, bpm: 90 },
        { tick: 2 * TPQ, bpm: 60 },
      ],
      -TPQ,
    );
    expect(map).toHaveLength(2);
    expect(tickToSec(map, 0)).toBeCloseTo(60 / 90, 12);
  });

  it('ignores broken tempos and defaults to 120', () => {
    expect(tickToSec(tempoMap([], 0), TPQ)).toBeCloseTo(0.5, 12);
    expect(tickToSec(tempoMap([{ tick: 0, bpm: 0 }, { tick: 0, bpm: NaN }], 0), TPQ)).toBeCloseTo(0.5, 12);
  });

  it('knows bar lengths, with 4/4 for an invalid metre', () => {
    expect(barTicks([4, 4])).toBe(4 * TPQ);
    expect(barTicks([3, 4])).toBe(3 * TPQ);
    expect(barTicks([6, 8])).toBe(3 * TPQ);
    expect(barTicks([2, 2])).toBe(4 * TPQ);
    expect(barTicks([5, 3])).toBe(4 * TPQ);
  });
});

describe('buildTimeline', () => {
  it('numbers bars like the engraver, with the pickup bar as 0', () => {
    const tl = buildTimeline(
      model({ pickupTicks: TPQ, measures: 3, notes: [note(0, 67, -TPQ, 0), note(1, 72, 0, 4 * TPQ), note(2, 48, 4 * TPQ, 8 * TPQ)] }),
    );
    expect(tl.origin).toBe(-TPQ);
    expect(tl.bars.map((b) => b.number)).toEqual([0, 1, 2]);
    [0, 0.5, 2.5].forEach((s, i) => expect(tl.bars[i].sec).toBeCloseTo(s, 12));
    expect(tl.notes[0].start).toBe(0);
    expect(tl.notes[1].start).toBeCloseTo(0.5, 12);
    expect(tl.duration).toBeCloseTo(4.5, 12);
    expect(tl.range).toEqual([48, 72]);
  });

  it('covers every note even when measures is too small, and every measure even past the last note', () => {
    const short = buildTimeline(model({ measures: 1, notes: [note(0, 60, 0, 9 * TPQ)] }));
    expect(short.bars.map((b) => b.number)).toEqual([1, 2, 3]);
    expect(short.duration).toBeCloseTo(6, 12);
    const long = buildTimeline(model({ measures: 4, notes: [note(0, 60, 0, TPQ)] }));
    expect(long.bars).toHaveLength(4);
    expect(long.duration).toBeCloseTo(8, 12);
  });

  it('follows tempo changes in note times and bar lines', () => {
    const tl = buildTimeline(
      model({
        timeSignature: [3, 4],
        measures: 3,
        tempos: [
          { tick: 0, bpm: 60 },
          { tick: 3 * TPQ, bpm: 120 },
        ],
        notes: [note(0, 60, 2 * TPQ, 4 * TPQ), note(1, 62, 6 * TPQ, 7 * TPQ)],
      }),
    );
    expect(tl.bars).toHaveLength(3);
    [0, 3, 4.5].forEach((s, i) => expect(tl.bars[i].sec).toBeCloseTo(s, 12));
    expect(tl.notes[0].start).toBeCloseTo(2, 12);
    expect(tl.notes[0].end).toBeCloseTo(3.5, 12);
    expect(tl.notes[1].start).toBeCloseTo(4.5, 12);
  });

  it('drops unplayable notes, clamps velocity and keeps a minimum length', () => {
    const tl = buildTimeline(
      model({
        notes: [
          note(0, 60, 0, 0, { velocity: 400 }),
          note(1, 61.5, 0, TPQ),
          note(2, 130, 0, TPQ),
          note(3, 62, NaN, TPQ),
          note(4, 64, 0, TPQ, { velocity: NaN }),
        ],
      }),
    );
    expect(tl.notes.map((n) => n.pitch)).toEqual([60, 64]);
    expect(tl.notes[0].velocity).toBe(127);
    expect(tl.notes[0].end - tl.notes[0].start).toBeCloseTo(0.03, 9);
    expect(tl.notes[1].velocity).toBe(80);
  });

  it('puts the omitted notes of a diff model in ghosts, never in the notes', () => {
    const simple = model({ notes: [note(0, 60, 0, TPQ)] });
    const diff = [note(0, 60, 0, TPQ), note(1, 64, 0, TPQ, { color: OMITTED_COLOR }), note(2, 67, 4 * TPQ, 9 * TPQ, { color: '#9AA0A6' })];
    const tl = buildTimeline(simple, diff.filter(isOmitted));
    expect(tl.notes.map((n) => n.pitch)).toEqual([60]);
    expect(tl.ghosts.map((n) => n.pitch)).toEqual([64, 67]);
    expect(tl.duration).toBeCloseTo(6, 12);
    expect(tl.range).toEqual([60, 67]);
  });

  it('finds the notes a simplified score dropped by source id, octave moves are not drops', () => {
    const original = model({ notes: [note(0, 60, 0, TPQ), note(1, 64, 0, TPQ), note(2, 67, 0, TPQ), note(3, 72, TPQ, 2 * TPQ)] });
    const simple = model({ notes: [note(0, 60, 0, TPQ), note(2, 55, 0, TPQ)] });
    expect(omittedNotes(simple, original).map((n) => n.id)).toEqual([1, 3]);
    const greyed = model({ notes: [note(0, 60, 0, TPQ), note(1, 64, 0, TPQ, { color: OMITTED_COLOR })] });
    expect(omittedNotes(model({ notes: [note(0, 60, 0, TPQ), note(1, 64, 0, TPQ)] }), greyed).map((n) => n.id)).toEqual([1]);
    expect(omittedNotes(original, original)).toEqual([]);
  });

  it('starts at the score MIDI times (ticks through the tempo map), within MIDI rounding', () => {
    const notes: QNote[] = [];
    for (let i = 0; i < 40; i++) notes.push(note(i, 48 + ((i * 7) % 30), -TPQ / 2 + i * 300, -TPQ / 2 + i * 300 + 700, { velocity: 40 + i }));
    const m = model({
      pickupTicks: TPQ / 2,
      measures: 5,
      tempos: [
        { tick: 0, bpm: 96 },
        { tick: 4 * TPQ, bpm: 72.5 },
        { tick: 9 * TPQ, bpm: 140 },
      ],
      notes,
    });
    const midi = readMidi(toScoreMidi(m));
    const map = midi.tempos
      .slice()
      .sort((a, b) => a.tick - b.tick)
      .reduce<{ tick: number; sec: number; spt: number }[]>((acc, t) => {
        const last = acc[acc.length - 1];
        const spt = t.usPerQuarter / 1e6 / midi.ppq;
        if (!last) return [{ tick: t.tick, sec: 0, spt }];
        if (t.tick === last.tick) {
          last.spt = spt;
          return acc;
        }
        return [...acc, { tick: t.tick, sec: last.sec + (t.tick - last.tick) * last.spt, spt }];
      }, []);
    const midiStarts = midi.tracks
      .flatMap((t) => t.notes)
      .map((n) => tickToSec(map, n.start))
      .sort((a, b) => a - b);
    const tl = buildTimeline(m);
    const ours = tl.notes.map((n) => n.start).sort((a, b) => a - b);
    expect(ours).toHaveLength(midiStarts.length);
    const worst = Math.max(...ours.map((s, i) => Math.abs(s - midiStarts[i])));
    expect(worst).toBeLessThan(0.0025);
  });
});

describe('separate', () => {
  it('ends a held note where the same key is struck again', () => {
    const out = separate([play(60, 0, 2), play(60, 1, 3), play(62, 0, 2)]);
    expect(out.map((n) => [n.pitch, n.start, n.end])).toEqual([
      [60, 0, 1],
      [62, 0, 2],
      [60, 1, 3],
    ]);
  });

  it('keeps one note for a unison of both hands, the longer, at the louder velocity', () => {
    const out = separate([play(60, 0, 1, 50, 1), play(60, 0, 2, 90, 2)]);
    expect(out).toHaveLength(1);
    expect(out[0].end).toBe(2);
    expect(out[0].velocity).toBe(90);
    expect(out[0].staff).toBe(2);
  });

  it('does not mutate its input', () => {
    const a = play(60, 0, 2);
    separate([a, play(60, 1, 3)]);
    expect(a.end).toBe(2);
  });
});

describe('lookups', () => {
  const notes = [play(60, 0, 4), play(62, 1, 1.5), play(64, 1, 1.2), play(65, 2, 2.5), play(67, 5, 6)];

  it('binary searches note starts', () => {
    expect(lowerBound(notes, 1)).toBe(1);
    expect(upperBound(notes, 1)).toBe(3);
    expect(lowerBound(notes, 9)).toBe(5);
    expect(lowerBound(notes, -1)).toBe(0);
  });

  it('finds the scan range for notes still sounding', () => {
    const [i0, i1] = visibleRange(notes, 4, 3, 6);
    const shown = notes.slice(i0, i1).filter((n) => n.end > 3);
    expect(shown.map((n) => n.pitch)).toEqual([60, 67]);
  });

  it('finds the bar at a time and the start of a bar', () => {
    const tl = buildTimeline(model({ pickupTicks: TPQ, measures: 4, notes: [note(0, 60, -TPQ, 12 * TPQ)] }));
    expect(barAt(tl, 0)?.number).toBe(0);
    expect(barAt(tl, 0.49)?.number).toBe(0);
    expect(barAt(tl, 0.5001)?.number).toBe(1);
    expect(barAt(tl, 2.6)?.number).toBe(2);
    expect(barAt(tl, 999)?.number).toBe(3);
    expect(barStart(tl, 2)).toBeCloseTo(2.5, 12);
    expect(barStart(tl, 0)).toBe(0);
    expect(barStart(tl, -5)).toBe(0);
    expect(barStart(tl, 99)).toBeCloseTo(4.5, 12);
    expect(barStart(tl, NaN)).toBeNull();
  });
});
