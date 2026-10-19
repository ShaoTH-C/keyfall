import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { TPQ } from '../../src/core/contracts.ts';
import { importScore } from '../../src/core/import/index.ts';
import { alignNotes, pairMidi } from '../../tools/marks-eval/align.ts';
import { timelineOf } from '../../tools/marks-eval/timeline.ts';
import { extractTruth, hairpinWord, levelOf } from '../../tools/marks-eval/truth.ts';
import { validateMusicXml } from '../core/notation/engrave/harness.ts';

const dir = fileURLToPath(new URL('./fixtures/', import.meta.url));
const read = (name: string) => readFileSync(dir + name, 'utf8');
const basic = () => extractTruth(read('marks-basic.musicxml'), 'basic');
const repeat = () => extractTruth(read('marks-repeat.musicxml'), 'repeat');

describe('truth extraction', () => {
  it('fixtures validate against the MusicXML 4.0 schema', async () => {
    const names = ['marks-basic.musicxml', 'marks-repeat.musicxml'];
    const errors = await validateMusicXml(names.map((name) => ({ name, xml: read(name) })));
    expect(Object.fromEntries(errors)).toEqual(Object.fromEntries(names.map((n) => [n, []])));
  });

  it('numbers the principal notes in document order with written positions', () => {
    const t = basic();
    expect(t.notes.map((n) => [n.i, n.m, n.pos, n.dur, n.pitch, n.staff, n.chord, n.tie])).toEqual([
      [0, 0, 0, 1, 72, 1, false, ''],
      [1, 0, 1, 1, 74, 1, false, ''],
      [2, 0, 2, 1, 76, 1, false, ''],
      [3, 0, 3, 1, 77, 1, false, ''],
      [4, 0, 0, 4, 48, 2, false, ''],
      [5, 0, 0, 4, 52, 2, true, ''],
      [6, 0, 0, 4, 55, 2, true, ''],
      [7, 1, 0, 1, 72, 1, false, 'start'],
      [8, 1, 1, 1, 72, 1, false, 'stop'],
      [9, 1, 2, 1, 74, 1, false, ''],
      [10, 1, 3, 1, 71, 1, false, ''],
      [11, 2, 0, 4, 76, 1, false, ''],
    ]);
    expect(t.notes[8].head).toBe(7);
    expect(t.notes.filter((n) => n.head !== undefined).length).toBe(1);
    expect(t.counts.grace).toBe(2);
    expect(t.measures.map((m) => [m.length, m.nominal, m.implicit])).toEqual([[4, 4, false], [4, 4, false], [4, 4, false]]);
    expect(t.time).toEqual([4, 4]);
    expect(t.measures[0].time).toEqual([4, 4]);
    expect(t.pages).toBe(2);
    expect(t.systems).toBe(3);
    expect(t.software).toBe('MuseScore 3.6.2');
    expect(t.part).toBe('P1');
  });

  it('reads slurs, moving an end on a grace note to the next principal note and dropping one-note slurs', () => {
    const t = basic();
    expect(t.slurs).toEqual([
      { from: 0, to: 2, staff: 1 },
      { from: 7, to: 9, staff: 1 },
    ]);
    expect(t.counts).toMatchObject({ slurGrace: 2, slurDropped: 1, slurStray: 0, crossStaff: 0 });
  });

  it('reads articulations by contract kind, arpeggio chords, dynamics, hairpins, text, rehearsal and double bars', () => {
    const t = basic();
    expect(t.articulations).toEqual([
      { note: 0, kind: 'staccato', raw: 'staccato' },
      { note: 1, kind: 'accent', raw: 'accent' },
      { note: 2, kind: 'tenuto', raw: 'tenuto' },
      { note: 3, kind: 'staccato', raw: 'staccatissimo' },
    ]);
    expect(t.arpeggios).toEqual([[4, 5, 6]]);
    expect(t.dynamics).toEqual([
      { m: 0, pos: 0, level: 'p', raw: 'p', staff: 1 },
      { m: 2, pos: 0, level: null, raw: 'sf', staff: 2 },
      { m: 2, pos: 0, level: 'pp', raw: 'sempre pp', staff: 1 },
    ]);
    expect(t.wedges).toEqual([{ kind: 'crescendo', from: { m: 1, pos: 0 }, to: { m: 1, pos: 2 }, staff: 1 }]);
    expect(t.texts).toEqual([{ m: 1, pos: 3, kind: 'diminuendo', raw: 'dim.', staff: 1 }]);
    expect(t.rehearsal).toEqual([{ m: 0, label: 'A' }]);
    expect(t.doubleBars).toEqual([2]);
    expect(t.warnings).toEqual([]);
  });

  it('keeps repeat signs and the pickup for the timeline', () => {
    const t = repeat();
    expect(t.measures.map((m) => [m.length, m.implicit, m.marks.forward, m.marks.backward])).toEqual([
      [1, true, false, 0],
      [3, false, true, 0],
      [3, false, false, 2],
      [3, false, false, 0],
    ]);
    expect(t.slurs).toEqual([{ from: 1, to: 2, staff: 1 }]);
    expect(t.dynamics.map((d) => [d.m, d.level])).toEqual([
      [1, 'f'],
      [3, 'pp'],
    ]);
    expect(t.wedges).toEqual([{ kind: 'diminuendo', from: { m: 2, pos: 0 }, to: { m: 2, pos: 3 }, staff: 1 }]);
    expect(t.arpeggios).toEqual([[9, 10]]);
    expect(t.articulations).toEqual([{ note: 5, kind: 'staccato', raw: 'staccato' }]);
    expect(t.pages).toBe(0);
  });

  it('classifies dynamic words', () => {
    expect(['ppp', 'pp', 'p', 'mp', 'mf', 'f', 'ff', 'fff', 'sempre pp', 'p dolce', 'più f'].map(levelOf)).toEqual(['pp', 'pp', 'p', 'mp', 'mf', 'f', 'ff', 'ff', 'pp', 'p', 'f']);
    expect(['sf', 'sfz', 'fz', 'rfz', 'fp', 'dolce', 'ffp'].map(levelOf)).toEqual([null, null, null, null, null, null, null]);
    expect(['cresc.', 'poco a poco cresc.', 'crescendo', 'dim.', 'decresc.', 'dimin.', 'diminuendo', 'dolce', 'rinforz.'].map(hairpinWord)).toEqual([
      'crescendo',
      'crescendo',
      'crescendo',
      'diminuendo',
      'diminuendo',
      'diminuendo',
      'diminuendo',
      null,
      null,
    ]);
  });
});

