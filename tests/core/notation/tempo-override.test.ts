import { describe, expect, it } from 'vitest';
import { TPQ, type ScoreSource } from '../../../src/core/contracts.ts';
import { importScore } from '../../../src/core/import/index.ts';
import { readMidi } from '../../../src/core/midi/index.ts';
import { noteOff, noteOn, timeSignature, writeSmf, type SmfEvent } from '../../../src/core/midi/smf.ts';
import { prepareScore, renderDraft } from '../../../src/core/notation/index.ts';
import { expectConsistent } from '../import/consistent.ts';

const STEPS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
const ATTRS = '<attributes><divisions>4</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves></attributes>';
const note = (i: number, octave: number, dur: number, staff: number) =>
  `<note><pitch><step>${STEPS[i % 7]}</step><octave>${octave + Math.floor(i / 7)}</octave></pitch><duration>${dur}</duration><voice>${staff === 1 ? 1 : 5}</voice><staff>${staff}</staff></note>`;
const sound = (bpm: number) => `<direction><direction-type><words>x</words></direction-type><sound tempo="${bpm}"/></direction>`;

function score(o: { bars?: number; per?: number; tempo?: (bar: number) => string; pickup?: boolean } = {}): Uint8Array {
  const per = o.per ?? 16;
  const measures: string[] = [];
  if (o.pickup) measures.push(`<measure number="0" implicit="yes">${ATTRS}${note(4, 4, 4, 1)}<backup><duration>4</duration></backup>${note(0, 3, 4, 2)}</measure>`);
  for (let b = 0; b < (o.bars ?? 8); b++) {
    const rh = Array.from({ length: per }, (_, k) => note((b * 3 + k) % 14, 4, 16 / per, 1)).join('');
    const lh = Array.from({ length: 4 }, (_, k) => note((b + 2 * k) % 7, 2, 4, 2)).join('');
    measures.push(`<measure number="${b + 1}">${b || o.pickup ? '' : ATTRS}${o.tempo?.(b) ?? ''}${rh}<backup><duration>16</duration></backup>${lh}</measure>`);
  }
  return new TextEncoder().encode(
    `<?xml version="1.0" encoding="UTF-8"?><score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1">${measures.join('')}</part></score-partwise>`,
  );
}

const span = (s: ScoreSource) => Math.max(...s.notes.map((n) => n.offset)) - Math.min(...s.notes.map((n) => n.onset));

