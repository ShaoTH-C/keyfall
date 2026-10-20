import { describe, expect, it } from 'vitest';
import { TPQ } from '../../../../src/core/contracts.ts';
import { engrave, toMusicXml } from '../../../../src/core/notation/engrave/index.ts';
import type { EngravedEvent, EngravedScore } from '../../../../src/core/notation/engrave/types.ts';
import { loadXml, onsets, validateMusicXml } from './harness.ts';
import { lintMusicXml } from './lint.ts';
import { ch, model, n } from './models.ts';

const VAL: Record<string, string> = { whole: 'w', half: 'h', quarter: 'q', eighth: 'e', '16th': 's', '32nd': 't' };

const written = (events: EngravedEvent[]) =>
  events
    .map((e) => {
      if (e.kind === 'mrest') return 'R';
      if (e.kind === 'skip') return '_';
      const v = (e.kind === 'rest' ? 'r' : '') + VAL[e.type!] + (e.dots ? '.' : '');
      return (e.tuplet?.first ? '3[' : '') + (e.beams[0] === 'begin' ? '(' : '') + v + (e.beams[0] === 'end' ? ')' : '') + (e.tuplet?.last ? ']' : '');
    })
    .join(' ');
const bar = (s: EngravedScore, i = 0, staff: 1 | 2 = 1, voice = 0) => written(s.measures[i].staves[staff - 1].voices[voice].events);
const melody = (notes: [number, number][], ts: [number, number] = [4, 4], pickupTicks = 0) =>
  engrave(model({ timeSignature: ts, pickupTicks, notes: notes.map(([start, dur], i) => n(['C5', 'D5', 'E5', 'F5', 'G5', 'A5'][i % 6], start, dur)) }));

describe('eighths inside a 4/4 half bar (the Liraku edition: four eighths per half bar, 16ths by the beat)', () => {
  it('beams r8 e e e and r8 e e r8 across the beat', () => {
    const s = melody([[0.5, 0.5], [1, 0.5], [1.5, 0.5], [2.5, 0.5], [3, 0.5]]);
    expect(bar(s)).toBe('re (e e e) re (e e) re');
    expect(bar(melody([[0, 0.5], [0.5, 0.5], [1, 0.5], [2, 2]]))).toBe('(e e e) re h');
  });

  it('keeps the beats apart when either run holds a 16th, a dotted eighth or a triplet', () => {
    expect(bar(melody([[0, 0.75], [0.75, 0.25], [1, 0.5], [1.5, 0.5], [2, 2]]))).toBe('(e. s) (e e) h');
    expect(bar(melody([[0, 0.5], [0.5, 0.25], [0.75, 0.25], [1, 0.5], [1.5, 0.5], [2, 2]]))).toBe('(e s s) (e e) h');
    const t = 1 / 3;
    expect(bar(melody([[0, t], [t, t], [2 * t, t], [1, 0.5], [1.5, 0.5], [2, 2]]))).toBe('3[(e e e)] (e e) h');
  });

  it('joins two plain-eighth runs across the beat even when a 16th stands past a rest', () => {
    expect(bar(melody([[0, 0.5], [0.5, 0.5], [1, 0.5], [1.75, 0.25], [2, 2]]))).toBe('(e e e) rs s h');
    expect(bar(melody([[0, 0.25], [0.5, 0.5], [1, 0.5], [1.5, 0.5], [2, 2]]))).toBe('s rs (e e e) h');
  });

  it('never beams across the half bar or over a rest on the beat', () => {
    expect(bar(melody([[0, 1.5], [1.5, 0.5], [2, 0.5], [2.5, 1.5]]))).toBe('q. e e q.');
    expect(bar(melody([[0, 0.5], [0.5, 0.5], [1.5, 0.5], [2, 2]]))).toBe('(e e) re e h');
  });

  it('applies to a 4/4 pickup, measured from the bar line before it, and to the half-note beat of 2/2', () => {
    expect(bar(melody([[-1.5, 0.5], [-1, 0.5], [-0.5, 0.5]], [4, 4], 2 * TPQ))).toBe('re (e e e)');
    expect(bar(melody([[-3, 0.5], [-2.5, 0.5], [-2, 0.5], [-1.5, 0.5], [-1, 1]], [4, 4], 3 * TPQ))).toBe('(e e) (e e) q');
    expect(bar(melody([[-3, 1], [-1.5, 0.5], [-1, 0.5], [-0.5, 0.5]], [4, 4], 3 * TPQ))).toBe('q re (e e e)');
    expect(bar(melody([[0.5, 0.5], [1, 0.5], [1.5, 0.5], [2, 2]], [2, 2]))).toBe('re (e e e) h');
  });

  it('beams a second voice after a hidden gap as after a rest', () => {
    const v2 = { staff: 1 as const, voice: 2 as const };
    const s = engrave(model({ notes: [n('G5', 0, 2), n('G5', 2, 2), n('C5', 0.5, 0.5, v2), n('D5', 1, 0.5, v2), n('E5', 1.5, 0.5, v2)] }));
    expect(bar(s, 0, 1, 1)).toBe('_ (e e e) _');
  });

  it('leaves 3/4, 2/4 and 6/8 by the beat', () => {
    expect(bar(melody([[0.5, 0.5], [1, 0.5], [1.5, 0.5], [2, 0.5], [2.5, 0.5]], [3, 4]))).toBe('re e (e e) (e e)');
    expect(bar(melody([[0.5, 0.5], [1, 0.5]], [2, 4]))).toBe('re e e re');
    expect(bar(melody([[0.5, 0.5], [1, 0.5], [1.5, 0.5], [2, 0.5], [2.5, 0.5]], [6, 8]))).toBe('re (e e) (e e e)');
  });
});

