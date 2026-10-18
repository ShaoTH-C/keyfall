import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { TPQ, type ImportedScore } from '../../../src/core/contracts.ts';
import { importScore } from '../../../src/core/import/index.ts';
import { readMxl } from '../../../src/core/import/mxl.ts';
import { meta, noteOff, noteOn, tempo, timeSignature, trackName, writeSmf, type SmfEvent } from '../../../src/core/midi/smf.ts';
import { toMusicXml } from '../../../src/core/notation/engrave/index.ts';
import { roughModel } from '../notation/engrave/random.ts';
import { expectConsistent } from './consistent.ts';

const utf8 = new TextEncoder();
const TOO_LONG = 'the music is too long (over 40000 quarter notes)';

const note = (tick: number, len: number, pitch: number): SmfEvent[] => [noteOn(tick, 0, pitch, 80), noteOff(tick + len, 0, pitch)];
const conductor = [trackName(0, 'Song'), timeSignature(0, 4, 4), tempo(0, 120)];
const mid = (...tracks: SmfEvent[][]) => importScore(writeSmf(480, tracks), 'test.mid');

describe('damaged MIDI', () => {
  it('skips keys above 127 and clamps velocities above 127', () => {
    const s = mid(conductor, [{ tick: 0, rank: 4, data: [0x90, 200, 100] }, { tick: 480, rank: 1, data: [0x80, 200, 0] }, { tick: 0, rank: 4, data: [0x90, 60, 200] }, noteOff(480, 0, 60)]);
    expect(s.source.rhythm!.notes.map((n) => [n.pitch, n.velocity])).toEqual([[60, 127]]);
    expect(s.hints.warnings).toEqual(['1 notes outside the MIDI range skipped', '1 notes without a hand in the file split at middle C']);
  });

  it('reads a time signature with a beat unit shorter than a 64th as none', () => {
    const s = mid([trackName(0, 'Song'), meta(0, 0x58, [4, 30, 24, 8]), tempo(0, 120)], [...note(0, 480, 72), ...note(480, 480, 74)]);
    expect(s.source.rhythm).toBeUndefined();
    expect(s.hints.warnings).toEqual(['no time signature in the file: tempo and metre will be estimated']);
  });

  it('refuses a note that runs past 40000 quarters, on the trusted grid and on the engine path', () => {
    expect(() => mid(conductor, note(0, 0x0fffffff, 72))).toThrow(TOO_LONG);
    expect(() => mid([tempo(0, 120)], [...note(0, 0x0fffffff, 72), ...note(100, 200, 60)])).toThrow(TOO_LONG);
  });

  it('says no tempo when the only tempo event is unusable', () => {
    const s = mid([trackName(0, 'Song'), timeSignature(0, 4, 4), meta(0, 0x51, [0, 0, 0])], note(0, 480, 72));
    expect(s.hints.warnings).toEqual(['no tempo in the file: 120 bpm assumed', '1 notes without a hand in the file split at middle C']);
    expect(s.source.rhythm!.tempos).toEqual([{ tick: 0, bpm: 120 }]);
  });

  it('gives no title when the track name is not UTF-8', () => {
    const shiftJis = [0x89, 0xcc, 0x82, 0xcc, 0x83, 0x5e, 0x83, 0x43, 0x83, 0x67, 0x83, 0x8b];
    expect(mid([meta(0, 0x03, shiftJis), timeSignature(0, 4, 4)], note(0, 480, 72)).hints.title).toBeUndefined();
  });
});

const n = (step: string, octave: number | string, dur: number | string) => `<note><pitch><step>${step}</step><octave>${octave}</octave></pitch><duration>${dur}</duration><voice>1</voice><staff>1</staff></note>`;
const rest = (dur: number) => `<note><rest/><duration>${dur}</duration><voice>1</voice><staff>1</staff></note>`;
const part = (body: string, attrs = '<divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves>') =>
  `<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1"><measure><attributes>${attrs}</attributes><sound tempo="100"/>${body}</measure></part></score-partwise>`;
const xml = (body: string, attrs?: string) => importScore(utf8.encode(part(body, attrs)), 'test.musicxml');
const rows = (s: ImportedScore) => s.source.rhythm!.notes.map((x) => [x.pitch, x.start / TPQ, x.end / TPQ]);

