import { parseXml } from '@rgrove/parse-xml';
import { strToU8, zipSync } from 'fflate';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { TPQ } from '../../../src/core/contracts.ts';
import { gridSource } from '../../../src/core/import/grid.ts';
import { handFromName, namedHands, pitchHands } from '../../../src/core/import/hands.ts';
import { detectFormat, importScore } from '../../../src/core/import/index.ts';
import { readMxl } from '../../../src/core/import/mxl.ts';
import { child, childrenNamed, decodeXml, elements, numberAttr, numberOf, parseRoot, textOf } from '../../../src/core/import/xml.ts';
import { corpusPieces, frac, loadPiece, pieceModel } from '../notation/engrave/models.ts';

const utf8 = new TextEncoder();
const fixtures = fileURLToPath(new URL('../../fixtures/import/', import.meta.url));
const score = readFileSync(fixtures + 'voices-chords.musicxml');

describe('format detection', () => {
  it('goes by content first, the file name only when the content says nothing', () => {
    expect(detectFormat(utf8.encode('MThd....'), 'a.xml')).toBe('midi');
    expect(detectFormat(utf8.encode('RIFF....RMID'), 'a.txt')).toBe('midi');
    expect(detectFormat(Uint8Array.from([0x50, 0x4b, 3, 4]), 'a.mid')).toBe('mxl');
    expect(detectFormat(utf8.encode(`<?xml version="1.0"?><!-- ${'x'.repeat(3000)} --><score-timewise>`), 'a.bin')).toBe('xml');
    expect(detectFormat(utf8.encode('<opus/>'), 'a')).toBe('xml');
    expect(detectFormat(utf8.encode('???'), 'SONG.MIDI')).toBe('midi');
    expect(detectFormat(utf8.encode('???'), 'a.mxl')).toBe('mxl');
    expect(detectFormat(utf8.encode('???'), 'a.musicxml')).toBe('xml');
    expect(detectFormat(utf8.encode('???'), 'a.pdf')).toBeNull();
  });

  it('refuses empty and unknown files', () => {
    expect(() => importScore(new Uint8Array(0), 'a.mid')).toThrow('the file is empty');
    expect(() => importScore(utf8.encode('%PDF-1.7'), 'score.pdf')).toThrow('score.pdf is not a MIDI or MusicXML file (.mid, .musicxml, .xml, .mxl)');
  });
});

describe('.mxl container', () => {
  const container = (path: string) => `<container><rootfiles><rootfile full-path="${path}"/></rootfiles></container>`;

  it('reads the first rootfile the container names', () => {
    const zip = zipSync({ 'META-INF/container.xml': strToU8(container('b.xml')), 'a.xml': strToU8('<x/>'), 'b.xml': score });
    const warnings: string[] = [];
    expect(readMxl(zip, warnings)).toEqual(new Uint8Array(score));
    expect(warnings).toEqual([]);
  });

  it('falls back to the first score file outside META-INF and says so', () => {
    const s = importScore(zipSync({ 'META-INF/other.xml': strToU8('<x/>'), 'scores/piece.musicxml': score }), 'p.mxl');
    expect(s.hints.warnings[0]).toBe('the .mxl archive names no score: read scores/piece.musicxml');
    expect(s.source.notes.length).toBe(13);
  });

  it('throws for damaged archives, missing scores and broken containers', () => {
    const good = zipSync({ 'META-INF/container.xml': strToU8(container('s.xml')), 's.xml': score });
    expect(() => readMxl(good.subarray(0, good.length - 30), [])).toThrow(/^damaged \.mxl archive/);
    expect(() => readMxl(zipSync({ 'readme.txt': strToU8('hi') }), [])).toThrow('the .mxl archive holds no MusicXML score');
    expect(() => readMxl(zipSync({ 'META-INF/container.xml': strToU8(container('gone.xml')) }), [])).toThrow('the .mxl archive names gone.xml, which it does not contain');
    expect(() => readMxl(zipSync({ 'META-INF/container.xml': strToU8('<container><rootfiles>') }), [])).toThrow(/META-INF\/container\.xml is not well-formed XML/);
  });
});

