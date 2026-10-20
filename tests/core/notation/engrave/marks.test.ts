import { describe, expect, it } from 'vitest';
import { TPQ, type QNote, type ScoreModel } from '../../../../src/core/contracts.ts';
import { engrave, toMusicXml } from '../../../../src/core/notation/engrave/index.ts';
import { assignNumbers } from '../../../../src/core/notation/engrave/marks.ts';
import type { EngravedScore } from '../../../../src/core/notation/engrave/types.ts';
import { lintMusicXml } from './lint.ts';
import { EDGE, EDGE_SPARSE, ch, model, n } from './models.ts';

const q = (x: number) => x * TPQ;
const events = (s: EngravedScore) => s.measures.flatMap((m) => m.staves.flatMap((st) => st.voices.flatMap((v) => v.events)));
const heads = (s: EngravedScore) => events(s).flatMap((e) => e.heads);
const head = (s: EngravedScore, id: string) => heads(s).find((h) => h.id === id)!;
const dirs = (s: EngravedScore, staff: 1 | 2) =>
  s.measures.flatMap((m, bar) => m.staves[staff - 1].directions.map((d) => `${bar}:${d.tick / TPQ}:${d.kind === 'dynamic' ? d.level : d.kind === 'wedge' ? `${d.type}${d.number}` : d.type}`));
const compact = (xml: string) => xml.replace(/>\s+</g, '><');
const noteXml = (xml: string, id: string) => new RegExp(`<note id="${id}"[^>]*>.*?</note>`).exec(compact(xml))![0];
const notations = (xml: string, id: string) => /<notations>.*<\/notations>/.exec(noteXml(xml, id))?.[0] ?? '';
const measureXml = (xml: string, num: number) => new RegExp(`<measure number="${num}"[^>]*>.*?</measure>`).exec(compact(xml))![0];

describe('span numbers', () => {
  it('reuses a number once its span stopped earlier in document order, preferring an unused one', () => {
    expect(assignNumbers([{ start: 0, end: 4 }, { start: 5, end: 8 }], 6)).toEqual([1, 1]);
    expect(assignNumbers([{ start: 0, end: 4 }, { start: 4, end: 8 }], 6)).toEqual([1, 2]);
    expect(assignNumbers([{ start: 0, end: 8 }, { start: 2, end: 4 }, { start: 4, end: 6 }], 6)).toEqual([1, 2, 3]);
    expect(assignNumbers([{ start: 0, end: 8 }, { start: 2, end: 4 }, { start: 4, end: 6 }], 2)).toEqual([1, 2, 2]);
    expect(assignNumbers([{ start: 0, end: 4 }, { start: 2, end: 6 }, { start: 4, end: 8 }], 2)).toEqual([1, 2, 1]);
  });

  it('runs out after max concurrent spans', () => {
    const spans = Array.from({ length: 8 }, (_, i) => ({ start: i, end: 20 }));
    expect(assignNumbers(spans, 6)).toEqual([1, 2, 3, 4, 5, 6, undefined, undefined]);
  });
});

describe('marks on the engraved score', () => {
  const s = engrave(EDGE.marks());

  it('numbers overlapping slurs on different staves apart and writes them on the notes', () => {
    expect(s.warnings).toEqual([]);
    expect(head(s, 'n0').slurStarts).toEqual([1]);
    expect(head(s, 'n4').slurStops).toEqual([1]);
    expect(head(s, 'n9').slurStarts).toEqual([2]);
    expect(head(s, 'n10').slurStops).toEqual([2]);
    expect(heads(s).filter((h) => h.slurStarts || h.slurStops).length).toBe(4);
  });

  it('puts articulations on the chord event and the arpeggio sign on every listed head', () => {
    expect(events(s).map((e) => e.articulations?.join('+') ?? '')).toEqual(['', 'staccato', 'accent', 'tenuto', '', '', '', '', '', '', 'staccato']);
    expect(heads(s).filter((h) => h.arpeggiate).map((h) => h.id)).toEqual(['n6', 'n7', 'n8']);
  });

  it('lists directions per staff by tick, stops before starts', () => {
    expect(dirs(s, 1)).toEqual(['0:0:mp', '0:0:crescendo1', '1:4:f', '1:6:stop1', '2:8.5:diminuendo1', '2:12:stop1']);
    expect(dirs(s, 2)).toEqual(['0:0:start', '1:8:stop']);
    expect(s.measures.map((m) => m.rehearsal)).toEqual([undefined, 'A', undefined]);
    expect(s.divisions).toBe(2);
  });
});

