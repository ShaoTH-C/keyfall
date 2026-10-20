import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { TPQ } from '../../../../src/core/contracts.ts';
import type { NoteInput, QNote, ScoreModel, VisionResult } from '../../../../src/core/contracts.ts';
import { importScore } from '../../../../src/core/import/index.ts';
import { playbackTempos, readMidi, toScoreMidi, type MidiFile } from '../../../../src/core/midi/index.ts';
import { analyzeRhythm } from '../../../../src/core/notation/rhythm/index.ts';
import { degrade } from './degrade.ts';
import { makePiece } from './fixtures.ts';

const BAR = 4 * TPQ;

function ending(seed: number, held: number, time: [number, number] = [4, 4], pickup = 0) {
  const piece = makePiece({ tempo: 80, time, bars: 16, seed, pickup });
  const d = degrade(piece, { seed, jitterMs: 15, gate: [0.85, 1] });
  const input: NoteInput[] = d.input.map((n) => ({ ...n, onsetSigma: 0.002 }));
  const lastBeat = Math.max(...piece.notes.map((n) => n.beat));
  const final = input.filter((_, i) => Math.abs(piece.notes[d.truth[i]].beat - lastBeat) < 1e-9);
  for (const n of final) n.offset = n.onset + held;
  return { input, final, ids: new Set(final.map((n) => input.indexOf(n))) };
}

function strike(input: NoteInput[], final: NoteInput[], pitches: number[], after: number, dur: number): Set<number> {
  const ids = new Set<number>();
  for (const n of final.filter((f) => pitches.includes(f.pitch))) {
    ids.add(input.length);
    input.push({ pitch: n.pitch, onset: n.onset + after, offset: n.onset + after + dur, hand: n.hand, onsetSigma: 0.002 });
  }
  return ids;
}

