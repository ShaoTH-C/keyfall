import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { TPQ, type ImportedScore } from '../../../src/core/contracts.ts';
import { importScore } from '../../../src/core/import/index.ts';
import { validateMusicXml } from '../notation/engrave/harness.ts';
import { expectConsistent } from './consistent.ts';

const dir = fileURLToPath(new URL('../../fixtures/import/', import.meta.url));
const load = (name: string) => importScore(new Uint8Array(readFileSync(dir + name)), name);
const utf8 = new TextEncoder();
const read = (xml: string) => importScore(utf8.encode(xml), 'test.musicxml');

type Row = [number, number, number, string];
const rows = (s: ImportedScore): Row[] =>
  s.source.rhythm!.notes.map((n): Row => [n.pitch, n.start, n.end, n.hand ?? '-']).sort((a, b) => a[1] - b[1] || a[0] - b[0] || a[3].localeCompare(b[3]));
const q = (x: number) => Math.round(x * TPQ);
const row = (pitch: number, start: number, end: number, hand: string): Row => [pitch, q(start), q(end), hand];
const sorted = (r: Row[]) => [...r].sort((a, b) => a[1] - b[1] || a[0] - b[0] || a[3].localeCompare(b[3]));

function score(body: string, o: { staves?: number; divisions?: number; time?: string; key?: string; name?: string; head?: string; tempo?: string } = {}): string {
  const attrs = `<attributes><divisions>${o.divisions ?? 1}</divisions>${o.key ?? '<key><fifths>0</fifths></key>'}${o.time ?? '<time><beats>4</beats><beat-type>4</beat-type></time>'}<staves>${o.staves ?? 2}</staves></attributes>${o.tempo ?? '<sound tempo="100"/>'}`;
  return `<?xml version="1.0" encoding="UTF-8"?><score-partwise version="4.0">${o.head ?? ''}<part-list><score-part id="P1"><part-name>${o.name ?? 'Piano'}</part-name></score-part></part-list><part id="P1">${body.replace('<attributes/>', attrs)}</part></score-partwise>`;
}
const note = (step: string, octave: number, dur: number, extra = '', staff = 1, voice = 1) =>
  `<note>${extra.includes('<chord/>') ? '<chord/>' : ''}<pitch><step>${step}</step><octave>${octave}</octave></pitch><duration>${dur}</duration>${extra.replace('<chord/>', '')}<voice>${voice}</voice><staff>${staff}</staff></note>`;
const rest = (dur: number, staff = 1) => `<note><rest/><duration>${dur}</duration><staff>${staff}</staff></note>`;
const backup = (dur: number) => `<backup><duration>${dur}</duration></backup>`;