describe('marks the writer repairs or drops', () => {
  const s = engrave(EDGE['marks-voices']());

  it('drops slurs to missing notes, reversed, same-note and cross-staff slurs with a warning each', () => {
    expect(s.warnings).toEqual([
      'slur 0-99 dropped: note not written',
      'slur 3-2 dropped: notes not in order',
      'slur 2-8 dropped: notes in different voices',
      'slur 5-5 dropped: notes not in order',
    ]);
  });

  it('chains slurs on one note with different numbers and marks a tied note on its attack only', () => {
    expect(head(s, 'n2').slurStarts).toEqual([1]);
    expect(head(s, 'n1').slurStops).toEqual([1]);
    expect(head(s, 'n1').slurStarts).toEqual([2]);
    expect(head(s, 'n3').slurStops).toEqual([2]);
    expect(head(s, 'n5').slurStarts).toEqual([1]);
    expect(head(s, 'n6').slurStops).toEqual([1]);
    const pieces = events(s).filter((e) => e.heads.some((h) => h.qid === 1));
    expect(pieces.map((e) => e.articulations)).toEqual([['accent'], undefined]);
    expect(pieces[1].heads[0].slurStarts).toBeUndefined();
    expect(pieces[1].heads[0].slurStops).toBeUndefined();
    expect(events(s).find((e) => e.heads.some((h) => h.qid === 3))!.articulations).toEqual(['accent', 'staccato', 'tenuto']);
  });

  it('numbers slurs in file order where a bar writes voice 2 first', () => {
    const base = EDGE.ottava();
    const t = engrave({
      ...base,
      notes: [...base.notes, { ...n('A5', 5, 1, { voice: 2 }), id: 99 }, { ...n('A5', 9, 1, { voice: 2 }), id: 100 }],
      slurs: [{ from: 1, to: 6 }, { from: 99, to: 100 }],
    });
    expect(t.measures[1].staves[0].voice2First).toBe(true);
    expect(t.warnings).toEqual([]);
    expect(head(t, 'n1').slurStarts).toEqual([1]);
    expect(head(t, 'n6').slurStops).toEqual([1]);
    expect(head(t, 'n99').slurStarts).toEqual([2]);
    expect(head(t, 'n100').slurStops).toEqual([2]);
  });

  it('keeps one dynamic per tick, drops bad levels and marks past the end, clips hairpins and pedal spans', () => {
    expect(dirs(s, 1)).toEqual(['0:-1:p', '1:0:mf', '2:4:crescendo1', '2:8:stop1', '3:8:f', '3:8:diminuendo2', '3:12:stop2']);
    expect(dirs(s, 2)).toEqual(['1:0:start', '1:4:stop', '2:4:start', '2:6:stop', '2:6:start', '3:10:stop']);
    expect(s.measures.map((m) => m.rehearsal)).toEqual(['A', undefined, undefined, 'B']);
  });

  it('warns when more than six slurs are open at once', () => {
    const notes = [...ch('C5 D5 E5 F5 G5 A5 B5', 0, 1), n('C6', 1, 1), n('C3', 0, 2)];
    const slurs = notes.slice(0, 7).map((_, i) => ({ from: i, to: 7 }));
    const w: string[] = [];
    toMusicXml(model({ notes, slurs }), { warnings: w });
    expect(w).toEqual(['slur 6-7 dropped: more than 6 slurs open']);
  });

  it('warns for a slur to a note the engraver skipped', () => {
    const bad = { ...n('D5', 1, 1), pitch: 200 };
    const w = engrave(model({ notes: [n('C5', 0, 1), bad, n('E5', 2, 2), n('C3', 0, 4)], slurs: [{ from: 0, to: 1 }, { from: 0, to: 2 }] })).warnings;
    expect(w).toEqual(['slur 0-1 dropped: note not written']);
  });
});