describe('the final chord', () => {
  it('held two bars, is written one bar long under a fermata that keeps how long it sounded', () => {
    for (const seed of [1, 2, 3]) {
      const { input, final, ids } = ending(seed, 6);
      const r = analyzeRhythm(input, { title: 't' });
      const chord = r.notes.filter((n) => ids.has(n.id));
      expect(chord.length).toBe(final.length);
      expect(chord.every((n) => n.start === chord[0].start && n.end === n.start + BAR)).toBe(true);
      expect(chord[0].start % BAR).toBe(0);
      for (const n of chord) expect(Math.abs(n.fermata!.seconds - 6)).toBeLessThan(0.1);
      expect(r.notes.filter((n) => n.fermata).length).toBe(chord.length);
      expect(r.measures).toBe(chord[0].start / BAR + 1);
    }
  });

  it('in 3/4, in 6/8 and after a pickup, held past its bar, is one bar under a fermata', () => {
    const cases: { time: [number, number]; held: number; pickup: number }[] = [
      { time: [3, 4], held: 4.95, pickup: 0 },
      { time: [6, 8], held: 4.5, pickup: 0 },
      { time: [4, 4], held: 6, pickup: 1 },
    ];
    for (const { time, held, pickup } of cases) {
      for (const seed of [1, 2, 3]) {
        const { input, ids } = ending(seed, held, time, pickup);
        const r = analyzeRhythm(input, { title: 't' });
        expect(r.timeSignature).toEqual(time);
        const bar = (time[0] * 4 * TPQ) / time[1];
        const chord = r.notes.filter((n) => ids.has(n.id));
        expect(chord[0].start % bar).toBe(0);
        for (const n of chord) {
          expect([n.start, n.end]).toEqual([chord[0].start, chord[0].start + bar]);
          expect(Math.abs(n.fermata!.seconds - held)).toBeLessThan(0.1);
        }
        expect(r.measures).toBe(chord[0].start / bar + 1 + (pickup ? 1 : 0));
      }
    }
  });

  it('released near its bar line, is one bar without a fermata', () => {
    for (const seed of [1, 2, 3]) {
      const { input, ids } = ending(seed, 3.6);
      const r = analyzeRhythm(input, { title: 't' });
      expect(r.notes.filter((n) => ids.has(n.id)).every((n) => n.end - n.start === BAR)).toBe(true);
      expect(r.notes.some((n) => n.fermata)).toBe(false);
    }
  });

  it('is the last thing written: confident repeats of its top note, a sliver at its release and a note in the fade-out, are left out', () => {
    for (const seed of [1, 2, 3]) {
      const { input, final, ids } = ending(seed, 6);
      const top = final.reduce((a, b) => (a.pitch > b.pitch ? a : b));
      input.push({ pitch: top.pitch, onset: top.offset + 0.05, offset: top.offset + 0.07, hand: 'R', onsetSigma: 0.002, confidence: 0.97 });
      input.push({ pitch: top.pitch, onset: top.offset + 1.3, offset: top.offset + 2.3, hand: 'R', onsetSigma: 0.0026, confidence: 0.9 });
      const r = analyzeRhythm(input, { title: 't' });
      expect(r.timeSignature).toEqual([4, 4]);
      expect(r.notes.some((n) => n.id >= input.length - 2)).toBe(false);
      const chord = r.notes.filter((n) => ids.has(n.id));
      expect(chord.every((n) => n.end === n.start + BAR && n.fermata)).toBe(true);
      expect(r.measures).toBe(chord[0].start / BAR + 1);
      expect(r.warnings).toContain('2 notes inside or after the final chord were left out');
    }
  });

  it('without a fermata, a repeat struck alone after all its notes are released is left out', () => {
    for (const seed of [1, 2, 3]) {
      const { input, final, ids } = ending(seed, 3.3);
      const top = final.reduce((a, b) => (a.pitch > b.pitch ? a : b));
      const last = Math.max(...final.map((n) => n.offset));
      input.push({ pitch: top.pitch, onset: last + 0.5, offset: last + 1.5, hand: 'R', onsetSigma: 0.002 });
      const r = analyzeRhythm(input, { title: 't' });
      expect(r.notes.some((n) => n.id === input.length - 1)).toBe(false);
      const chord = r.notes.filter((n) => ids.has(n.id));
      expect(r.measures).toBe(chord[0].start / BAR + 1);
      expect(r.warnings).toContain('1 notes inside or after the final chord were left out');
    }
  });

  it('drops a sliver of one of its notes that nothing follows; the note it would have cut keeps the bar', () => {
    for (const seed of [1, 2, 3]) {
      const { input, final, ids } = ending(seed, 3.3);
      const top = final.reduce((a, b) => (a.pitch > b.pitch ? a : b));
      top.offset = top.onset + 2.2;
      input.push({ pitch: top.pitch, onset: top.onset + 2.25, offset: top.onset + 2.31, hand: 'R', onsetSigma: 0.002, confidence: 0.95 });
      const r = analyzeRhythm(input, { title: 't' });
      expect(r.notes.some((n) => n.id === input.length - 1)).toBe(false);
      expect(r.notes.filter((n) => ids.has(n.id)).every((n) => n.end - n.start === BAR)).toBe(true);
    }
  });

  it('keeps a played repeat of one of its notes that nothing follows: an eighth on beat 4', () => {
    for (const seed of [1, 2, 3]) {
      const { input, final } = ending(seed, 3.3);
      const top = final.reduce((a, b) => (a.pitch > b.pitch ? a : b));
      top.offset = top.onset + 2.2;
      input.push({ pitch: top.pitch, onset: top.onset + 2.25, offset: top.onset + 2.59, hand: 'R', onsetSigma: 0.002 });
      const r = analyzeRhythm(input, { title: 't' });
      const again = r.notes.find((n) => n.id === input.length - 1)!;
      const first = r.notes.find((n) => n.id === input.indexOf(top))!;
      expect(again.start).toBe(first.start + 3 * TPQ);
      expect(first.end).toBe(again.start);
      expect(r.warnings.some((w) => /final chord/.test(w))).toBe(false);
    }
  });

  it('without a fermata, struck again on the next bar line while one of its notes still sounds, goes on', () => {
    for (const seed of [1, 2, 3]) {
      const { input, final } = ending(seed, 3.3);
      const [a, b] = [...final].sort((x, y) => x.pitch - y.pitch);
      const top = final.reduce((x, y) => (x.pitch > y.pitch ? x : y));
      top.offset = top.onset + 4.5;
      for (const n of [a, b]) {
        n.offset = n.onset + 2.9;
        input.push({ pitch: n.pitch, onset: n.onset + 3, offset: n.onset + 4.4, hand: 'L', onsetSigma: 0.002 });
      }
      const r = analyzeRhythm(input, { title: 't' });
      const again = r.notes.filter((n) => n.id >= input.length - 2);
      expect(again.length).toBe(2);
      expect(again.every((n) => n.start % BAR === 0)).toBe(true);
      expect(r.notes.some((n) => n.fermata)).toBe(false);
    }
  });

  it('struck again after its bar as a stab or a final hit, two or more keys at once, is kept', () => {
    const hits: { name: string; held: (p: number) => number; pitches: number[]; after: number; dur: number }[] = [
      { name: 'the chord again as an eighth on the next downbeat', held: () => 2.85, pitches: [36, 48, 64, 67, 72], after: 3, dur: 0.375 },
      { name: 'the bass held on, its upper notes again as an eighth', held: (p) => (p === 36 ? 4.8 : 2.85), pitches: [64, 67, 72], after: 3, dur: 0.375 },
      { name: 'the bass octave alone as a quarter after the release', held: () => 2.85, pitches: [36, 48], after: 3.3, dur: 0.75 },
    ];
    for (const h of hits) {
      for (const seed of [1, 2, 3]) {
        const { input, final, ids } = ending(seed, 2.85);
        for (const n of final) n.offset = n.onset + h.held(n.pitch);
        const added = strike(input, final, h.pitches, h.after, h.dur);
        const r = analyzeRhythm(input, { title: 't' });
        const chord = r.notes.filter((n) => ids.has(n.id));
        const again = r.notes.filter((n) => added.has(n.id));
        expect([h.name, again.length]).toEqual([h.name, added.size]);
        expect(again.every((n) => n.start >= chord[0].start + BAR)).toBe(true);
        expect(r.notes.some((n) => n.fermata)).toBe(false);
        expect(r.measures).toBe(chord[0].start / BAR + 2);
      }
    }
  });

  it('followed by its own notes one at a time, a beat apart, keeps them', () => {
    for (const seed of [1, 2, 3]) {
      const { input, final, ids } = ending(seed, 2.85);
      const first = input.length;
      [48, 64, 67, 72].forEach((p, k) => {
        const n = final.find((f) => f.pitch === p)!;
        input.push({ pitch: p, onset: n.onset + 3 + 0.75 * k, offset: n.onset + 3.7 + 0.75 * k, hand: n.hand, onsetSigma: 0.002 });
      });
      const r = analyzeRhythm(input, { title: 't' });
      const chord = r.notes.filter((n) => ids.has(n.id));
      const figure = r.notes.filter((n) => n.id >= first).sort((a, b) => a.start - b.start);
      expect(figure.map((n) => n.start - chord[0].start)).toEqual([0, 1, 2, 3].map((k) => BAR + k * TPQ));
      expect(r.warnings.some((w) => /final chord/.test(w))).toBe(false);
    }
  });

  it('held past its bar and then struck again, is not the last thing played: no fermata, its held bars stay', () => {
    for (const seed of [1, 2, 3]) {
      const { input, final, ids } = ending(seed, 6);
      const added = strike(input, final, [36, 48, 64, 67, 72], 6.6, 0.75);
      const r = analyzeRhythm(input, { title: 't' });
      const chord = r.notes.filter((n) => ids.has(n.id));
      expect(r.notes.filter((n) => added.has(n.id)).length).toBe(added.size);
      expect(chord.every((n) => n.end === chord[0].start + 2 * BAR)).toBe(true);
      expect(r.notes.some((n) => n.fermata)).toBe(false);
      expect(r.measures).toBe(chord[0].start / BAR + 3);
    }
  });

  it('keeps a note struck again inside its bar and held on: the first stroke ends there, the second carries the fermata', () => {
    for (const seed of [1, 2, 3]) {
      const { input, final } = ending(seed, 6);
      const m = final.find((n) => n.pitch === 64)!;
      m.offset = m.onset + 1.45;
      input.push({ pitch: 64, onset: m.onset + 1.5, offset: m.onset + 6, hand: 'R', onsetSigma: 0.002 });
      const r = analyzeRhythm(input, { title: 't' });
      const first = r.notes.find((n) => n.id === input.indexOf(m))!;
      const again = r.notes.find((n) => n.id === input.length - 1)!;
      expect(again.start).toBe(first.start + 2 * TPQ);
      expect(first.end).toBe(again.start);
      expect(again.end).toBe(first.start + BAR);
      expect(first.fermata).toBeUndefined();
      expect(Math.abs(again.fermata!.seconds - 4.5)).toBeLessThan(0.1);
    }
  });

  it('with the melody going on over it, is not the ending: nothing is cut, dropped or put under a fermata', () => {
    for (const seed of [1, 2, 3]) {
      const { input, final, ids } = ending(seed, 6);
      const t = final[0].onset + 3.75;
      input.push({ pitch: 76, onset: t, offset: t + 0.7, hand: 'R', onsetSigma: 0.002 });
      const r = analyzeRhythm(input, { title: 't' });
      expect(r.notes.some((n) => n.id === input.length - 1)).toBe(true);
      expect(r.notes.some((n) => n.fermata)).toBe(false);
      expect(r.notes.filter((n) => ids.has(n.id)).some((n) => n.end - n.start > BAR)).toBe(true);
    }
  });
});

