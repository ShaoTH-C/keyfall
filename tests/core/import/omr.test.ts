import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { TPQ, type ImportedScore, type ImportOptions } from '../../../src/core/contracts.ts';
import { importScore } from '../../../src/core/import/index.ts';
import { readMxl } from '../../../src/core/import/mxl.ts';
import { decodeXml } from '../../../src/core/import/xml.ts';
import { noteOff, noteOn, tempo, timeSignature, writeSmf } from '../../../src/core/midi/smf.ts';
import { expectConsistent } from './consistent.ts';

const dir = fileURLToPath(new URL('./fixtures/omr/', import.meta.url));
const bytes = (name: string) => new Uint8Array(readFileSync(dir + name));
const load = (name: string, opts?: ImportOptions) => importScore(bytes(name), name, opts);
const utf8 = new TextEncoder();
const plain = (name: string) => decodeXml(readMxl(bytes(name), []));

function reading(measures: string[], o: { time?: string; software?: string; tempo?: string } = {}): Uint8Array {
  const attrs = `<attributes><divisions>1</divisions><key><fifths>0</fifths></key>${o.time ?? '<time><beats>4</beats><beat-type>4</beat-type></time>'}<staves>2</staves></attributes>${o.tempo ?? ''}`;
  const head = o.software ? `<identification><encoding><software>${o.software}</software></encoding></identification>` : '';
  const body = measures.map((m, i) => (m.startsWith('<measure') ? m.replace('<attributes/>', attrs) : `<measure number="${i + 1}">${i ? '' : attrs}${m}</measure>`)).join('');
  return utf8.encode(`<?xml version="1.0" encoding="UTF-8"?><score-partwise version="4.0">${head}<part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1">${body}</part></score-partwise>`);
}
const n = (pitch: string, dur: number, extra = '', staff = 1) =>
  `<note><pitch><step>${pitch[0]}</step><octave>${pitch.slice(1)}</octave></pitch><duration>${dur}</duration>${extra}<voice>${staff === 1 ? 1 : 5}</voice><staff>${staff}</staff></note>`;
const rest = (dur: number) => `<note><rest/><duration>${dur}</duration><voice>1</voice><staff>1</staff></note>`;
const scale = (from: number, count: number, dur = 1) => Array.from({ length: count }, (_, k) => n(`${'CDEFGAB'[(from + k) % 7]}${4 + Math.floor((from + k) / 7)}`, dur)).join('');
const omr = (xml: Uint8Array, check?: Uint8Array) => importScore(xml, 'reading.musicxml', { omr: check ? { check } : {} });

type Row = [number, number, number];
const rows = (s: ImportedScore): Row[] => s.source.rhythm!.notes.map((x): Row => [x.pitch, x.start / TPQ, x.end / TPQ]);

function playedF1(rec: ImportedScore, truth: ImportedScore): number {
  const count = new Map<string, number>();
  for (const x of truth.source.rhythm!.notes) count.set(`${x.pitch}@${x.start}`, (count.get(`${x.pitch}@${x.start}`) ?? 0) + 1);
  let hit = 0;
  for (const x of rec.source.rhythm!.notes) {
    const k = `${x.pitch}@${x.start}`;
    if (count.get(k)) {
      hit++;
      count.set(k, count.get(k)! - 1);
    }
  }
  return (2 * hit) / (rec.source.rhythm!.notes.length + truth.source.rhythm!.notes.length);
}

