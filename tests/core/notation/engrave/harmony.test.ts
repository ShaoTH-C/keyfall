import { beforeAll, describe, expect, it } from 'vitest';
import { TPQ } from '../../../../src/core/contracts.ts';
import type { ChordKind, ChordSymbol, QNote, ScoreModel, Spelling } from '../../../../src/core/contracts.ts';
import { toMusicXml } from '../../../../src/core/notation/engrave/index.ts';
import { CHORD_KINDS, KIND_TEXT, detectChords } from '../../../../src/core/notation/harmony/index.ts';
import { battery } from '../harmony/battery.ts';
import { count, loadXml, onsets, tags, validateMusicXml } from './harness.ts';
import { lintMusicXml } from './lint.ts';
import { ch, model, n } from './models.ts';

type Name = ChordSymbol['root'];
const nm = (s: string): Name => ({ step: s[0] as Name['step'], alter: s[1] === '#' ? 1 : s[1] === 'b' ? -1 : 0 });
const sym = (tick: number, root: string, kind: ChordKind, bass?: string): ChordSymbol => ({ tick, root: nm(root), kind, ...(bass ? { bass: nm(bass) } : {}), confidence: 0.9 });
const q = (x: number) => x * TPQ;
const glyph = (p: Name) => p.step + (p.alter > 0 ? '♯' : p.alter < 0 ? '♭' : '');
const printed = (s: ChordSymbol) => glyph(s.root) + KIND_TEXT[s.kind] + (s.bass ? `/${glyph(s.bass)}` : '');

const ROOTS = ['C', 'F#', 'Bb', 'E', 'Ab', 'D', 'G', 'C#', 'Eb', 'B', 'F', 'A', 'Db', 'G#', 'D#', 'Gb', 'A#'];
const SLASH: Record<number, string> = { 2: 'B', 5: 'F#', 9: 'Bb', 14: 'Db' };

