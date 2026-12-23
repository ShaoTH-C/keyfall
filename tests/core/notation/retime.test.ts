import { expect, it } from 'vitest';
import { TPQ } from '../../../src/core/contracts.ts';
import { importScore } from '../../../src/core/import/index.ts';
import { readMidi } from '../../../src/core/midi/index.ts';
import { prepareScore, renderDraft } from '../../../src/core/notation/index.ts';

const note = (step: string, octave: number, dur: number, staff: number, tie = '') =>
  `<note><pitch><step>${step}</step><octave>${octave}</octave></pitch><duration>${dur}</duration>${tie && `<tie type="${tie}"/>`}<voice>${staff === 1 ? 1 : 5}</voice><staff>${staff}</staff></note>`;
const attributes = '<attributes><divisions>2</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves></attributes>';
const lefts = [
  note('C', 3, 7, 2) + note('G', 2, 1, 2, 'start'),
  note('G', 2, 8, 2, 'stop'),
  `${note('C', 3, 4, 2)}<forward><duration>1</duration></forward>${note('G', 2, 3, 2)}`,
];
const bar = (left: string, i: number) => `<measure number="${i + 1}">${i ? '' : attributes}${note('C', 5, 4, 1)}${note('D', 5, 4, 1)}<backup><duration>8</duration></backup>${left}</measure>`;
const file = `<?xml version="1.0" encoding="UTF-8"?><score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1">${lefts.map(bar).join('')}</part></score-partwise>`;

it('an accompaniment put on the beat starts there in the score and in both MIDI files', () => {
  const draft = prepareScore(importScore(new TextEncoder().encode(file), 'late.musicxml').source, { title: 't' });
  const left = (midi: Uint8Array) => readMidi(midi).tracks.find((t) => t.name === 'Piano LH')!.notes.map((n) => n.start);
  const starts = (retime: boolean) => {
    const r = renderDraft(draft, { level: 4, rules: { retime } });
    const score = r.model.notes.filter((n) => n.staff === 2).sort((a, b) => a.start - b.start);
    return { score: score.map((n) => n.start / TPQ), midi: left(r.midi), raw: left(r.midiRaw) };
  };
  const [on, off] = [starts(true), starts(false)];
  expect(off.score).toEqual([0, 3.5, 8, 10.5]);
  expect(on.score).toEqual([0, 4, 8, 10]);
  expect(off.raw).toEqual([0, 1750, 4000, 5250]);
  expect(on.raw).toEqual([0, 2000, 4000, 5000]);
  expect(on.midi.map((t) => (8 * t) / on.midi[2])).toEqual(on.score);
});