describe('marks in the MusicXML', () => {
  const xml = toMusicXml(EDGE.marks());

  it('writes dynamics, hairpins and the pedal as directions before the note at their tick', () => {
    const m1 = measureXml(xml, 1);
    expect(m1).toContain(
      '<sound tempo="96"/></direction><direction placement="below"><direction-type><dynamics><mp/></dynamics></direction-type><staff>1</staff></direction>' +
        '<direction placement="below"><direction-type><wedge type="crescendo" number="1"/></direction-type><staff>1</staff></direction><note id="n0">',
    );
    expect(m1).toContain('<backup><duration>8</duration></backup><direction placement="below"><direction-type><pedal type="start" line="yes"/></direction-type><staff>2</staff></direction><note id="n6">');
    expect(m1.endsWith('<barline location="right"><bar-style>light-light</bar-style></barline></measure>')).toBe(true);
    const m2 = measureXml(xml, 2);
    expect(m2.startsWith('<measure number="2" id="m2"><direction placement="above"><direction-type><rehearsal enclosure="rectangle">A</rehearsal></direction-type><staff>1</staff></direction>')).toBe(true);
    expect(m2).toContain('<direction placement="below"><direction-type><dynamics><f/></dynamics></direction-type><staff>1</staff></direction><note id="n4">');
    expect(m2).toContain('<direction placement="below"><direction-type><wedge type="stop" number="1"/></direction-type><staff>1</staff></direction><note id="r1">');
    const m3 = measureXml(xml, 3);
    expect(m3).toContain(
      '<direction placement="below"><direction-type><wedge type="diminuendo" number="1"/></direction-type><offset>1</offset><staff>1</staff></direction>' +
        '<direction placement="below"><direction-type><wedge type="stop" number="1"/></direction-type><offset>8</offset><staff>1</staff></direction><note id="n5">',
    );
    expect(m2).toContain('<direction placement="below"><direction-type><pedal type="stop" line="yes"/></direction-type><offset>8</offset><staff>2</staff></direction><note id="n10">');
    expect(m3).not.toContain('<pedal');
    expect(xml).toContain('<divisions>2</divisions>');
  });

  it('writes slurs, articulations and arpeggio signs inside notations', () => {
    expect(notations(xml, 'n0')).toBe('<notations><slur type="start" number="1" placement="above"/></notations>');
    expect(notations(xml, 'n4')).toBe('<notations><slur type="stop" number="1"/></notations>');
    expect(notations(xml, 'n1')).toBe('<notations><articulations><staccato/></articulations></notations>');
    expect(notations(xml, 'n2')).toBe('<notations><articulations><accent/></articulations></notations>');
    expect(notations(xml, 'n3')).toBe('<notations><articulations><tenuto/></articulations></notations>');
    expect(['n6', 'n7', 'n8'].map((id) => notations(xml, id))).toEqual(Array(3).fill('<notations><arpeggiate/></notations>'));
    expect(notations(xml, 'n9')).toBe('<notations><slur type="start" number="2" placement="above"/></notations>');
  });

  it('orders tied, slur, tuplet, articulations and arpeggiate and places voice-2 slurs below', () => {
    const v = toMusicXml(EDGE['marks-voices']());
    expect(notations(v, 'n1')).toBe('<notations><tied type="start"/><slur type="stop" number="1"/><slur type="start" number="2" placement="above"/><articulations><accent/></articulations></notations>');
    expect(notations(v, 'n1-2')).toBe('<notations><tied type="stop"/></notations>');
    expect(notations(v, 'n5')).toBe('<notations><slur type="start" number="1" placement="below"/><articulations><staccato/></articulations></notations>');
    expect(notations(v, 'n3')).toBe('<notations><slur type="stop" number="2"/><articulations><accent/><staccato/><tenuto/></articulations></notations>');
    expect(compact(v).match(/<pedal type="(\w+)"/g)!.map((p) => p.slice(13, -1))).toEqual(['start', 'stop', 'start', 'stop', 'start', 'stop']);
    expect(measureXml(v, 1)).toContain('<direction placement="below"><direction-type><pedal type="stop" line="yes"/></direction-type><offset>4</offset><staff>2</staff></direction><note id="n8">');
    expect(measureXml(v, 2)).toContain(
      '<direction placement="below"><direction-type><pedal type="start" line="yes"/></direction-type><staff>2</staff></direction>' +
        '<direction placement="below"><direction-type><pedal type="stop" line="yes"/></direction-type><offset>2</offset><staff>2</staff></direction>' +
        '<direction placement="below"><direction-type><pedal type="start" line="yes"/></direction-type><offset>2</offset><staff>2</staff></direction><note id="n9">',
    );
    expect(measureXml(v, 0)).toContain('</attributes><direction placement="above"><direction-type><rehearsal enclosure="rectangle">A</rehearsal>');
    expect(measureXml(v, 2).endsWith('<bar-style>light-light</bar-style></barline></measure>')).toBe(true);
    expect(measureXml(v, 3)).toContain('<rehearsal enclosure="rectangle">B</rehearsal>');
    const tr = toMusicXml(model({ notes: [...ch('C5 E5', 0, 1 / 3), n('D5', 1 / 3, 1 / 3), n('E5', 2 / 3, 1 / 3), n('F5', 1, 3), n('C3', 0, 4)], slurs: [{ from: 0, to: 3 }], arpeggios: [{ ids: [0, 1] }], articulations: [{ id: 0, kind: 'accent' }] }));
    expect(noteXml(tr, 'n0')).toContain('<beam number="1">begin</beam><notations><slur type="start" number="1" placement="above"/><tuplet type="start" bracket="no" placement="above"/><articulations><accent/></articulations><arpeggiate/></notations>');
    expect(notations(tr, 'n1')).toBe('<notations><arpeggiate/></notations>');
  });

  it('writes one fermata a staff on the final chord, on the last piece of a tied note', () => {
    const f = { fermata: { seconds: 6 } };
    const m = model({
      notes: [
        n('C5', 0, 1), n('D5', 1, 1), n('E5', 2, 1), n('F5', 3, 1),
        ...ch('E5 G5 C6', 4, 4).map((x) => ({ ...x, ...f })),
        { ...n('G4', 6, 2, { voice: 2 }), ...f },
        { ...n('C2', 0, 8), ...f },
      ],
    });
    expect(events(engrave(m)).filter((e) => e.fermata).map((e) => [e.start / TPQ, e.heads.map((h) => h.qid)])).toEqual([[4, [4, 5, 6]], [4, [8]]]);
    const x = toMusicXml(m);
    expect(compact(x).match(/<fermata[^>]*>/g)).toEqual(['<fermata type="upright"/>', '<fermata type="inverted"/>']);
    expect(notations(x, 'n4')).toBe('<notations><fermata type="upright"/></notations>');
    expect(notations(x, 'n8-2')).toBe('<notations><tied type="stop"/><fermata type="inverted"/></notations>');
    expect(lintMusicXml(x).problems).toEqual([]);
  });

  it('writes nothing extra without marks and passes the dropped marks to the caller', () => {
    const m = EDGE.marks();
    const plain = toMusicXml({ ...m, dynamics: undefined, wedges: undefined, slurs: undefined, articulations: undefined, arpeggios: undefined, sections: undefined, pedals: undefined });
    expect(toMusicXml({ ...m, dynamics: [], wedges: [], slurs: [], articulations: [], arpeggios: [], sections: [], pedals: [] })).toBe(plain);
    for (const tag of ['<direction placement="below">', '<slur', '<articulations>', '<arpeggiate/>', '<rehearsal', 'light-light']) expect(plain).not.toContain(tag);
    const warnings: string[] = [];
    toMusicXml({ ...m, slurs: [{ from: 0, to: 4 }, { from: 4, to: 0 }] }, { warnings });
    expect(warnings).toEqual(['slur 4-0 dropped: notes not in order']);
  });

  it('snaps a letter to the bar holding its tick and skips the double bar on the first bar', () => {
    const x = toMusicXml(model({ notes: [n('C5', 0, 4), n('D5', 4, 4), n('C3', 0, 8)], sections: [{ tick: 0, label: ' A ' }, { tick: q(5), label: 'B' }, { tick: q(8), label: 'C' }] }));
    expect(compact(x).match(/<rehearsal enclosure="rectangle">(\w)<\/rehearsal>/g)).toEqual(['<rehearsal enclosure="rectangle">A</rehearsal>', '<rehearsal enclosure="rectangle">B</rehearsal>']);
    expect(compact(x).match(/<bar-style>([\w-]+)<\/bar-style>/g)).toEqual(['<bar-style>light-light</bar-style>', '<bar-style>light-heavy</bar-style>']);
  });
});