describe('OMR mode: bar lines over durations', () => {
  const overfull = [scale(0, 4), n('C5', 1) + n('D5', 1) + n('E5', 1) + n('F5', 2) + n('G5', 1), n('G4', 4)];

  it('cuts an over-full measure at its bar line: what starts there is dropped, what runs past it ends there', () => {
    const s = omr(reading(overfull));
    expect(rows(s)).toEqual([[60, 0, 1], [62, 1, 2], [64, 2, 3], [65, 3, 4], [72, 4, 5], [74, 5, 6], [76, 6, 7], [77, 7, 8], [67, 8, 12]]);
    expect(s.hints.omr).toEqual({ suspect: [{ measure: '2', page: 1, bars: [1], reasons: ['overfull'] }], cut: 1 });
    expect(s.hints.warnings).toEqual(['1 measures cut to the time signature (OMR): 2', 'no tempo marking: 120 bpm assumed']);
    expectConsistent(s.source.rhythm!);
  });

  it('reads the same file without OMR mode as before: the later bar lines move', () => {
    const s = importScore(reading(overfull), 'score.musicxml');
    expect(s.hints.omr).toBeUndefined();
    expect(rows(s).at(-1)).toEqual([67, 10, 14]);
    expect(s.hints.warnings).toContain('bar lines from measure 3 on follow the time signature, not the file');
  });

  it('switches on by itself when the encoding software names an OMR engine', () => {
    for (const software of ['copisteria', 'Audiveris 5.11.0', 'homr', 'oemer 0.1.8']) {
      expect(importScore(reading(overfull, { software }), 'x.musicxml').hints.omr).toMatchObject({ software, cut: 1 });
    }
    expect(importScore(reading(overfull, { software: 'MuseScore 4.4.2' }), 'x.musicxml').hints.omr).toBeUndefined();
    expect(importScore(reading(overfull, { software: 'MuseScore 4.4.2' }), 'x.musicxml', { omr: {} }).hints.omr).toEqual({
      suspect: [{ measure: '2', page: 1, bars: [1], reasons: ['overfull'] }],
      cut: 1,
    });
  });

  it('keeps the tie of a note cut at the bar line', () => {
    const s = omr(reading([n('C4', 1) + n('D4', 1) + n('E4', 1) + n('F4', 2, '<tie type="start"/>'), n('F4', 1, '<tie type="stop"/>') + n('G4', 1) + n('A4', 2)]));
    expect(rows(s)).toEqual([[60, 0, 1], [62, 1, 2], [64, 2, 3], [65, 3, 5], [67, 5, 6], [69, 6, 8]]);
    expect(s.hints.warnings).not.toContain('1 ties without a matching note ignored');
  });

  it('pads a lone short measure and flags it; keeps a pickup, a bar split in two and a last measure that completes the pickup', () => {
    const m = (num: number, body: string, implicit = false) => `<measure number="${num}"${implicit ? ' implicit="yes"' : ''}>${num === 0 ? '<attributes/>' : ''}${body}</measure>`;
    const s = omr(
      reading([m(0, n('G4', 1), true), m(1, scale(0, 3)), m(2, scale(3, 2)), m(3, scale(5, 3)), m(4, n('C5', 1)), m(5, n('D5', 2)), m(6, scale(1, 3)), m(7, n('E5', 2))], {
        time: '<time><beats>3</beats><beat-type>4</beat-type></time>',
      }),
    );
    expect(s.source.rhythm).toMatchObject({ pickupTicks: TPQ, timeSignature: [3, 4] });
    expect(rows(s).map((r) => r[1])).toEqual([-1, 0, 1, 2, 3, 4, 6, 7, 8, 9, 10, 12, 13, 14, 15]);
    expect(s.hints.omr!.suspect).toEqual([{ measure: '2', page: 1, bars: [2], reasons: ['underfull'] }]);
    expect(s.hints.warnings).toContain('1 measures shorter than their time signature were padded with rests');
  });

  it('makes one bar of two short neighbours only once: a third short measure is padded', () => {
    const s = omr(reading([scale(0, 3), n('C5', 1), n('D5', 2), n('E5', 1), scale(1, 3), scale(2, 3)], { time: '<time><beats>3</beats><beat-type>4</beat-type></time>' }));
    expect(rows(s).map((r) => r[1])).toEqual([0, 1, 2, 3, 4, 6, 9, 10, 11, 12, 13, 14]);
    expect(s.hints.omr!.suspect).toEqual([{ measure: '4', page: 1, bars: [2], reasons: ['underfull'] }]);
    expect(s.hints.warnings.some((w) => w.startsWith('bar lines from measure'))).toBe(false);
  });

  it('flags a short first measure the reading did not mark as a pickup, an empty measure and a short last measure', () => {
    const s = omr(reading([n('C4', 1), scale(0, 4), '', scale(2, 2)]));
    expect(s.source.rhythm!.pickupTicks).toBe(TPQ);
    expect(s.hints.omr!.suspect).toEqual([
      { measure: '1', page: 1, bars: [0], reasons: ['underfull'] },
      { measure: '3', page: 1, bars: [2], reasons: ['underfull'] },
      { measure: '4', page: 1, bars: [3], reasons: ['underfull'] },
    ]);
    expect(rows(s).at(-1)).toEqual([65, 9, 10]);
  });

  it('flags a later time signature that differs and keeps barring by the first', () => {
    const s = omr(reading([scale(0, 3), scale(3, 3), `<attributes><time><beats>3</beats><beat-type>8</beat-type></time></attributes>${scale(6, 3)}`, scale(2, 3)], { time: '<time><beats>3</beats><beat-type>4</beat-type></time>' }));
    expect(s.source.rhythm!.timeSignature).toEqual([3, 4]);
    expect(rows(s).map((r) => r[1])).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(s.hints.omr!.suspect).toEqual([{ measure: '3', page: 1, bars: [2], reasons: ['metre'] }]);
    expect(s.hints.warnings).toContain('time signature changes are not supported: 3/4 is used throughout');
  });

  it('names every played bar of a repeated measure and the page from the new-page prints', () => {
    const s = omr(
      reading([
        `<measure number="1"><print new-page="yes"/><attributes/><barline location="left"><repeat direction="forward"/></barline>${scale(0, 4)}</measure>`,
        `<measure number="2">${scale(1, 5)}<barline location="right"><repeat direction="backward"/></barline></measure>`,
        `<measure number="3"><print new-page="yes"/>${scale(2, 5)}</measure>`,
      ]),
    );
    expect(s.hints.omr!.suspect).toEqual([
      { measure: '2', page: 1, bars: [1, 3], reasons: ['overfull'] },
      { measure: '3', page: 2, bars: [4], reasons: ['overfull'] },
    ]);
    expect(s.hints.omr!.cut).toBe(2);
  });

  it("takes a print's page number when the reading gives one (pages without music left out)", () => {
    const over = scale(0, 5);
    const s = omr(
      reading([
        `<measure number="1"><print new-page="yes" page-number="3"/><attributes/>${over}</measure>`,
        `<measure number="2">${over}</measure>`,
        `<measure number="3"><print new-page="yes" page-number="5"/>${over}</measure>`,
        `<measure number="4"><print new-page="yes"/>${over}</measure>`,
      ]),
    );
    expect(s.hints.omr!.suspect.map((x) => x.page)).toEqual([3, 3, 5, 6]);
  });
});