const cases: Record<string, () => { m: ScoreModel; written: ChordSymbol[] }> = {
  'all-kinds': () => {
    const harmony = CHORD_KINDS.map((k, i) => sym(q(i), ROOTS[i], k, SLASH[i]));
    const bars = Math.ceil(CHORD_KINDS.length / 4);
    const notes: QNote[] = [];
    for (let b = 0; b < bars; b++) {
      ['C5', 'D5', 'E5', 'F5'].forEach((x, i) => notes.push(n(x, 4 * b + i, 1)));
      notes.push(...ch('C3 G3', 4 * b, 4));
    }
    return { m: { ...model({ notes }), harmony }, written: harmony };
  },
  offsets: () => {
    const notes = [n('E5', 0, 4), n('G5', 4, 4), n('C5', 8, 4), ...ch('C3 G3', 0, 12)];
    const harmony = [sym(-q(3), 'C', 'major'), sym(q(1.5), 'A', 'minor-seventh'), sym(q(3), 'F', 'major-seventh', 'A'), sym(q(3), 'G', 'dominant'), sym(q(4), 'G', 'suspended-fourth'), sym(q(6.5), 'G', 'dominant'), sym(q(8), 'C', 'major'), sym(q(40), 'D', 'minor')];
    const written = [sym(0, 'C', 'major'), harmony[1], harmony[2], harmony[4], harmony[5], harmony[6]];
    return { m: { ...model({ notes }), harmony }, written };
  },
  pickup: () => {
    const notes = [n('G4', -1, 0.5), n('B4', -0.5, 0.5), n('C5', 0, 2), n('E5', 2, 2), n('D5', 4, 4), n('G3', -1, 1), ...ch('C3 G3', 0, 4), ...ch('G2 D3', 4, 4)];
    const harmony = [sym(-q(1), 'G', 'dominant'), sym(0, 'C', 'major'), sym(q(2), 'C', 'major', 'E'), sym(q(4), 'G', 'major')];
    return { m: { ...model({ notes, pickupTicks: q(1) }), harmony }, written: harmony };
  },
  'compound-6-8': () => {
    const notes = [n('A4', 0, 1.5), n('C#5', 1.5, 1.5), n('D5', 3, 3), ...ch('D3 A3', 0, 3), ...ch('G2 D3', 3, 3)];
    const harmony = [sym(0, 'D', 'major'), sym(q(1.5), 'F#', 'minor', 'A'), sym(q(3), 'G', 'major'), sym(q(4.5), 'A', 'dominant')];
    return { m: { ...model({ notes, timeSignature: [6, 8], keys: [{ tick: 0, fifths: 2, mode: 'major' }] }), harmony }, written: harmony };
  },
  'waltz-3-4': () => {
    const notes = [n('E5', 0, 3), n('F5', 3, 2), n('D5', 5, 1), ...ch('C3 G3', 0, 3), ...ch('B2 G3', 3, 3)];
    const harmony = [sym(0, 'C', 'major'), sym(q(2), 'C', 'major-sixth'), sym(q(3), 'G', 'dominant', 'B'), sym(q(5), 'B', 'half-diminished')];
    return { m: { ...model({ notes, timeSignature: [3, 4] }), harmony }, written: harmony };
  },
  'inside-tuplet': () => {
    const notes = [n('C5', 0, 1 / 3), n('D5', 1 / 3, 1 / 3), n('E5', 2 / 3, 1 / 3), n('F5', 1, 3), ...ch('C3 G3', 0, 4)];
    const harmony = [sym(0, 'C', 'major'), sym(q(2 / 3), 'D', 'minor'), sym(q(2), 'F', 'major', 'C')];
    return { m: { ...model({ notes }), harmony }, written: harmony };
  },
  'offset-in-tuplet': () => {
    const notes = [n('C5', 0, 1 / 6), n('D5', 1 / 6, 1 / 6), n('E5', 2 / 6, 1 / 6), n('F5', 0.5, 0.5), n('G5', 1, 2 / 3), n('A5', 5 / 3, 2 / 3), n('B5', 7 / 3, 2 / 3), n('C6', 3, 1), ...ch('C3 G3', 0, 4)];
    const harmony = [sym(0, 'C', 'major'), sym(q(0.25), 'D', 'minor'), sym(q(2), 'G', 'dominant'), sym(q(3.5), 'C', 'major', 'G')];
    return { m: { ...model({ notes }), harmony }, written: harmony };
  },
  'last-bar': () => {
    const notes = [n('E5', 0, 4), n('C5', 4, 4), ...ch('C3 G3', 0, 8)];
    const harmony = [sym(0, 'C', 'major'), sym(q(4), 'F', 'major'), sym(q(6), 'G', 'dominant', 'B'), sym(q(7.5), 'C', 'major'), sym(q(8), 'D', 'minor')];
    return { m: { ...model({ notes }), harmony }, written: harmony.slice(0, 4) };
  },
  'pickup-6-8': () => {
    const notes = [n('A4', -1.5, 0.5), n('B4', -1, 0.5), n('C#5', -0.5, 0.5), n('D5', 0, 3), n('E5', 3, 3), ...ch('A2 E3', -1.5, 1.5), ...ch('D3 A3', 0, 6)];
    const harmony = [sym(-q(1.5), 'A', 'dominant'), sym(-q(0.5), 'A', 'dominant', 'C#'), sym(0, 'D', 'major'), sym(q(4.5), 'G', 'major', 'D')];
    return { m: { ...model({ notes, pickupTicks: q(1.5), timeSignature: [6, 8], keys: [{ tick: -q(1.5), fifths: 2, mode: 'major' }] }), harmony }, written: harmony };
  },
  'diff-colours': () => {
    const notes = [n('E5', 0, 1), n('D5', 1, 1), n('C5', 2, 2), ...ch('C3 E3 G3', 0, 4), n('B4', 4, 4), ...ch('G2 D3 F3', 4, 4)];
    notes[1].color = '#9AA0A6';
    notes[4].color = '#9aa0a6';
    notes[7].color = '#2f6fed';
    const harmony = [sym(0, 'C', 'major'), sym(q(4), 'G', 'dominant')];
    return { m: { ...model({ notes }), harmony }, written: harmony };
  },
};

const built = Object.entries(cases).map(([name, make]) => {
  const { m, written } = make();
  return { name, m, written, xml: toMusicXml(m) };
});

function tstamps(c: (typeof built)[number]): number[] {
  const [num, den] = c.m.timeSignature;
  const bar = (num * 4 * TPQ) / den;
  const unit = (4 * TPQ) / den;
  const pickup = c.m.pickupTicks;
  return c.written.map((s) => {
    const start = s.tick < 0 ? -pickup : Math.floor(s.tick / bar) * bar;
    return 1 + (s.tick - start) / unit;
  });
}