function targetModel(): ScoreModel {
  const notes: QNote[] = [];
  const slurs: NonNullable<ScoreModel['slurs']> = [];
  const articulations: NonNullable<ScoreModel['articulations']> = [];
  const arpeggios: NonNullable<ScoreModel['arpeggios']> = [];
  const pedals: NonNullable<ScoreModel['pedals']> = [];
  const dynamics: NonNullable<ScoreModel['dynamics']> = [];
  const wedges: NonNullable<ScoreModel['wedges']> = [];
  const sections: NonNullable<ScoreModel['sections']> = [];
  const levels = ['mp', 'mf', 'f', 'p'] as const;
  for (let b = 0; b < 100; b++) {
    for (let k = 0; k < 16; k++) {
      if (k % 4 === 0) slurs.push({ from: notes.length, to: notes.length + 3 });
      if (k % 8 === 7) articulations.push({ id: notes.length, kind: 'staccato' });
      notes.push(n(['C5', 'E5', 'G5', 'B5', 'D5', 'F5', 'A5', 'C6'][(k + b) % 8], b * 4 + k / 4, 0.25));
    }
    slurs.push({ from: notes.length, to: notes.length + 7 });
    for (let k = 0; k < 8; k++) {
      if (k % 2) articulations.push({ id: notes.length, kind: 'tenuto' });
      notes.push(n(['C3', 'G3', 'E3', 'G3'][k % 4], b * 4 + k / 2, 0.5));
    }
    const chord = notes.length;
    notes.push(...ch('C4 E4 G4', b * 4, 2, { voice: 2 }), ...ch('D4 F4 A4', b * 4 + 2, 2, { voice: 2 }));
    if (b % 2 === 0) arpeggios.push({ ids: [chord, chord + 1, chord + 2] });
    pedals.push({ start: q(b * 4), end: q(b * 4 + 4) });
    if (b % 8 === 0) dynamics.push({ tick: q(b * 4), level: levels[(b / 8) % 4] });
    if (b % 4 === 2) wedges.push({ start: q(b * 4), end: q(b * 4 + 4), kind: b % 8 === 2 ? 'crescendo' : 'diminuendo' });
    if (b % 16 === 0 && b) sections.push({ tick: q(b * 4), label: String.fromCharCode(64 + b / 16) });
  }
  return { ...model({ notes, tempos: [{ tick: 0, bpm: 80 }] }), slurs, articulations, arpeggios, pedals, dynamics, wedges, sections };
}