describe('OMR mode: a check reading of the same pages', () => {
  const main = [scale(0, 4), scale(1, 4), scale(2, 4), scale(3, 4), n('C5', 4)];

  it('flags the measures the two readings read differently: a pitch, a written value', () => {
    const check = [...main];
    check[1] = scale(1, 3) + n('A5', 1);
    check[4] = n('C5', 2) + rest(2);
    const s = omr(reading(main), reading(check));
    expect(s.hints.omr!.suspect.map((x) => [x.measure, x.reasons])).toEqual([
      ['2', ['disagree']],
      ['5', ['disagree']],
    ]);
    expect(s.hints.warnings).toContain('2 measures read differently by the check reading');
    expect(omr(reading(main), reading(main)).hints.omr!.suspect).toEqual([]);
  });

  it('aligns a check reading that missed a bar line or lost a measure', () => {
    const merged = [main[0], main[1] + main[2], main[3], main[4]];
    expect(omr(reading(main), reading(merged)).hints.omr!.suspect.map((x) => x.measure)).toEqual(['2', '3']);
    expect(omr(reading(main), reading(main.slice(0, 4))).hints.omr!.suspect.map((x) => x.measure)).toEqual(['5']);
    expect(omr(reading(main.slice(0, 4)), reading(main)).hints.omr!.suspect.map((x) => x.measure)).toEqual(['4']);
  });

  it('aligns long readings near the diagonal, and does not compare measure counts too far apart', () => {
    const long = Array.from({ length: 3000 }, (_, m) => n(`${'CDEFGAB'[m % 7]}${2 + (Math.floor(m / 7) % 5)}`, 4));
    const lost = omr(reading(long), reading([...long.slice(0, 1500), ...long.slice(1510)]));
    expect(lost.hints.omr!.suspect.map((x) => x.measure)).toEqual(Array.from({ length: 10 }, (_, k) => String(1501 + k)));
    const third = omr(reading(long), reading(long.slice(0, 1000)));
    expect(third.hints.omr!.suspect).toEqual([]);
    expect(third.hints.warnings).toContain("the check reading could not be compared: 1000 measures against the reading's 3000");
  });

  it('reads the main reading as it is when the check cannot be read', () => {
    const s = omr(reading(main), utf8.encode('<score-partwise><part-list/>'));
    expect(s.hints.omr!.suspect).toEqual([]);
    expect(s.hints.warnings[0]).toMatch(/^the check reading could not be read: MusicXML file is not well-formed XML/);
    expect(rows(s)).toEqual(rows(omr(reading(main))));
    expect(omr(reading(main), utf8.encode('<opus/>')).hints.warnings[0]).toBe('the check reading could not be read: MusicXML opus files (collections of scores) are not supported');
  });
});