describe('MuseScore-style fixtures', () => {
  it('validate against the MusicXML 4.0 schema (entities written out)', async () => {
    const names = [
      'pickup-ties.musicxml',
      'voices-chords.musicxml',
      'parts.musicxml',
      'parts.timewise.musicxml',
      'merged-repeats.musicxml',
      'repeats-jumps.musicxml',
      'two-endings.musicxml',
      'double-repeat.musicxml',
    ];
    const docs = names.map((name) => ({ name, xml: readFileSync(dir + name, 'utf8').replace('&egrave;', 'è').replace('&agrave;', 'à') }));
    const errors = await validateMusicXml(docs);
    expect(Object.fromEntries(errors)).toEqual(Object.fromEntries(names.map((n) => [n, []])));
  });

  it('pickup bar, a tie over the bar line, a divisions change and triplets', () => {
    const s = load('pickup-ties.musicxml');
    expect(s.format).toBe('musicxml');
    expect(rows(s)).toEqual(
      sorted([
        row(72, -1, 0, 'R'), row(77, 0, 1, 'R'), row(81, 1, 4, 'R'), row(79, 4, 4.5, 'R'), row(77, 4.5, 5, 'R'), row(76, 5, 6, 'R'),
        row(74, 6, 6 + 1 / 3, 'R'), row(72, 6 + 1 / 3, 6 + 2 / 3, 'R'), row(70, 6 + 2 / 3, 7, 'R'), row(72, 7, 9, 'R'), row(77, 9, 12, 'R'),
        row(53, 0, 3, 'L'), row(48, 3, 5, 'L'), row(52, 3, 5, 'L'), row(55, 3, 5, 'L'), row(46, 6, 8, 'L'), row(45, 8, 9, 'L'), row(41, 9, 12, 'L'), row(48, 9, 12, 'L'),
      ]),
    );
    const r = s.source.rhythm!;
    expect(r).toMatchObject({ regime: 'quantised', timeSignature: [3, 4], beatTicks: TPQ, pickupTicks: TPQ, measures: 5, tempos: [{ tick: -TPQ, bpm: 90 }], quantizeErrorMs: 0, alternatives: [] });
    expect(r.beats.length).toBe(14);
    expect(r.beats[0]).toBe(0);
    expect(r.beats[1]).toBeCloseTo(60 / 90, 9);
    expect(s.hints).toEqual({ hands: 'staves', warnings: [], tempoBpm: 90, timeSignature: [3, 4], pickupQuarters: 1, title: 'Pickup and Ties', composer: 'keyfall tests', keyFifths: -1, mode: 'major' });
    expect(r.notes[0]).toMatchObject({ pitch: 72, velocity: 80, srcOnset: 0 });
    expect(r.notes.slice(1).every((n) => n.velocity === 72)).toBe(true);
    expect(s.source.notes.map((n) => [n.pitch, n.onset, n.offset, n.hand])).toEqual(r.notes.map((n) => [n.pitch, n.srcOnset, n.srcOffset, n.hand]));
    expect(r.notes.find((n) => n.pitch === 81)!.srcOffset).toBeCloseTo(5 * (60 / 90), 9);
  });

  it('builds a consistent rhythm (ids, order, bars, beats, seconds) for every fixture', () => {
    for (const name of ['pickup-ties.musicxml', 'voices-chords.musicxml', 'parts.musicxml', 'merged-repeats.musicxml', 'repeats-jumps.musicxml', 'two-endings.musicxml', 'double-repeat.musicxml']) {
      expectConsistent(load(name).source.rhythm!);
    }
  });

  it('plays a repeat with first and second endings', () => {
    const s = load('two-endings.musicxml');
    expect(rows(s)).toEqual(
      sorted([
        row(67, 0, 2, 'R'), row(69, 2, 4, 'R'), row(43, 0, 4, 'L'), row(71, 4, 8, 'R'), row(50, 4, 8, 'L'), row(69, 8, 12, 'R'), row(50, 8, 12, 'L'),
        row(67, 12, 14, 'R'), row(69, 14, 16, 'R'), row(43, 12, 16, 'L'), row(71, 16, 20, 'R'), row(50, 16, 20, 'L'),
        row(67, 20, 24, 'R'), row(43, 20, 24, 'L'), row(74, 24, 28, 'R'), row(47, 24, 28, 'L'),
      ]),
    );
    const r = s.source.rhythm!;
    expect(r).toMatchObject({ measures: 7, pickupTicks: 0, timeSignature: [4, 4], tempos: [{ tick: 0, bpm: 100 }] });
    expect(r.beats.length).toBe(29);
    expect(r.beats[28]).toBeCloseTo(28 * 0.6, 9);
    expect(s.hints).toMatchObject({ title: 'Two Endings', keyFifths: 1, warnings: ['repeats expanded: 1'] });
  });

  it('plays two repeated sections back to back, the second three times', () => {
    const s = load('double-repeat.musicxml');
    const r = s.source.rhythm!;
    const right = r.notes.filter((n) => n.hand === 'R');
    expect(right.map((n) => n.pitch)).toEqual([72, 74, 72, 74, 76, 77, 76, 77, 76, 77, 79]);
    expect(right.map((n) => [n.start / TPQ, n.end / TPQ])).toEqual(right.map((_, k) => [3 * k, 3 * k + 3]));
    expect(r.notes.filter((n) => n.hand === 'L').map((n) => n.pitch)).toEqual([48, 43, 48, 43, 48, 41, 48, 41, 48, 41, 48]);
    expect(r).toMatchObject({ measures: 11, beatTicks: TPQ, timeSignature: [3, 4], tempos: [{ tick: 0, bpm: 80 }] });
    expect(r.beats.length).toBe(34);
    expect(s.hints.warnings).toEqual(['repeats expanded: 3']);
  });

  it('reads the .mxl with the score in a subfolder and no mimetype like the plain file', () => {
    expect(load('pickup-ties.mxl')).toEqual(load('pickup-ties.musicxml'));
  });

  it('voices, a chord split over voices and staves, grace notes, forward, tempo changes', () => {
    const s = load('voices-chords.musicxml');
    expect(rows(s)).toEqual(
      sorted([
        row(76, 0, 2, 'R'), row(74, 2, 4, 'R'), row(71, 1, 2, 'R'), row(67, 1, 2, 'R'), row(69, 2, 3, 'R'), row(67, 3, 4, 'R'), row(64, 3, 4, 'R'),
        row(48, 0, 4, 'L'), row(55, 0, 4, 'L'), row(60, 0, 4, 'R'), row(72, 4, 8, 'R'), row(76, 4, 8, 'R'), row(79, 4, 8, 'R'),
      ]),
    );
    expect(s.source.rhythm!.tempos).toEqual([
      { tick: 0, bpm: 66 },
      { tick: q(6), bpm: 80 },
    ]);
    expect(s.hints).toMatchObject({ title: 'Voices and Chords', keyFifths: 0, mode: 'major', tempoBpm: 66, warnings: ['1 grace notes skipped'] });
  });

  it('takes the grand-staff piano out of several parts, with the tempo from another part', () => {
    const s = load('parts.musicxml');
    expect(rows(s)).toEqual(sorted([row(71, 0, 1, 'R'), row(72, 1, 1.5, 'R'), row(74, 1.5, 3, 'R'), row(43, 0, 3, 'L'), row(67, 3, 6, 'R'), row(43, 3, 6, 'L')]));
    expect(s.source.rhythm).toMatchObject({ timeSignature: [6, 8], beatTicks: 1.5 * TPQ, measures: 2, tempos: [{ tick: 0, bpm: 90 }] });
    expect(s.hints).toMatchObject({ title: 'Flute, Piano and Drums', keyFifths: 1, warnings: ['1 other parts ignored: Flute'] });
  });

  it('reads a timewise score like its partwise twin', () => {
    expect(load('parts.timewise.musicxml')).toEqual(load('parts.musicxml'));
  });

  it('merges single-staff parts at sounding pitch, expands the repeat past its first volta, resolves DTD entities', () => {
    const s = load('merged-repeats.musicxml');
    expect(rows(s)).toEqual(
      sorted([row(72, 0, 4, 'R'), row(74, 4, 6, 'R'), row(76, 6, 8, 'R'), row(72, 8, 12, 'R'), row(48, 0, 4, 'L'), row(43, 4, 8, 'L'), row(48, 8, 12, 'L')]),
    );
    expect(s.source.rhythm!.measures).toBe(3);
    expect(s.hints).toMatchObject({ title: 'Pièce à deux', hands: 'staves', keyFifths: 0, tempoBpm: 120 });
    expect(s.hints.warnings).toEqual(['2 parts merged into one piano score', 'D.C./D.S. written only as text: not followed', 'repeats expanded: 1', 'no tempo marking: 120 bpm assumed']);
  });

  it('plays repeats, voltas and D.S. al Coda in order, and reads the header credits', () => {
    const s = load('repeats-jumps.musicxml');
    const melody = [72, 74, 76, 74, 77, 79, 81, 83, 79, 81, 84];
    expect(rows(s)).toEqual(sorted([...melody.map((p, k) => row(p, 4 * k, 4 * k + 4, 'R')), row(48, 0, 4, 'L')]));
    expect(s.source.rhythm).toMatchObject({ measures: 11, tempos: [{ tick: 0, bpm: 120 }] });
    expect(s.hints).toMatchObject({ title: 'Repeats and Jumps', subtitle: 'Op. 1', composer: 'Test Composer', arranger: 'Test Arranger' });
    expect(s.hints.warnings).toEqual(['repeats expanded: 1', 'D.C./D.S. jumps followed: 1']);
  });
});