describe('score MIDI of a fermata', () => {
  const note = (pitch: number, staff: 1 | 2, start: number, end: number, seconds?: number): QNote => ({
    id: 0,
    pitch,
    start,
    end,
    staff,
    voice: 1,
    velocity: 80,
    spelling: { step: 'C', alter: 0, octave: 4 },
    ...(seconds ? { fermata: { seconds } } : {}),
  });
  const model = (notes: QNote[], tempos: ScoreModel['tempos'], measures: number): ScoreModel => ({
    title: '',
    timeSignature: [4, 4],
    pickupTicks: 0,
    measures,
    tempos,
    keys: [{ tick: 0, fifths: 0, mode: 'major' }],
    notes: notes.map((n, id) => ({ ...n, id })),
    clefs: [
      { staff: 1, tick: 0, sign: 'G' },
      { staff: 2, tick: 0, sign: 'F' },
    ],
    ottavas: [],
  });
  const seconds = (midi: MidiFile, tick: number) => {
    let s = 0;
    let at = 0;
    let us = 500000;
    for (const t of midi.tempos) {
      if (t.tick >= tick) break;
      s += ((t.tick - at) * us) / (midi.ppq * 1e6);
      at = t.tick;
      us = t.usPerQuarter;
    }
    return s + ((tick - at) * us) / (midi.ppq * 1e6);
  };
  const held = () =>
    model(
      [note(60, 1, 0, BAR), note(48, 2, 0, BAR), note(64, 1, BAR, 2 * BAR, 6), note(36, 2, BAR, 2 * BAR, 6), note(67, 1, BAR, 2 * BAR)],
      [
        { tick: 0, bpm: 80 },
        { tick: BAR + TPQ, bpm: 60 },
      ],
      2,
    );

  it('slows the bar it ends to last as long as the chord sounded; the notes stay on the grid', () => {
    expect(playbackTempos(held())).toEqual([
      { tick: 0, bpm: 80 },
      { tick: BAR, bpm: 40 },
    ]);
    const midi = readMidi(toScoreMidi(held()));
    const notes = midi.tracks.flatMap((t) => t.notes).filter((n) => n.start > 0);
    expect(notes.length).toBe(3);
    for (const n of notes) {
      expect(n.end).toBe(8 * midi.ppq);
      expect(seconds(midi, n.start)).toBeCloseTo(3, 6);
      expect(seconds(midi, n.end) - seconds(midi, n.start)).toBeCloseTo(6, 6);
    }
  });

  it('reads back as written: the notes and bars, the fermata as a tempo change', () => {
    const m = held();
    const r = importScore(toScoreMidi(m), 'f.mid').source.rhythm!;
    const rows = (list: { pitch: number; start: number; end: number }[]) => list.map((n) => [n.pitch, n.start, n.end]).sort((a, b) => a[1] - b[1] || a[0] - b[0]);
    expect(rows(r.notes)).toEqual(rows(m.notes));
    expect(r.measures).toBe(2);
    expect(r.tempos.map((t) => [t.tick, Math.round(t.bpm * 100) / 100])).toEqual([
      [0, 80],
      [BAR, 40],
    ]);
  });

  it('gives what follows its bar the tempo back', () => {
    expect(playbackTempos(model([note(60, 1, 0, BAR, 6), note(62, 1, BAR, BAR + TPQ)], [{ tick: 0, bpm: 80 }], 2))).toEqual([
      { tick: 0, bpm: 40 },
      { tick: BAR, bpm: 80 },
    ]);
  });

  it('never plays it shorter than written', () => {
    const m = model([note(60, 1, 0, BAR, 1)], [{ tick: 0, bpm: 80 }], 1);
    expect(playbackTempos(m)).toEqual([{ tick: 0, bpm: 80 }]);
    const midi = readMidi(toScoreMidi(m));
    expect(midi.tracks.flatMap((t) => t.notes).map((n) => n.end / midi.ppq)).toEqual([4]);
  });
});