describe('OMR readings of real pages (spike and survey outputs)', () => {
  it('Audiveris, xK photo: the over-full bar 3 no longer moves the rest of the piece', () => {
    const truth = load('xk.truth.mxl');
    const s = load('xk-photo.audiveris.mxl');
    expect(s.hints.omr).toEqual({ software: 'Audiveris 5.11.0', suspect: [{ measure: '2', page: 1, bars: [2], reasons: ['overfull'] }], cut: 0 });
    expect(s.hints.warnings).toEqual(['1 measures cut to the time signature (OMR): 2', 'no tempo marking: 120 bpm assumed']);
    expect(playedF1(s, truth)).toBeGreaterThanOrEqual(0.97);
    const before = importScore(utf8.encode(plain('xk-photo.audiveris.mxl').replace(/<software>Audiveris[^<]*<\/software>/, '')), 'xk.musicxml');
    expect(before.hints.warnings).toContain('bar lines from measure 3 on follow the time signature, not the file');
    expect(playedF1(before, truth)).toBeLessThan(0.2);
  });

  it('Audiveris, Burgmüller Op. 100 No. 2 (raster, photo, Peters scan): every bar that does not add up is flagged, on every pass of a repeat', () => {
    const truth = load('burg.truth.mxl');
    const flags = (name: string) => load(name).hints.omr!.suspect.map((x) => `${x.measure}:${x.reasons.join('+')}:${x.bars.join('/')}`);
    expect(flags('burg-raster300.audiveris.mxl')).toEqual(['10:underfull:9', '16:overfull:22/38', '24:overfull:30/46', '32:underfull:53']);
    expect(flags('burg-photo.audiveris.mxl')).toEqual([
      '7:overfull:6/14',
      '8:underfull:7/15',
      '10:underfull:9',
      '11:underfull:17',
      '14:overfull:20/36',
      '16:overfull:22/38',
      '24:overfull:30/46',
      '32:underfull:53',
    ]);
    expect(flags('burg-peters.audiveris.mxl')).toEqual(['11:underfull:17', '13:overfull:19/35']);
    expect(playedF1(load('burg-raster300.audiveris.mxl'), truth)).toBeGreaterThan(0.9);
    expect(playedF1(load('burg-photo.audiveris.mxl'), truth)).toBeGreaterThan(0.85);
    for (const name of ['burg-raster300.audiveris.mxl', 'burg-photo.audiveris.mxl', 'burg-peters.audiveris.mxl']) expectConsistent(load(name).source.rhythm!);
  });

  it('copisteria, Peters page: the 2m check reading flags exactly bars 18, 20, 28 and 33', () => {
    const s = load('peters-p5.copisteria-28m.mxl', { omr: { check: utf8.encode(plain('peters-p5.copisteria-2m.mxl')) } });
    expect(s.hints.omr).toEqual({
      software: 'copisteria',
      suspect: [
        { measure: '18', page: 1, bars: [24, 40], reasons: ['disagree'] },
        { measure: '20', page: 1, bars: [26, 42], reasons: ['disagree'] },
        { measure: '28', page: 1, bars: [49], reasons: ['disagree'] },
        { measure: '33', page: 1, bars: [54], reasons: ['disagree'] },
      ],
      cut: 0,
    });
    expect(s.hints.warnings).toEqual(['repeats expanded: 2', '4 measures read differently by the check reading', 'no tempo marking: 120 bpm assumed']);
    expect(load('peters-p5.copisteria-28m.mxl', { omr: { check: bytes('peters-p5.copisteria-2m.mxl') } }).hints).toEqual(s.hints);
    expect(load('peters-p5.copisteria-28m.mxl').hints.omr).toEqual({ software: 'copisteria', suspect: [], cut: 0 });
  });

  it('copisteria, two pages joined: flags with their page', () => {
    const s = load('demo.copisteria-28m.mxl', { omr: { check: bytes('demo.copisteria-2m.mxl') } });
    expect(s.hints.omr!.suspect.map((x) => [x.measure, x.page, x.bars[0]])).toEqual([
      ['5', 1, 4],
      ['19', 1, 18],
      ['21', 1, 20],
      ['22', 1, 21],
      ['25', 2, 24],
      ['32', 2, 31],
    ]);
  });
});