describe('MusicXML reading rules', () => {
  it('converts every duration with the divisions in force, even mid-measure', () => {
    const s = read(score(`<measure><attributes/>${note('C', 5, 1)}<attributes><divisions>3</divisions></attributes>${note('D', 5, 1)}${note('E', 5, 2)}${note('F', 5, 6)}</measure>`));
    expect(rows(s)).toEqual([row(72, 0, 1, 'R'), row(74, 1, 4 / 3, 'R'), row(76, 4 / 3, 2, 'R'), row(77, 2, 4, 'R')]);
  });

  it('rounds positions that 960 ticks per quarter cannot hold and says so', () => {
    const notes = Array.from({ length: 7 }, () => note('C', 5, 1)).join('');
    const s = read(score(`<measure><attributes/><attributes><divisions>7</divisions></attributes>${notes}${rest(21)}</measure>`));
    expect(rows(s).map((r) => r[1])).toEqual([0, 137, 274, 411, 549, 686, 823]);
    expect(s.hints.warnings).toContain('12 note positions rounded to 1/960 of a quarter');
  });

  it('reads a chord after a backup as a note of its own and clamps a backup past the bar start', () => {
    const s = read(score(`<measure><attributes/>${note('C', 5, 4)}${backup(4)}${note('E', 5, 4, '<chord/>')}${backup(8)}${note('C', 3, 4, '', 2)}</measure>`));
    expect(rows(s)).toEqual(sorted([row(72, 0, 4, 'R'), row(76, 0, 4, 'R'), row(48, 0, 4, 'L')]));
    expect(s.hints.warnings).toEqual(['1 chord notes without a main note read as separate notes', '1 backups past the start of their measure clamped']);
  });

  it('joins ties from <tie>, falls back to <tied>, and leaves loose ties as plain notes', () => {
    const tie = (t: string) => `<tie type="${t}"/>`;
    const tied = (t: string) => `<notations><tied type="${t}"/></notations>`;
    const s = read(
      score(
        `<measure><attributes/>${note('C', 5, 2)}${note('E', 5, 2, tie('start'))}${backup(4)}${note('C', 3, 4, tied('start'), 2)}</measure>` +
          `<measure>${note('E', 5, 1, tie('stop') + tie('start'))}${note('E', 5, 1, tie('stop'))}${note('G', 5, 2, tie('stop'))}${backup(4)}${note('C', 3, 4, tied('stop'), 2)}</measure>` +
          `<measure>${note('A', 5, 4, tie('start'))}${backup(4)}${note('C', 3, 4, '', 2)}</measure>`,
      ),
    );
    expect(rows(s)).toEqual(sorted([row(72, 0, 2, 'R'), row(76, 2, 6, 'R'), row(48, 0, 8, 'L'), row(79, 6, 8, 'R'), row(81, 8, 12, 'R'), row(48, 8, 12, 'L')]));
    expect(s.hints.warnings).toEqual(['2 ties without a matching note ignored']);
  });

  it('matches a tie to the note of its own voice when two voices hold the same pitch', () => {
    const s = read(
      score(
        `<measure><attributes/>${note('C', 5, 4, '<tie type="start"/>', 1, 1)}${backup(4)}${note('C', 5, 2, '<tie type="start"/>', 1, 2)}${note('D', 5, 2, '', 1, 2)}</measure>` +
          `<measure>${note('C', 5, 2, '<tie type="stop"/>', 1, 1)}${note('E', 5, 2, '', 1, 1)}${backup(4)}${note('C', 5, 4, '', 1, 2)}</measure>`,
      ),
    );
    expect(rows(s)).toEqual(sorted([row(72, 0, 6, 'R'), row(72, 0, 2, 'R'), row(74, 2, 4, 'R'), row(72, 4, 8, 'R'), row(76, 6, 8, 'R')]));
    expect(s.hints.warnings).toEqual(['1 ties without a matching note ignored']);
  });

  it('skips grace notes even with a duration, silent cue notes and unpitched notes, keeping the cursor right', () => {
    const s = read(
      score(
        `<measure><attributes/><note><grace/><pitch><step>B</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice></note>` +
          `<note><cue/><pitch><step>G</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice></note>${note('C', 5, 1)}` +
          `<note><unpitched><display-step>E</display-step><display-octave>4</display-octave></unpitched><duration>1</duration></note>${note('D', 5, 1)}</measure>`,
      ),
    );
    expect(rows(s)).toEqual([row(72, 1, 2, 'R'), row(74, 3, 4, 'R')]);
    expect(s.hints.warnings).toEqual(['1 grace notes skipped', '1 unpitched (percussion) notes skipped']);
  });

  it('reads tempo from sound, then metronome (dots, "c. 120"), placed at the cursor plus offset', () => {
    const metronome = (unit: string, dots: number, pm: string, offset = '') =>
      `<direction><direction-type><metronome><beat-unit>${unit}</beat-unit>${'<beat-unit-dot/>'.repeat(dots)}<per-minute>${pm}</per-minute></metronome></direction-type>${offset}</direction>`;
    const s = read(
      score(
        `<measure><attributes/>${metronome('quarter', 0, 'c. 120')}${note('C', 5, 2)}${metronome('half', 1, '30', '<offset>1</offset>')}${note('D', 5, 2)}</measure>` +
          `<measure><sound tempo="72.5"/>${note('E', 5, 2)}<direction><direction-type><words>Lento</words></direction-type><sound tempo="50"/></direction>${metronome('eighth', 0, '200')}${note('F', 5, 2)}</measure>`,
      ),
    );
    expect(s.source.rhythm!.tempos).toEqual([
      { tick: 0, bpm: 120 },
      { tick: q(3), bpm: 90 },
      { tick: q(4), bpm: 72.5 },
      { tick: q(6), bpm: 100 },
    ]);
  });

  it('takes the sound tempo over the metronome mark in one direction, and the last of two parts on one tick', () => {
    const both = `<direction><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>60</per-minute></metronome></direction-type><sound tempo="61"/></direction>`;
    expect(read(score(`<measure><attributes/>${both}${note('C', 5, 4)}</measure>`)).source.rhythm!.tempos).toEqual([{ tick: 0, bpm: 61 }]);
  });

  it('reads mode and key changes; a non-traditional key is not passed on', () => {
    const minor = read(score(`<measure><attributes/>${note('A', 4, 4)}</measure><measure><attributes><key><fifths>2</fifths></key></attributes>${note('B', 4, 4)}</measure>`, { key: '<key><fifths>0</fifths><mode>minor</mode></key>' }));
    expect(minor.hints).toMatchObject({ keyFifths: 0, mode: 'minor', warnings: ['key changes are not carried over: the first key is used'] });
    const odd = read(score(`<measure><attributes/>${note('A', 4, 4)}</measure>`, { key: '<key><key-step>F</key-step><key-alter>1</key-alter></key>' }));
    expect(odd.hints.keyFifths).toBeUndefined();
    expect(odd.hints.warnings).toEqual(['non-traditional key signature ignored']);
  });

  it('sums composite metres, warns about metre changes and unmetered music, defaults to 4/4', () => {
    const composite = read(score(`<measure><attributes/>${note('C', 5, 5)}</measure>`, { divisions: 2, time: '<time><beats>3+2</beats><beat-type>8</beat-type></time>' }));
    expect(composite.source.rhythm!.timeSignature).toEqual([5, 8]);
    expect(composite.hints.warnings).toEqual(['composite time signatures are read as their sum; only the first of several is used']);
    const change = read(score(`<measure><attributes/>${note('C', 5, 4)}</measure><measure><attributes><time><beats>3</beats><beat-type>4</beat-type></time></attributes>${note('D', 5, 3)}</measure>${`<measure>${note('E', 5, 3)}</measure>`}`));
    expect(change.source.rhythm!.timeSignature).toEqual([4, 4]);
    expect(change.hints.warnings).toEqual(['time signature changes are not supported: 4/4 is used throughout', 'bar lines from measure 3 on follow the time signature, not the file']);
    const free = read(score(`<measure><attributes/>${note('C', 5, 7)}</measure>`, { time: '<time><senza-misura/></time>' }));
    expect(free.source.rhythm!.timeSignature).toEqual([4, 4]);
    expect(free.hints.warnings).toEqual(['unmetered (senza-misura) music is barred by the first time signature', 'no time signature: 4/4 assumed']);
  });

  it('takes a pickup written with its own short time signature', () => {
    const s = read(score(`<measure><attributes/>${note('G', 4, 1)}</measure><measure><attributes><time><beats>4</beats><beat-type>4</beat-type></time></attributes>${note('C', 5, 4)}</measure>`, { time: '<time><beats>1</beats><beat-type>4</beat-type></time>' }));
    expect(s.source.rhythm).toMatchObject({ timeSignature: [4, 4], pickupTicks: TPQ, measures: 2 });
    expect(rows(s)).toEqual([row(67, -1, 0, 'R'), row(72, 0, 4, 'R')]);
    expect(s.hints.warnings).toEqual([]);
  });

  it('keeps a bar split in two halves, pads a lone short measure, fills an empty one', () => {
    const s = read(
      score(
        `<measure><attributes/>${note('C', 5, 4)}</measure><measure>${note('D', 5, 2)}</measure><measure implicit="yes">${note('E', 5, 2)}</measure>` +
          `<measure>${note('F', 5, 3)}</measure><measure/><measure>${note('G', 5, 4)}</measure>`,
      ),
    );
    expect(rows(s)).toEqual([row(72, 0, 4, 'R'), row(74, 4, 6, 'R'), row(76, 6, 8, 'R'), row(77, 8, 11, 'R'), row(79, 16, 20, 'R')]);
    expect(s.source.rhythm!.measures).toBe(5);
    expect(s.hints.warnings).toEqual(['1 measures shorter than their time signature were padded with rests']);
  });

  it('takes velocity from note dynamics, then the last sound dynamics', () => {
    const s = read(score(`<measure><attributes/><note dynamics="50"><pitch><step>C</step><octave>5</octave></pitch><duration>2</duration></note><sound dynamics="100"/>${note('D', 5, 2)}</measure>`));
    expect(s.source.rhythm!.notes.map((n) => n.velocity)).toEqual([45, 90]);
  });

  it('rounds microtones and skips notes out of the MIDI range or without a pitch', () => {
    const s = read(
      score(
        `<measure><attributes/><note><pitch><step>C</step><alter>0.5</alter><octave>5</octave></pitch><duration>1</duration></note>` +
          `<note><pitch><step>C</step><octave>10</octave></pitch><duration>1</duration></note><note><pitch><step>H</step><octave>4</octave></pitch><duration>1</duration></note>${note('D', 5, 1)}</measure>`,
      ),
    );
    expect(rows(s)).toEqual([row(73, 0, 1, 'R'), row(74, 3, 4, 'R')]);
    expect(s.hints.warnings).toEqual(['1 notes outside the MIDI range skipped', '1 notes without a readable pitch skipped', '1 microtonal alterations rounded to semitones']);
  });

  it('splits a single staff at middle C, gives staff 3 of a three-staff part to the left hand', () => {
    const one = read(score(`<measure><attributes/>${note('C', 5, 2)}${note('B', 3, 2)}</measure>`, { staves: 1 }));
    expect(rows(one)).toEqual([row(72, 0, 2, 'R'), row(59, 2, 4, 'L')]);
    expect(one.hints).toMatchObject({ hands: 'none', warnings: ['2 notes without a hand in the file split at middle C'] });
    const three = read(score(`<measure><attributes/>${note('C', 6, 4)}${backup(4)}${note('C', 4, 4, '', 2)}${backup(4)}${note('C', 2, 4, '', 3)}</measure>`, { staves: 3 }));
    expect(rows(three)).toEqual(sorted([row(84, 0, 4, 'R'), row(60, 0, 4, 'L'), row(36, 0, 4, 'L')]));
  });

  it('takes hands from part names when merging single-staff parts', () => {
    const xml = `<score-partwise><part-list><score-part id="A"><part-name>Left Hand</part-name></score-part><score-part id="B"><part-name>Right Hand</part-name></score-part></part-list>
      <part id="A"><measure><attributes><divisions>1</divisions></attributes>${note('C', 5, 4)}</measure></part>
      <part id="B"><measure><attributes><divisions>1</divisions></attributes>${note('C', 3, 4)}</measure></part></score-partwise>`;
    const s = read(xml);
    expect(rows(s)).toEqual(sorted([row(72, 0, 4, 'L'), row(48, 0, 4, 'R')]));
    expect(s.hints.warnings).toEqual([
      '2 parts merged into one piano score',
      'no time signature: 4/4 assumed',
      'no tempo marking: 120 bpm assumed',
      'hand names look swapped: the right-hand part sits more than an octave below the left',
    ]);
  });

  it('prefers the part named or sounding like a piano among grand-staff parts', () => {
    const part = (id: string, step: string) => `<part id="${id}"><measure><attributes><divisions>1</divisions><staves>2</staves></attributes>${note(step, 4, 4)}</measure></part>`;
    const xml = `<score-partwise><part-list><score-part id="H"><part-name>Harp</part-name></score-part><score-part id="K"><part-name>Konzertflügel</part-name></score-part></part-list>${part('H', 'C')}${part('K', 'D')}</score-partwise>`;
    const s = read(xml);
    expect(rows(s)).toEqual([row(62, 0, 4, 'R')]);
    expect(s.hints.warnings[0]).toBe('1 other parts ignored: Harp');
  });

  it('decodes UTF-16 with a byte-order mark and a declared 8-bit encoding', () => {
    const xml = score(`<measure><attributes/>${note('C', 5, 4)}</measure>`, { head: '<movement-title>Für Elise</movement-title>' });
    const le = new Uint8Array(2 + 2 * xml.length);
    le.set([0xff, 0xfe]);
    for (let i = 0; i < xml.length; i++) le.set([xml.charCodeAt(i) & 255, xml.charCodeAt(i) >> 8], 2 + 2 * i);
    expect(importScore(le, 'x.xml').hints.title).toBe('Für Elise');
    const latin = xml.replace('encoding="UTF-8"', 'encoding="ISO-8859-1"');
    const bytes = Uint8Array.from(latin, (ch) => ch.charCodeAt(0));
    expect(importScore(bytes, 'x.xml').hints.title).toBe('Für Elise');
  });

  it('takes the title from work-title, then movement-title, then a title credit', () => {
    const credit = '<credit page="1"><credit-type>title</credit-type><credit-words>Credit Title</credit-words></credit>';
    const body = `<measure><attributes/>${note('C', 5, 4)}</measure>`;
    expect(read(score(body, { head: credit })).hints.title).toBe('Credit Title');
    expect(read(score(body, { head: `<movement-title>Movement</movement-title>${credit}` })).hints.title).toBe('Movement');
    expect(read(score(body, { head: '<work><work-title>Work</work-title></work><movement-title>Movement</movement-title>' })).hints.title).toBe('Work');
  });

  const bars = (...ms: string[]) => ms.map((m, i) => `<measure number="${i + 1}">${i ? '' : '<attributes/>'}${m}</measure>`).join('');
  const rpt = (dir: 'forward' | 'backward', times?: number) =>
    `<barline location="${dir === 'forward' ? 'left' : 'right'}"><repeat direction="${dir}"${times ? ` times="${times}"` : ''}/></barline>`;
  const volta = (n: string, type: string) => `<barline location="${type === 'start' ? 'left' : 'right'}"><ending number="${n}" type="${type}"/></barline>`;
  const jump = (attrs: string) => `<direction><direction-type><words>x</words></direction-type><sound ${attrs}/></direction>`;
  const melody = (s: ImportedScore) => rows(s).map((r) => r[0]);

  it('plays a three-time repeat with voltas for passes 1-2 and 3', () => {
    const s = read(score(bars(note('C', 5, 4), volta('1, 2', 'start') + note('D', 5, 4) + volta('1, 2', 'stop') + rpt('backward', 3), volta('3', 'start') + note('E', 5, 4) + volta('3', 'discontinue'))));
    expect(melody(s)).toEqual([72, 74, 72, 74, 72, 76]);
    expect(s.hints.warnings).toEqual(['repeats expanded: 2']);
  });

  it('keeps bar lines when a repeated section starts with the pickup and ends with its complement', () => {
    const s = read(score(bars(note('G', 4, 1), note('C', 5, 4), note('D', 5, 3) + rpt('backward'), note('E', 5, 4))));
    expect(rows(s)).toEqual([row(67, -1, 0, 'R'), row(72, 0, 4, 'R'), row(74, 4, 7, 'R'), row(67, 7, 8, 'R'), row(72, 8, 12, 'R'), row(74, 12, 15, 'R'), row(76, 16, 20, 'R')]);
    expect(s.source.rhythm).toMatchObject({ pickupTicks: TPQ, measures: 6 });
    expect(s.hints.warnings).toEqual(['repeats expanded: 1', '1 measures shorter than their time signature were padded with rests']);
  });

  it('follows D.C. al Fine once, without the repeats', () => {
    const s = read(score(bars(rpt('forward') + note('C', 5, 4), note('D', 5, 4) + jump('fine="yes"') + rpt('backward'), note('E', 5, 4) + jump('dacapo="yes"'))));
    expect(melody(s)).toEqual([72, 74, 72, 74, 76, 72, 74]);
    expect(s.hints.warnings).toEqual(['repeats expanded: 1', 'D.C./D.S. jumps followed: 1']);
  });

  it('reads a jump without a target as written and says so', () => {
    const s = read(score(bars(note('C', 5, 4), note('D', 5, 4) + jump('dalsegno="segno"'))));
    expect(melody(s)).toEqual([72, 74]);
    expect(s.hints.warnings).toEqual(['1 D.S./To Coda jumps without a segno or coda not followed']);
  });

  it('takes subtitle, composer and arranger from credits when the header has none', () => {
    const credit = (type: string, words: string) => `<credit page="1"><credit-type>${type}</credit-type><credit-words>${words}</credit-words></credit>`;
    const head = '<movement-title>Main</movement-title>' + credit('subtitle', 'Sub') + credit('composer', 'Comp') + credit('arranger', 'Arr');
    expect(read(score(bars(note('C', 5, 4)), { head })).hints).toMatchObject({ title: 'Main', subtitle: 'Sub', composer: 'Comp', arranger: 'Arr' });
    const movement = read(score(bars(note('C', 5, 4)), { head: '<work><work-title>Sonata</work-title></work><movement-title>II. Adagio</movement-title>' }));
    expect(movement.hints).toMatchObject({ title: 'Sonata', subtitle: 'II. Adagio' });
  });

  it('splits the notes of unnamed merged parts at middle C when other parts are named', () => {
    const p = (id: string, n: string) => `<part id="${id}"><measure><attributes><divisions>1</divisions></attributes><sound tempo="90"/>${n}</measure></part>`;
    const list = ['Right Hand', 'Left Hand', 'Viola'].map((name, i) => `<score-part id="${'ABC'[i]}"><part-name>${name}</part-name></score-part>`).join('');
    const s = read(`<score-partwise><part-list>${list}</part-list>${p('A', note('C', 5, 4))}${p('B', note('C', 3, 4))}${p('C', note('G', 3, 2) + note('G', 4, 2))}</score-partwise>`);
    expect(rows(s)).toEqual(sorted([row(72, 0, 4, 'R'), row(48, 0, 4, 'L'), row(55, 0, 2, 'L'), row(67, 2, 4, 'R')]));
    expect(s.hints.hands).toBe('staves');
    expect(s.hints.warnings).toEqual(['3 parts merged into one piano score', 'no time signature: 4/4 assumed', '2 notes without a hand in the file split at middle C']);
  });

  it('throws clear errors for broken or empty scores', () => {
    const good = score(`<measure><attributes/>${note('C', 5, 4)}</measure>`);
    expect(() => read(good.slice(0, good.length - 40))).toThrow(/not well-formed XML/);
    expect(() => importScore(utf8.encode('<html><body>score-partwise</body></html>'), 'page.xml')).toThrow('not a MusicXML score (root element <html>)');
    expect(() => read('<opus><title>Set</title></opus>')).toThrow(/opus files/);
    expect(() => read('<score-partwise version="4.0"><part-list/></score-partwise>')).toThrow('the score has no parts');
    expect(() => read(score(`<measure><attributes/>${rest(4)}</measure>`))).toThrow('the score has no notes');
  });
});