describe('damaged MusicXML', () => {
  it('reads non-finite durations as missing and never moves the cursor back on negative ones', () => {
    const s = xml(`${rest(-4)}${n('C', 5, 2)}<forward><duration>-8</duration></forward><backup><duration>-1</duration></backup>${n('D', 5, '1e999')}${n('E', 5, 2)}`);
    expect(rows(s)).toEqual([
      [72, 0, 2],
      [76, 2, 4],
    ]);
    expect(s.hints.warnings).toEqual(['1 notes without a duration skipped']);
    expectConsistent(s.source.rhythm!);
  });

  it('skips a pitch whose octave is not a whole number', () => {
    const s = xml(`${n('C', '4.3', 2)}${n('D', 5, 2)}`);
    expect(rows(s)).toEqual([[74, 2, 4]]);
    expect(s.hints.warnings).toEqual(['1 notes without a readable pitch skipped']);
  });

  it('drops a tempo that rounds to 0 bpm', () => {
    const s = xml(`<sound tempo="0.0001"/>${n('C', 5, 4)}`);
    expect(s.source.rhythm!.tempos).toEqual([{ tick: 0, bpm: 100 }]);
    expect(s.source.notes.map((x) => [x.onset, x.offset])).toEqual([[0, 2.4]]);
  });

  it('reads time signatures beyond 128 beats or a 64th beat unit as none', () => {
    for (const time of ['<beats>4</beats><beat-type>1048576</beat-type>', '<beats>100000</beats><beat-type>4</beat-type>']) {
      const s = xml(n('C', 5, 4), `<divisions>1</divisions><time>${time}</time><staves>2</staves>`);
      expect(s.source.rhythm!.timeSignature).toEqual([4, 4]);
      expect(s.hints.warnings).toEqual(['no time signature: 4/4 assumed']);
    }
  });

  it('refuses durations that run past 40000 quarters', () => {
    expect(() => xml(n('C', 5, '1e12'))).toThrow(TOO_LONG);
    expect(() => xml(n('C', 5, 4), '<divisions>1e-300</divisions><staves>2</staves>')).toThrow(TOO_LONG);
  });

  it('reads the engraver output of rough models (off-grid ticks, overlaps, both voices) into a consistent grid', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const written = toMusicXml(roughModel(seed));
      const r = importScore(utf8.encode(written), 'rough.musicxml').source.rhythm!;
      const bar = (r.timeSignature[0] * 4 * TPQ) / r.timeSignature[1];
      expect(r.measures).toBe(written.match(/<measure /g)!.length);
      expectConsistent(r, { endTick: (r.measures - (r.pickupTicks ? 1 : 0)) * bar });
      expect(r.notes.every((x) => x.hand)).toBe(true);
    }
  });
});

describe('odd .mxl archives', () => {
  const score = utf8.encode(part(n('C', 5, 4)));
  const container = (...paths: string[]) => strToU8(`<container><rootfiles>${paths.join('')}</rootfiles></container>`);
  const fork = Uint8Array.from([0, 5, 22, 7, 0, 2, 0, 0]);

  it('finds a score in a folder, past nested containers and macOS resource forks', () => {
    const w: string[] = [];
    const zip = zipSync({ 'piece/META-INF/container.xml': container('<rootfile full-path="score.xml"/>'), '__MACOSX/piece/._score.xml': fork, 'piece/._score.xml': fork, 'piece/score.xml': score });
    expect(readMxl(zip, w)).toEqual(score);
    expect(w).toEqual(['the .mxl archive names no score: read piece/score.xml']);
  });

  it('takes the MusicXML rootfile when another format is listed first, and a path written with ./', () => {
    const w: string[] = [];
    const pdfFirst = container('<rootfile full-path="score.pdf" media-type="application/pdf"/>', '<rootfile full-path="./score.musicxml" media-type="application/vnd.recordare.musicxml+xml"/>');
    expect(readMxl(zipSync({ 'META-INF/container.xml': pdfFirst, 'score.pdf': strToU8('%PDF-1.7'), 'score.musicxml': score }), w)).toEqual(score);
    expect(w).toEqual([]);
  });

  it('reads the score it holds when the rootfile names a missing file', () => {
    const w: string[] = [];
    expect(readMxl(zipSync({ 'META-INF/container.xml': container('<rootfile full-path="old.musicxml"/>'), 'new.musicxml': score }), w)).toEqual(score);
    expect(w).toEqual(['the .mxl archive names old.musicxml, which it does not contain: read new.musicxml']);
  });
});