describe('tempoAssumed', () => {
  const bar = [scale(0, 4)];

  it('is set when a MusicXML file writes no tempo', () => {
    expect(importScore(reading(bar), 'x.musicxml').hints.tempoAssumed).toBe(true);
    expect(importScore(reading(bar, { tempo: '<sound tempo="90"/>' }), 'x.musicxml').hints.tempoAssumed).toBeUndefined();
    const metronome = '<direction><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>72</per-minute></metronome></direction-type></direction>';
    const s = importScore(reading(bar, { tempo: metronome }), 'x.musicxml');
    expect(s.hints.tempoAssumed).toBeUndefined();
    expect(s.hints.tempoBpm).toBe(72);
  });

  it('is set when a MIDI file on its grid has no tempo event, and left out on the engine path', () => {
    const notes = [0, 480, 960, 1440].flatMap((t, k) => [noteOn(t, 0, 60 + k, 80), noteOff(t + 480, 0, 60 + k)]);
    expect(importScore(writeSmf(480, [[timeSignature(0, 4, 4), ...notes]]), 'x.mid').hints.tempoAssumed).toBe(true);
    expect(importScore(writeSmf(480, [[timeSignature(0, 4, 4), tempo(0, 100), ...notes]]), 'x.mid').hints.tempoAssumed).toBeUndefined();
    const engine = importScore(writeSmf(480, [notes]), 'x.mid');
    expect(engine.source.rhythm).toBeUndefined();
    expect(engine.hints.tempoAssumed).toBeUndefined();
  });
});