describe('grid builder', () => {
  const base = { timeSignature: [4, 4] as [number, number], pickupTicks: 0, tempos: [{ tick: 0, bpm: 60 }] };

  it('orders notes by start, pitch and hand, and numbers them as indexes into source.notes', () => {
    const s = gridSource({
      ...base,
      notes: [
        { pitch: 60, start: 960, end: 1920, hand: 'L', velocity: 50 },
        { pitch: 60, start: 960, end: 1920, hand: 'R', velocity: 60 },
        { pitch: 72, start: 0, end: 960, hand: null, velocity: 70 },
        { pitch: 55, start: 960, end: 1440, hand: 'L', velocity: 80, onset: 1.004, offset: 1.4 },
      ],
    });
    const r = s.rhythm!;
    expect(r.notes.map((n) => [n.id, n.pitch, n.hand, n.velocity])).toEqual([
      [0, 72, null, 70],
      [1, 55, 'L', 80],
      [2, 60, 'R', 60],
      [3, 60, 'L', 50],
    ]);
    expect(r.notes.map((n) => [n.srcOnset, n.srcOffset])).toEqual([
      [0, 1],
      [1.004, 1.4],
      [1, 2],
      [1, 2],
    ]);
    expect(s.notes).toEqual(r.notes.map((n) => ({ pitch: n.pitch, onset: n.srcOnset, offset: n.srcOffset, velocity: n.velocity, hand: n.hand })));
  });

  it('puts the time origin at the pickup bar, beats from the beat holding it, bars to the score end', () => {
    const r = gridSource({ ...base, pickupTicks: 480, endTick: 480 + 3 * 3840, notes: [{ pitch: 67, start: 0, end: 480, hand: 'R', velocity: 80 }, { pitch: 72, start: 480, end: 1440, hand: 'R', velocity: 80 }] }).rhythm!;
    expect(r.notes.map((n) => [n.start, n.end, n.srcOnset])).toEqual([
      [-480, 0, 0],
      [0, 960, 0.5],
    ]);
    expect(r.beats).toEqual([-0.5, 0.5, 1.5]);
    expect(r).toMatchObject({ pickupTicks: 480, measures: 4, beatTicks: TPQ, tempos: [{ tick: -480, bpm: 60 }] });
  });

  it('sorts tempo changes, keeps the last on a tick, merges repeats, moves early ones to the start', () => {
    const r = gridSource({
      ...base,
      tempos: [
        { tick: 1920, bpm: 90 },
        { tick: -5, bpm: 100 },
        { tick: 960, bpm: 80 },
        { tick: 960, bpm: 70 },
        { tick: 1920, bpm: 70 },
        { tick: 2880, bpm: NaN },
        { tick: 0, bpm: 100.00049 },
      ],
      notes: [{ pitch: 60, start: 0, end: 3840, hand: null, velocity: 80 }],
    }).rhythm!;
    expect(r.tempos).toEqual([
      { tick: 0, bpm: 100 },
      { tick: 960, bpm: 70 },
    ]);
    expect(r.notes[0].srcOffset).toBeCloseTo(0.6 + (3 * 60) / 70, 9);
    expect(gridSource({ ...base, tempos: [], notes: [] }).rhythm!.tempos).toEqual([{ tick: 0, bpm: 120 }]);
  });

  it('beats at the dotted quarter in compound metres, at the eighth in 3/8', () => {
    const at = (ts: [number, number]) => gridSource({ ...base, timeSignature: ts, notes: [{ pitch: 60, start: 0, end: 2880, hand: null, velocity: 80 }] }).rhythm!;
    expect(at([6, 8])).toMatchObject({ beatTicks: 1440, measures: 1, beats: [0, 1.5, 3] });
    expect(at([3, 8])).toMatchObject({ beatTicks: 480, measures: 2 });
    expect(at([2, 2]).beatTicks).toBe(1920);
  });
});

describe('hand names', () => {
  it('reads common names in several languages and nothing from other names', () => {
    const right = ['Piano RH', 'Right', 'right hand', 'R.H.', 'r.h', 'Treble', 'Upper', 'main droite', 'rechte Hand', 'mano destra', 'derecha', '右手', '高音谱表'];
    const left = ['Piano LH', 'Left', 'LEFT HAND', 'L.H.', 'Bass', 'lower', 'main gauche', 'linke Hand', 'links', 'mano sinistra', 'izquierda', '左手', '低音'];
    const none = ['Piano', 'Rhodes', 'Bassoon', 'Contrabass', 'Melody', 'Strings', '', 'RH/LH', 'Treble and Bass'];
    expect(right.map(handFromName)).toEqual(right.map(() => 'R'));
    expect(left.map(handFromName)).toEqual(left.map(() => 'L'));
    expect(none.map(handFromName)).toEqual(none.map(() => null));
  });

  it('needs both hands named, warns when the names look swapped, and splits two groups by height', () => {
    const w: string[] = [];
    expect(namedHands([{ name: 'RH', pitches: [70] }, { name: 'Melody', pitches: [50] }], w)).toBeNull();
    expect(namedHands([{ name: 'RH', pitches: [70] }, { name: 'Pedal', pitches: [] }, { name: 'LH', pitches: [50] }], w)).toEqual(['R', null, 'L']);
    expect(w).toEqual([]);
    namedHands([{ name: 'RH', pitches: [40] }, { name: 'LH', pitches: [60] }], w);
    expect(w).toHaveLength(1);
    expect(pitchHands({ name: '', pitches: [40, 44] }, { name: '', pitches: [70] })).toEqual(['L', 'R']);
    expect(pitchHands({ name: '', pitches: [60] }, { name: '', pitches: [58, 62] })).toBeNull();
  });
});