describe('chord symbols in MusicXML', () => {
  let errors: Map<string, string[]>;
  beforeAll(async () => {
    errors = await validateMusicXml(built.map((c) => ({ name: `${c.name}.musicxml`, xml: c.xml })));
  });

  it.each(built.map((c) => c.name))('%s is valid against MusicXML 4.0', (name) => {
    expect(errors.get(`${name}.musicxml`)).toEqual([]);
  });

  it.each(built.map((c) => [c.name, c] as const))('%s keeps note timing (lint)', (_, c) => {
    const r = lintMusicXml(c.xml);
    expect(r.problems).toEqual([]);
  });

  it.each(built.map((c) => [c.name, c] as const))('%s loads in Verovio with an empty log, each symbol printed once at its beat', async (_, c) => {
    const r = await loadXml(c.xml);
    expect(r.ok).toBe(true);
    expect(r.log).toBe('');
    const harms = r.mei.match(/<harm\b[^>]*>[^<]*<\/harm>/g) ?? [];
    expect(harms.map((h) => /<harm\b[^>]*>([^<]*)<\/harm>/.exec(h)![1])).toEqual(c.written.map(printed));
    // Verovio writes 4 decimals
    expect(harms.map((h) => Number(/tstamp="([\d.]+)"/.exec(h)![1]))).toEqual(tstamps(c).map((t) => Math.round(t * 1e4) / 1e4));
    expect(harms.every((h) => /staff="1"/.test(h))).toBe(true);
  });

  it('writes nothing extra when there are no symbols', () => {
    const m = cases['all-kinds']().m;
    const plain = toMusicXml({ ...m, harmony: undefined });
    expect(toMusicXml({ ...m, harmony: [] })).toBe(plain);
    expect(plain).not.toContain('<harmony');
  });

  it('refines the divisions for an eighth-note offset under whole notes and keeps every note onset', async () => {
    const c = built.find((x) => x.name === 'offsets')!;
    const plain = toMusicXml({ ...c.m, harmony: [] });
    expect(/<divisions>(\d+)<\/divisions>/.exec(plain)![1]).toBe('1');
    expect(/<divisions>(\d+)<\/divisions>/.exec(c.xml)![1]).toBe('2');
    expect(c.xml).toContain('<offset>3</offset>');
    const a = await loadXml(plain);
    const before = await onsets();
    const b = await loadXml(c.xml);
    const after = await onsets();
    expect(count(b.mei, 'note')).toBe(count(a.mei, 'note'));
    expect([...after.entries()]).toEqual([...before.entries()]);
    expect(tags(b.mei, 'measure').length).toBe(tags(a.mei, 'measure').length);
  });

  it('writes <root-alter>, <bass> and the kind text in schema order', () => {
    const x = toMusicXml({ ...model({ notes: [n('C5', 0, 4)] }), harmony: [sym(0, 'F#', 'minor-seventh', 'C#')] });
    const h = /<harmony>[\s\S]*?<\/harmony>/.exec(x)![0].replace(/>\s+</g, '><');
    expect(h).toBe(
      '<harmony><root><root-step>F</root-step><root-alter>1</root-alter></root><kind text="m7">minor-seventh</kind>' +
        '<bass><bass-step>C</bass-step><bass-alter>1</bass-alter></bass><staff>1</staff></harmony>',
    );
    const major = toMusicXml({ ...model({ notes: [n('C5', 0, 4)] }), harmony: [sym(0, 'Bb', 'major')] });
    expect(major).toContain('<kind text="">major</kind>');
  });

  it('writes detected symbols for a generated piece that XSD and Verovio accept', async () => {
    const piece = battery().find((x) => x.name.startsWith('chromatic +6'))!;
    const symbols = detectChords(piece.notes, piece.ctx, piece.key);
    expect(symbols.length).toBeGreaterThan(5);
    const fifths = piece.key.fifths;
    const sharp: [Spelling['step'], -1 | 0 | 1][] = [['C', 0], ['C', 1], ['D', 0], ['D', 1], ['E', 0], ['F', 0], ['F', 1], ['G', 0], ['G', 1], ['A', 0], ['A', 1], ['B', 0]];
    const notes: QNote[] = piece.notes.map((x) => {
      const [step, alter] = sharp[x.pitch % 12];
      return { id: x.id, pitch: x.pitch, start: x.start, end: x.end, staff: x.staff, voice: 1, velocity: 70, spelling: { step, alter, octave: Math.floor(x.pitch / 12) - 1 } };
    });
    const m: ScoreModel = { ...model({ notes, keys: [{ tick: 0, fifths, mode: piece.key.mode }] }), harmony: symbols };
    const xml = toMusicXml(m);
    const v = await validateMusicXml([{ name: 'detected.musicxml', xml }]);
    expect(v.get('detected.musicxml')).toEqual([]);
    const r = await loadXml(xml);
    expect(r.log).toBe('');
    expect(count(r.mei, 'harm')).toBe(symbols.length);
  });
});