const cache = fileURLToPath(new URL('../../../eval/.cache/vision/', import.meta.url));
const cases = ['real', 'real-learned']
  .flatMap((kind) => ['yt-kzVKNVEeu7k', 'bili-BV1zvcXzAEqe'].map((name) => ({ kind, name, file: `${cache}${kind}/${name}.json` })))
  .filter((c) => existsSync(c.file));

describe.skipIf(!cases.length)('the real target from cached vision', () => {
  for (const { kind, name, file } of cases) {
    it(`${kind} ${name}: ends on one bar under a fermata of about the 8 s it sounded, nothing after it`, () => {
      const notes = (JSON.parse(readFileSync(file, 'utf8')) as { result: VisionResult }).result.notes;
      const r = analyzeRhythm(notes, { title: 't' });
      const last = Math.max(...r.notes.map((n) => n.start));
      const chord = r.notes.filter((n) => n.start === last);
      expect(chord.length).toBeGreaterThanOrEqual(3);
      expect(last % BAR).toBe(0);
      for (const n of chord) {
        expect(n.end).toBe(last + BAR);
        expect(n.fermata!.seconds).toBeGreaterThan(7);
        expect(n.fermata!.seconds).toBeLessThan(9);
      }
      expect(r.measures).toBe(last / BAR + 1);
    });
  }
});