describe('XML helpers', () => {
  it('decodes byte-order marks, UTF-16 without one, declared 8-bit encodings, and UTF-8 otherwise', () => {
    const text = '<?xml version="1.0"?><a>é€</a>';
    const u16 = (s: string, le: boolean) => {
      const out = new Uint8Array(2 * s.length);
      for (let i = 0; i < s.length; i++) out.set(le ? [s.charCodeAt(i) & 255, s.charCodeAt(i) >> 8] : [s.charCodeAt(i) >> 8, s.charCodeAt(i) & 255], 2 * i);
      return out;
    };
    expect(decodeXml(Uint8Array.from([0xef, 0xbb, 0xbf, ...utf8.encode(text)]))).toBe(text);
    expect(decodeXml(Uint8Array.from([0xff, 0xfe, ...u16(text, true)]))).toBe(text);
    expect(decodeXml(Uint8Array.from([0xfe, 0xff, ...u16(text, false)]))).toBe(text);
    expect(decodeXml(u16(text, true))).toBe(text);
    expect(decodeXml(u16(text, false))).toBe(text);
    expect(decodeXml(Uint8Array.from([...utf8.encode('<?xml version="1.0" encoding="windows-1252"?><a>'), 0xe9, 0x80, ...utf8.encode('</a>')]))).toBe('<?xml version="1.0" encoding="windows-1252"?><a>é€</a>');
    const wrong = '<?xml version="1.0" encoding="UTF-16"?><a>é</a>';
    expect(decodeXml(utf8.encode(wrong))).toBe(wrong);
    const unknown = '<?xml version="1.0" encoding="x-nothing"?><a>é</a>';
    expect(decodeXml(utf8.encode(unknown))).toBe(unknown);
  });

  it('parses with HTML entity names, leaves unknown ones, reports broken XML with its position', () => {
    const root = parseRoot('<a t="1"><b>Pi&egrave;ce&nbsp;&hellip;</b><c> &bogus; </c><b>2</b></a>', 'x');
    expect(textOf(root, 'b')).toBe('Pièce …');
    expect(textOf(root, 'c')).toBe('&bogus;');
    expect(() => parseRoot('<a><b></a>', 'score.xml')).toThrow(/^score\.xml is not well-formed XML \(truncated or damaged\): .*line 1/);
  });

  it('finds children and reads text and numbers', () => {
    const root = parseXml('<m n="7" bad="x" blank=" "><p>  c. 120 bpm </p><q>-1.5e2</q><r> </r><p>2</p>text</m>').root!;
    expect(elements(root).map((e) => e.name)).toEqual(['p', 'q', 'r', 'p']);
    expect(childrenNamed(root, 'p').map((e) => e.text)).toEqual(['  c. 120 bpm ', '2']);
    expect(child(root, 'q')?.text).toBe('-1.5e2');
    expect(child(undefined, 'q')).toBeUndefined();
    expect([textOf(root, 'p'), textOf(root, 'r'), textOf(root, 'zz'), textOf(child(root, 'q'))]).toEqual(['c. 120 bpm', undefined, undefined, '-1.5e2']);
    expect([numberOf(root, 'p'), numberOf(root, 'q'), numberOf(root, 'r')]).toEqual([120, -150, undefined]);
    expect([numberAttr(root, 'n'), numberAttr(root, 'bad'), numberAttr(root, 'blank'), numberAttr(root, 'none'), numberAttr(undefined, 'n')]).toEqual([7, undefined, undefined, undefined, undefined]);
  });
});

const corpus = corpusPieces();
const corpusDir = fileURLToPath(new URL('../../media/corpus/', import.meta.url));
describe.skipIf(!corpus.length || !existsSync(corpusDir))('compose.py corpus', () => {
  for (const name of corpus) {
    it(`piece ${name}`, () => {
      const truth = loadPiece(name);
      const m = pieceModel(name);
      const xml = importScore(new Uint8Array(readFileSync(`${corpusDir}piece-${name}.musicxml`)), 'p.musicxml');
      // music21 writes a pickup as a full first bar
      const relative = (notes: { pitch: number; start: number; end: number; hand: string }[]) => {
        const first = Math.min(...notes.map((n) => n.start));
        return notes.map((n) => `${n.pitch} ${n.start - first} ${n.end - first} ${n.hand}`).sort();
      };
      expect(relative(xml.source.rhythm!.notes.map((n) => ({ ...n, hand: n.hand ?? '-' })))).toEqual(relative(m.notes.map((n) => ({ ...n, hand: n.staff === 1 ? 'R' : 'L' }))));
      expect(xml.hints).toMatchObject({ timeSignature: m.timeSignature, keyFifths: truth.score.fifths, tempoBpm: truth.score.tempo });

      const mid = importScore(new Uint8Array(readFileSync(`${corpusDir}piece-${name}.mid`)), 'p.mid');
      expect(mid.source.rhythm).toBeUndefined();
      expect(mid.hints.hands).toBe('tracks');
      if (truth.score.humanize_ms || (truth.score as { tempo_drift?: number }).tempo_drift) return;
      const want = truth.notes.map((n) => ((frac(n.beat) + frac(truth.score.pickup_quarters)) * 60) / truth.score.tempo).sort((a, b) => a - b);
      const got = mid.source.notes.map((n) => n.onset).sort((a, b) => a - b);
      expect(got.length).toBe(want.length);
      for (let i = 0; i < want.length; i++) expect(Math.abs(got[i] - want[i])).toBeLessThan(0.001);
    });
  }
});