describe('leaps inside a beam', () => {
  const lh = { staff: 2 as const };

  it('breaks the beam between two hand-sized chords more than two octaves apart (real target bar 59)', () => {
    const s = engrave(model({ notes: [n('C5', 0, 4), ...ch('F#1 F#2', 0, 3, lh), ...ch('G#3 C#4 F#4', 3, 0.25, lh), ...ch('F#1 F#2', 3.25, 0.75, lh)] }));
    expect(bar(s, 0, 2)).toBe('h. s e.');
  });

  it('cuts only at the leap and keeps sweeps and two-octave pairs beamed', () => {
    const sweep = ['F#1', 'C#2', 'F#2', 'A#2', 'C#3', 'F#3', 'A#3', 'C#4'].map((x, i) => n(x, i / 4, 0.25, lh));
    const leap = ['F#1', 'C#2', 'F#4', 'C#4'].map((x, i) => n(x, 2 + i / 2, 0.5, lh));
    const s = engrave(model({ notes: [n('C5', 0, 4), ...sweep, ...leap, ...ch('F#1 F#2', 4, 0.5, lh), ...ch('F#2 A#2 C#3 F#3', 4.5, 0.5, lh)] }));
    expect(bar(s, 0, 2)).toBe('(s s s s) (s s s s) (e e) (e e)');
    expect(bar(s, 1, 2)).toBe('(e e) rq rh');
  });

  it('keeps two octaves beamed as the Liraku edition does in bar 35, and cuts the 26 semitones its bar 33 beams', () => {
    const fig = (low: string) => [n('C5', 0, 4), ...ch('D2 D3', 0, 0.5, lh), n('D3', 0.5, 0.25, lh), n('F3', 0.75, 0.25, lh), ...ch('F3 A3 C4', 1, 0.5, lh), ...ch(low, 1.5, 0.5, lh), ...ch(low, 2, 2, lh)];
    expect(bar(engrave(model({ notes: fig('C2 C3') })), 0, 2)).toBe('(e s s) (e e) h');
    expect(bar(engrave(model({ notes: fig('Bb1 Bb2') })), 0, 2)).toBe('(e s s) e e h');
  });

  it('keeps a chord wider than an octave beamed: two voices merged, as in Beethoven op. 13 i bar 168', () => {
    const lhs = ['G1 D3', 'G2 Ab3', 'G1 F3', 'G2 D3', 'G1 C3', 'G2 Ab3', 'G1 Eb3', 'G2 C3'].flatMap((c, i) => ch(c, i / 2, 0.5, lh));
    expect(bar(engrave(model({ notes: [n('C5', 0, 4), ...lhs] })), 0, 2)).toBe('(e e e e) (e e e e)');
  });

  it('brackets a triplet whose beam the leap cuts, and Verovio times every note', async () => {
    const t = 1 / 3;
    const m = model({ notes: [n('E4', 0, t), n('E7', t, t), n('D7', 2 * t, t), n('C5', 1, 3), n('C3', 0, 4)] });
    const s = engrave(m);
    expect(bar(s)).toBe('3[e (e e)] h.');
    expect(s.measures[0].staves[0].voices[0].events[0].tuplet?.bracket).toBe(true);
    const xml = toMusicXml(m);
    expect((await validateMusicXml([{ name: 'leap.musicxml', xml }])).get('leap.musicxml')).toEqual([]);
    expect(lintMusicXml(xml).problems).toEqual([]);
    const r = await loadXml(xml);
    expect(r.log).toBe('');
    const at = await onsets();
    const heads = s.measures[0].staves[0].voices[0].events.flatMap((e) => e.heads.map((h) => [h.id, e.start / TPQ] as const));
    expect(heads.filter(([id, q]) => Math.abs((at.get(id) ?? NaN) - q) > 1e-6)).toEqual([]);
  });
});