describe('timeline and alignment with the importer', () => {
  it('lays a repeated section out twice after a pickup bar, like the importer', () => {
    const t = repeat();
    const tl = timelineOf(t);
    expect(tl.play).toEqual([0, 1, 2, 1, 2, 3]);
    expect(tl.starts).toEqual([0, 1, 4, 7, 10, 13, 16]);
    expect(tl.ts).toEqual([3, 4]);
    expect(tl.pickupTicks).toBe(TPQ);
    expect(tl.barTicks).toBe(3 * TPQ);
    expect(tl.ticks(0, 0)).toEqual([-TPQ]);
    expect(tl.ticks(1, 1)).toEqual([TPQ, 7 * TPQ]);
    expect(tl.ticks(3, 0)).toEqual([12 * TPQ]);
    expect([-TPQ, 0, 3 * TPQ - 1, 3 * TPQ, 12 * TPQ].map(tl.bar)).toEqual([0, 1, 1, 2, 5]);
    expect(tl.warnings).toEqual(['repeats expanded: 1']);
    const imp = importScore(new TextEncoder().encode(read('marks-repeat.musicxml')), 'marks-repeat.musicxml');
    const r = imp.source.rhythm!;
    expect([r.timeSignature, r.pickupTicks, r.measures]).toEqual([tl.ts, tl.pickupTicks, 6]);
    const al = alignNotes(t, tl, r.notes);
    expect(al.expected).toBe(r.notes.length);
    expect(al.matched).toBe(r.notes.length);
    expect(al.ids[1]).toHaveLength(2);
    expect(al.ids[7]).toHaveLength(2);
    expect(al.ids[8]).toHaveLength(1);
    expect(al.ids[0]).toHaveLength(1);
    for (const n of t.notes) for (const id of al.ids[n.i]) expect([r.notes[id].pitch, r.notes[id].hand]).toEqual([n.pitch, n.staff === 1 ? 'R' : 'L']);
  });

  it('maps every principal note of the basic fixture and the tie stop to its head', () => {
    const t = basic();
    const tl = timelineOf(t);
    const imp = importScore(new TextEncoder().encode(read('marks-basic.musicxml')), 'marks-basic.musicxml');
    const r = imp.source.rhythm!;
    const al = alignNotes(t, tl, r.notes);
    expect(al.expected).toBe(11);
    expect(al.matched).toBe(11);
    expect(r.notes.length).toBe(11);
    expect(al.ids[8]).toBe(al.ids[7]);
    expect(al.truthOf.size).toBe(11);
    expect(tl.bar(4 * TPQ)).toBe(1);
  });

  it('pairs MIDI notes by onset and pitch, nearest first, each MIDI note once', () => {
    const score = [60, 64, 67, 67].map((pitch, i) => ({ pitch, onset: i * 0.5, offset: i * 0.5 + 0.4, velocity: 80 }));
    const midi = [
      { pitch: 60, onset: 0.01, offset: 0.2, velocity: 40 },
      { pitch: 67, onset: 1.02, offset: 1.4, velocity: 90 },
      { pitch: 72, onset: 0.5, offset: 0.9, velocity: 100 },
    ];
    const v = pairMidi(score, midi);
    expect(v.pairs).toEqual([{ onset: 0.01, offset: 0.2, velocity: 40 }, null, { onset: 1.02, offset: 1.4, velocity: 90 }, null]);
    expect(v.matched).toBe(2);
    expect(v.tolerance).toBe(0.03);
    expect(pairMidi(score, [{ pitch: 64, onset: 0.6, offset: 0.9, velocity: 50 }]).tolerance).toBe(0.12);
  });
});

const asap = path.join(fileURLToPath(new URL('../../', import.meta.url)), '_scratch', 'marks-eval', 'asap', 'asap-dataset-master');

describe.skipIf(!existsSync(asap))('ASAP scores (local data only)', () => {
  it.each(['Bach/Fugue/bwv_846', 'Chopin/Ballades/1', 'Beethoven/Piano_Sonatas/17-1'])('aligns %s with the importer', (piece) => {
    const file = path.join(asap, piece, 'xml_score.musicxml');
    if (!existsSync(file)) return;
    const t = extractTruth(readFileSync(file, 'utf8'), piece);
    const tl = timelineOf(t);
    const r = importScore(new Uint8Array(readFileSync(file)), 'xml_score.musicxml').source.rhythm!;
    const al = alignNotes(t, tl, r.notes);
    expect(al.matched / al.expected).toBeGreaterThan(0.99);
    expect(al.truthOf.size / r.notes.length).toBeGreaterThan(0.99);
  });
});