function freeze<T>(x: T): T {
  if (x && typeof x === 'object') {
    Object.freeze(x);
    for (const v of Object.values(x)) freeze(v);
  }
  return x;
}

describe('edge input', () => {
  it('writes the directions and the letter of an empty score before the whole-bar rests', () => {
    const m = EDGE_SPARSE['marks-empty']();
    const s = engrave(m);
    expect(s.warnings).toEqual(['slur 0-1 dropped: note not written']);
    expect(dirs(s, 1)).toEqual(['0:0:p', '0:0:crescendo1', '0:4:stop1']);
    expect(dirs(s, 2)).toEqual(['0:0:start', '0:4:stop']);
    expect(s.measures.map((x) => x.rehearsal)).toEqual(['A']);
    const m1 = measureXml(toMusicXml(m), 1);
    expect(m1.match(/<(rehearsal|metronome|dynamics|wedge|pedal|rest)[ >]/g)).toEqual(['<rehearsal ', '<metronome ', '<dynamics>', '<wedge ', '<wedge ', '<rest ', '<pedal ', '<pedal ', '<rest ']);
    expect(m1).toContain('<wedge type="stop" number="1"/></direction-type><offset>4</offset><staff>1</staff></direction><note id="r1"><rest measure="yes"/>');
    expect(m1).toContain('<pedal type="stop" line="yes"/></direction-type><offset>4</offset><staff>2</staff></direction><note id="r2"><rest measure="yes"/>');
    expect(m1).not.toContain('light-light');
  });

  it('puts every mark on a single note', () => {
    const m = EDGE_SPARSE['marks-one']();
    const s = engrave(m);
    expect(s.warnings).toEqual(['slur 0-0 dropped: notes not in order']);
    expect(events(s).map((e) => e.articulations)).toEqual([['accent', 'tenuto'], undefined]);
    expect(head(s, 'n0').arpeggiate).toBeUndefined();
    expect(dirs(s, 1)).toEqual(['0:0:ff', '0:0:diminuendo1', '0:4:stop1']);
    expect(dirs(s, 2)).toEqual(['0:0:start', '0:4:stop']);
    expect(notations(toMusicXml(m), 'n0')).toBe('<notations><articulations><accent/><tenuto/></articulations></notations>');
  });

  it('drops NaN, infinite, out-of-range and malformed marks without a trace', () => {
    const base = EDGE.marks();
    const plain = toMusicXml({ ...base, dynamics: [], wedges: [], slurs: [], articulations: [], arpeggios: [], sections: [], pedals: [] });
    const bad: ScoreModel = {
      ...base,
      dynamics: [
        { tick: NaN, level: 'mp' },
        { tick: Infinity, level: 'f' },
        { tick: -Infinity, level: 'f' },
        { tick: 0, level: 'fff' as 'ff' },
        { tick: 0, level: undefined as unknown as 'ff' },
        { tick: q(12), level: 'pp' },
      ],
      wedges: [
        { start: NaN, end: q(4), kind: 'crescendo' },
        { start: 0, end: NaN, kind: 'diminuendo' },
        { start: 0, end: Infinity, kind: 'crescendo' },
        { start: q(4), end: 0, kind: 'crescendo' },
        { start: 0, end: q(4), kind: 'swell' as 'crescendo' },
        { start: q(12), end: q(16), kind: 'crescendo' },
      ],
      slurs: [
        { from: NaN, to: 1 },
        { from: 0, to: NaN },
      ],
      articulations: [
        { id: NaN, kind: 'staccato' },
        { id: 1, kind: 'marcato' as 'accent' },
      ],
      arpeggios: [{ ids: [NaN, 99] }, { ids: [] }],
      sections: [
        { tick: NaN, label: 'A' },
        { tick: 0, label: '' },
        { tick: 0, label: '   ' },
        { tick: 0, label: 5 as unknown as string },
        { tick: q(12), label: 'B' },
      ],
      pedals: [
        { start: NaN, end: q(4) },
        { start: 0, end: NaN },
        { start: q(4), end: q(4) },
        { start: q(8), end: q(2) },
        { start: q(12), end: q(13) },
      ],
    };
    const w: string[] = [];
    expect(toMusicXml(bad, { warnings: w })).toBe(plain);
    expect(w).toEqual(['slur NaN-1 dropped: note not written', 'slur 0-NaN dropped: note not written']);
  });

  it('keeps six overlapping hairpins and drops the seventh', () => {
    const wedges = Array.from({ length: 7 }, (_, i) => ({ start: 0, end: q(1 + i), kind: 'crescendo' as const }));
    const w: string[] = [];
    const s = engrave(model({ notes: [n('C5', 0, 8), n('C3', 0, 8)], wedges }), { warnings: w });
    expect(w).toEqual(['hairpin at 0 dropped: more than 6 hairpins open']);
    expect(dirs(s, 1).filter((d) => d.includes('crescendo'))).toEqual([1, 2, 3, 4, 5, 6].map((k) => `0:0:crescendo${k}`));
    expect(dirs(s, 1).filter((d) => d.includes('stop'))).toEqual(['0:1:stop1', '0:2:stop2', '0:3:stop3', '0:4:stop4', '1:5:stop5', '1:6:stop6']);
  });

  it('treats notes struck together as one chord: no slur inside it, one articulation, the sign on each written head', () => {
    const notes = [...ch('C5 E5 G5', 0, 2), n('C5', 0, 2), n('A5', 2, 2), n('B5', 4, 4), n('C3', 0, 8)];
    const w: string[] = [];
    const s = engrave(
      model({
        notes,
        slurs: [{ from: 0, to: 1 }, { from: 3, to: 4 }, { from: 2, to: 5 }],
        articulations: [{ id: 0, kind: 'staccato' }, { id: 1, kind: 'staccato' }, { id: 2, kind: 'accent' }, { id: 3, kind: 'tenuto' }],
        arpeggios: [{ ids: [0, 1, 2, 3] }],
      }),
      { warnings: w },
    );
    expect(w).toEqual(['slur 0-1 dropped: notes not in order', 'slur 3-4 dropped: note not written']);
    const chord = events(s)[0];
    expect(chord.heads.map((h) => h.qid)).toEqual([0, 1, 2]);
    expect(chord.articulations).toEqual(['accent', 'staccato']);
    expect(chord.heads.map((h) => !!h.arpeggiate)).toEqual([true, true, true]);
    expect(head(s, 'n2').slurStarts).toEqual([1]);
    expect(head(s, 'n5').slurStops).toEqual([1]);
  });

  it('is deterministic and leaves the model untouched', () => {
    const m = freeze(EDGE['marks-voices']());
    const xml = toMusicXml(m);
    expect(toMusicXml(m)).toBe(xml);
    expect(engrave(m).warnings).toEqual(engrave(m).warnings);
  });

  it('writes 3,000 marked notes over 100 bars in well under a second', () => {
    const m = targetModel();
    expect(m.notes.length).toBe(3000);
    let best = Infinity;
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      toMusicXml(m);
      best = Math.min(best, performance.now() - t0);
    }
    expect(best).toBeLessThan(1000);
    const s = engrave(m);
    expect(s.warnings).toEqual([]);
    expect(heads(s).filter((h) => h.slurStarts).length).toBe(500);
    expect(heads(s).filter((h) => h.slurStops).length).toBe(500);
    expect(heads(s).filter((h) => h.arpeggiate).length).toBe(150);
    expect(events(s).filter((e) => e.articulations).length).toBe(600);
    expect(dirs(s, 1).length).toBe(13 + 2 * 25);
    expect(dirs(s, 2).length).toBe(200);
    expect(s.measures.filter((x) => x.rehearsal).length).toBe(6);
    expect(lintMusicXml(toMusicXml(m)).problems).toEqual([]);
  });
});