describe('tempoBpm on a trusted grid', () => {
  it('runs a score that wrote no tempo at the new tempo: one tempo, beats a second apart, half the notes per second, a lower grade', () => {
    const s = importScore(score({ bars: 16 }), 'runs.musicxml');
    expect(s.hints.tempoAssumed).toBe(true);
    const base = prepareScore(s.source, { title: 't' });
    const slow = prepareScore(s.source, { title: 't', tempoBpm: 60 });
    expect(base.rhythm.tempos).toEqual([{ tick: 0, bpm: 120 }]);
    expect(slow.rhythm.tempos).toEqual([{ tick: 0, bpm: 60 }]);
    const gaps = slow.rhythm.beats.slice(1).map((b, i) => b - slow.rhythm.beats[i]);
    expect(gaps.length).toBe(64);
    for (const g of gaps) expect(g).toBeCloseTo(1, 9);
    expect(slow.rhythm.beats[0]).toBe(0);
    expectConsistent(slow.rhythm);

    const count = s.source.notes.length;
    expect(count / span(slow.source)).toBeCloseTo(count / span(base.source) / 2, 9);
    expect(slow.source.notes.map((n) => [n.onset, n.offset])).toEqual(slow.rhythm.notes.map((n) => [n.srcOnset, n.srcOffset]));
    expect(slow.rhythm.notes.map((n) => [n.start, n.end, n.pitch])).toEqual(base.rhythm.notes.map((n) => [n.start, n.end, n.pitch]));

    const fast = renderDraft(base);
    const calm = renderDraft(slow);
    expect(calm.summary.tempo).toBe(60);
    expect(calm.arrangement!.before.grade!.level).toBeLessThan(fast.arrangement!.before.grade!.level);
    expect(calm.arrangement!.before.score).toBeLessThan(fast.arrangement!.before.score);
    expect(calm.model.notes.map((n) => [n.start, n.end, n.pitch, n.staff])).toEqual(fast.model.notes.map((n) => [n.start, n.end, n.pitch, n.staff]));
    const last = (bytes: Uint8Array) => Math.max(...readMidi(bytes).tracks.flatMap((t) => t.notes.map((n) => n.end)));
    expect(last(calm.midiRaw) / last(fast.midiRaw)).toBeCloseTo(2, 2);
    expect(readMidi(calm.midi).tempos.map((t) => 60e6 / t.usPerQuarter)).toEqual([60]);
  });

  it('keeps the pickup: its first note at 0 s and the downbeat one quarter later at the new tempo', () => {
    const s = importScore(score({ pickup: true, bars: 2 }), 'pickup.musicxml');
    const d = prepareScore(s.source, { title: 't', tempoBpm: 90 });
    expect(d.rhythm.tempos).toEqual([{ tick: -TPQ, bpm: 90 }]);
    expect(d.rhythm.notes[0]).toMatchObject({ start: -TPQ, srcOnset: 0 });
    expect(d.rhythm.notes.find((n) => n.start === 0)!.srcOnset).toBeCloseTo(60 / 90, 9);
    expect(d.rhythm.beats[0]).toBe(0);
    expectConsistent(d.rhythm);
  });

  it('replaces a map of several tempos by one, every second following the ticks', () => {
    const s = importScore(score({ bars: 4, tempo: (b) => (b === 0 ? sound(100) : b === 2 ? sound(50) : '') }), 'two-tempos.musicxml');
    expect(s.source.rhythm!.tempos).toEqual([
      { tick: 0, bpm: 100 },
      { tick: 8 * TPQ, bpm: 50 },
    ]);
    expect(s.hints.tempoAssumed).toBeUndefined();
    const d = prepareScore(s.source, { title: 't', tempoBpm: 75 });
    expect(d.rhythm.tempos).toEqual([{ tick: 0, bpm: 75 }]);
    expectConsistent(d.rhythm);
    d.source.notes.forEach((n, i) => expect(n.onset).toBeCloseTo((d.rhythm.notes[i].start * 60) / (75 * TPQ), 9));
  });

  it("moves a MIDI file's own onsets, its pedal and its beats; the written pedal stays", () => {
    // 480 ppq, no tempo event means 120 bpm
    const ev: SmfEvent[] = [timeSignature(0, 4, 4)];
    for (let k = 0; k < 16; k++) ev.push(noteOn(k * 480 + 1, 0, 60 + (k % 8), 80), noteOff(k * 480 + 400, 0, 60 + (k % 8)));
    const cc64 = (tick: number, value: number): SmfEvent => ({ tick, rank: 2, data: [0xb0, 64, value] });
    ev.push(cc64(0, 127), cc64(1900, 0), cc64(1920, 127), cc64(3800, 0));
    const s = importScore(writeSmf(480, [ev]), 'pedal.mid');
    expect(s.hints.tempoAssumed).toBe(true);
    expect(s.source.pedal).toEqual([
      { on: 0, off: 1900 / 960 },
      { on: 2, off: 3800 / 960 },
    ]);
    const base = prepareScore(s.source, { title: 't' });
    const d = prepareScore(s.source, { title: 't', tempoBpm: 60 });
    d.source.pedal!.forEach((p, i) => {
      expect(p.on).toBeCloseTo(2 * s.source.pedal![i].on, 9);
      expect(p.off).toBeCloseTo(2 * s.source.pedal![i].off, 9);
    });
    d.rhythm.notes.forEach((n, i) => {
      expect(n.srcOnset).toBeCloseTo(2 * base.rhythm.notes[i].srcOnset, 9);
      expect(n.srcOffset).toBeCloseTo(2 * base.rhythm.notes[i].srcOffset, 9);
    });
    expect(d.rhythm.notes[1].srcOnset).toBeCloseTo(1 + 2 / 960, 9);
    d.rhythm.beats.forEach((b, i) => expect(b).toBeCloseTo(2 * base.rhythm.beats[i], 9));
    expect(renderDraft(d).model.pedals).toEqual(renderDraft(base).model.pedals);
    expect(renderDraft(d).model.pedals).toHaveLength(2);
  });

  it('moves the source notes the grid left out (a transposition past the keyboard)', () => {
    const s = importScore(score({ bars: 2 }), 'subset.musicxml');
    const r = s.source.rhythm!;
    const gone = r.notes.findIndex((n) => n.start === TPQ);
    const source: ScoreSource = { ...s.source, rhythm: { ...r, notes: r.notes.filter((_, i) => i !== gone) } };
    const d = prepareScore(source, { title: 't', tempoBpm: 60 });
    expect(d.source.notes).toHaveLength(s.source.notes.length);
    expect(d.source.notes[gone].onset).toBeCloseTo(1, 9);
    expect(d.rhythm.notes.map((n) => n.id)).toEqual(source.rhythm!.notes.map((n) => n.id));
    for (const n of d.rhythm.notes) expect(d.source.notes[n.id].onset).toBeCloseTo(n.srcOnset, 9);
  });

  it('leaves a transcription (no trusted grid) and a grid already at that tempo alone', () => {
    const heard: ScoreSource = { notes: Array.from({ length: 24 }, (_, k) => ({ pitch: 60 + (k % 12), onset: k * 0.25, offset: k * 0.25 + 0.2, hand: null })) };
    const plain = prepareScore(heard, { title: 't' });
    const asked = prepareScore(heard, { title: 't', tempoBpm: 60 });
    expect(asked.rhythm).toEqual(plain.rhythm);
    expect(asked.source).toBe(heard);
    const s = importScore(score({ bars: 2 }), 'same.musicxml');
    expect(prepareScore(s.source, { title: 't', tempoBpm: 120 }).source).toBe(s.source);
  });
});
