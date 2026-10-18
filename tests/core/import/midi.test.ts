import { describe, expect, it } from 'vitest';
import { TPQ, type ImportedScore, type NoteInput } from '../../../src/core/contracts.ts';
import { importScore, onGridShare, TRUST_SHARE } from '../../../src/core/import/index.ts';
import { toRawMidi } from '../../../src/core/midi/index.ts';
import { keySignature, noteOff, noteOn, program, tempo, timeSignature, trackName, writeSmf, type SmfEvent } from '../../../src/core/midi/smf.ts';
import { rng } from '../notation/engrave/random.ts';

const PPQ = 480;
const note = (tick: number, len: number, pitch: number, ch = 0, vel = 80): SmfEvent[] => [noteOn(tick, ch, pitch, vel), noteOff(tick + len, ch, pitch)];
const conductor = (...extra: SmfEvent[]) => [trackName(0, 'Song'), timeSignature(0, 4, 4), tempo(0, 120), ...extra];
const midi = (tracks: SmfEvent[][], ppq = PPQ) => writeSmf(ppq, tracks);
const load = (bytes: Uint8Array) => importScore(bytes, 'test.mid');
const ticks = (s: ImportedScore) => s.source.rhythm!.notes.map((n) => [n.pitch, n.start, n.end, n.hand]);
const hands = (s: ImportedScore) => [...new Set(s.source.notes.map((n) => `${n.pitch}:${n.hand}`))].sort();

describe('trusted MIDI grid', () => {
  it('reads metre, a pickup bar, the tempo map and the key from a quantised file', () => {
    const s = load(
      midi([
        [trackName(0, 'Song'), timeSignature(0, 1, 4), timeSignature(480, 3, 4), tempo(0, 100), tempo(1920, 50), keySignature(0, -2, false)],
        [trackName(0, 'Right'), ...note(0, 480, 72), ...note(480, 1440, 74), ...note(1920, 1440, 76)],
        [trackName(0, 'Left'), ...note(480, 1440, 48), ...note(1920, 1440, 50)],
      ]),
    );
    const r = s.source.rhythm!;
    expect(ticks(s)).toEqual([
      [72, -960, 0, 'R'],
      [48, 0, 2880, 'L'],
      [74, 0, 2880, 'R'],
      [50, 2880, 5760, 'L'],
      [76, 2880, 5760, 'R'],
    ]);
    expect(r).toMatchObject({ regime: 'quantised', timeSignature: [3, 4], beatTicks: TPQ, pickupTicks: TPQ, measures: 3, quantizeErrorMs: 0, alternatives: [], warnings: [] });
    expect(r.tempos).toEqual([
      { tick: -960, bpm: 100 },
      { tick: 2880, bpm: 50 },
    ]);
    expect(r.beats.slice(0, 5).map((b) => Math.round(b * 1000))).toEqual([0, 600, 1200, 1800, 2400]);
    expect(r.beats[r.beats.length - 1]).toBeCloseTo(2.4 + 3 * 1.2, 9);
    expect(r.notes.map((n) => Math.round(n.srcOnset * 1000))).toEqual([0, 600, 600, 2400, 2400]);
    expect(s.source.notes.map((n) => [n.pitch, n.onset, n.offset, n.hand])).toEqual(r.notes.map((n) => [n.pitch, n.srcOnset, n.srcOffset, n.hand]));
    expect(s.hints).toEqual({ hands: 'tracks', warnings: [], title: 'Song', keyFifths: -2, mode: 'major', tempoBpm: 100, timeSignature: [3, 4], pickupQuarters: 1 });
  });

  it('writes shortened gates as their notes and keeps written rests', () => {
    const s = load(
      midi([
        conductor(),
        [
          ...note(0, 432, 72),
          ...note(480, 240, 74), // staccato quarter
          ...note(960, 360, 76),
          ...note(1440, 144, 77), ...note(1600, 144, 79), ...note(1760, 144, 81), // triplet eighths at 90%
          ...note(1920, 768, 83),
          ...note(3840, 456, 84),
        ],
      ]),
    );
    expect(ticks(s).map(([p, a, b]) => [p, a, b])).toEqual([
      [72, 0, 960],
      [74, 960, 1440],
      [76, 1920, 2640],
      [77, 2880, 3200],
      [79, 3200, 3520],
      [81, 3520, 3840],
      [83, 3840, 5760],
      [84, 7680, 8640],
    ]);
  });

  it('snaps onsets a tick off the grid, cuts a note where its key is struck again', () => {
    const s = load(midi([conductor(), [...note(1, 480, 72), noteOn(479, 0, 74, 80), noteOn(720, 0, 74, 80), noteOff(1200, 0, 74), noteOff(1440, 0, 74)]]));
    expect(ticks(s).map(([p, a, b]) => [p, a, b])).toEqual([
      [72, 0, 960],
      [74, 960, 1440],
      [74, 1440, 2880],
    ]);
  });

  it('warns about metre and key changes and about a missing tempo', () => {
    const s = load(midi([[timeSignature(0, 4, 4), timeSignature(1920, 3, 4), keySignature(0, 1, false), keySignature(1920, 3, false)], [...note(0, 1920, 72), ...note(1920, 1440, 74)]]));
    expect(s.source.rhythm!.timeSignature).toEqual([4, 4]);
    expect(s.hints.warnings).toEqual([
      'key changes are not carried over: the first key is used',
      'time signature changes are not supported: 4/4 is used throughout',
      'no tempo in the file: 120 bpm assumed',
      '2 notes without a hand in the file split at middle C',
    ]);
    expect(s.hints).toMatchObject({ keyFifths: 1, tempoBpm: 120 });
  });
});

describe('MIDI the rhythm engine has to read', () => {
  it('passes performed timing on as seconds, with the share on the grid in the warning', () => {
    const r = rng(7);
    const starts = Array.from({ length: 64 }, (_, i) => Math.round(i * 455 + r() * 90));
    const s = load(midi([conductor(), starts.flatMap((t, i) => note(t, 300, 60 + (i % 12)))]));
    expect(s.source.rhythm).toBeUndefined();
    expect(s.hints.warnings).toHaveLength(1);
    expect(s.hints.warnings[0]).toMatch(/^\d+% of onsets lie on the file's beat grid: tempo and metre will be estimated$/);
    expect(s.hints.tempoBpm).toBeUndefined();
    expect(s.hints.timeSignature).toBeUndefined();
    // 480 ppq at 120 bpm
    expect(s.source.notes.map((n) => n.onset)).toEqual(starts.map((t) => t / 960));
  });

  it('round-trips detected notes through raw MIDI to the millisecond, hands from the track names', () => {
    const r = rng(3);
    const notes: NoteInput[] = Array.from({ length: 40 }, (_, i) => {
      const onset = 0.25 + i * 0.137 + r() * 0.01;
      return { pitch: i % 2 ? 50 + (i % 7) : 70 + (i % 9), onset, offset: onset + 0.2 + r() * 0.1, hand: i % 2 ? 'L' : 'R', velocity: 64 };
    });
    const s = load(toRawMidi(notes, 'take 1'));
    expect(s.source.rhythm).toBeUndefined();
    expect(s.hints).toMatchObject({ hands: 'tracks', title: 'take 1', warnings: ['no time signature in the file: tempo and metre will be estimated'] });
    const want = [...notes].sort((a, b) => a.onset - b.onset || a.pitch - b.pitch);
    expect(s.source.notes.map((n) => [n.pitch, n.hand])).toEqual(want.map((n) => [n.pitch, n.hand]));
    for (let i = 0; i < want.length; i++) {
      expect(Math.abs(s.source.notes[i].onset - want[i].onset)).toBeLessThanOrEqual(0.0005);
      expect(Math.abs(s.source.notes[i].offset - want[i].offset)).toBeLessThanOrEqual(0.0005);
    }
  });

  it('uses the tempo map for seconds and keeps only a deliberate key as a hint', () => {
    const s = load(midi([[tempo(0, 60), tempo(960, 120), keySignature(0, 0, false)], [...note(480, 480, 60), ...note(1440, 480, 62)]]));
    expect(s.source.notes.map((n) => [n.onset, n.offset])).toEqual([
      [1, 2],
      [2.5, 3],
    ]);
    expect(s.hints.keyFifths).toBeUndefined();
    const minor = load(midi([[tempo(0, 60), keySignature(0, 0, true)], note(0, 480, 60)]));
    expect(minor.hints).toMatchObject({ keyFifths: 0, mode: 'minor' });
  });
});

describe('grid test', () => {
  it('counts onsets within max(1, ppq/480) ticks of the 64th or 32nd-triplet grid', () => {
    expect(onGridShare([0, 30, 40, 80, 160, 120, 479, 481], 480)).toBe(1);
    expect(onGridShare([15, 35, 50, 0], 480)).toBe(0.25);
    expect(onGridShare([2, 62], 960)).toBe(1);
    expect(onGridShare([3, 63], 960)).toBe(0);
    expect(onGridShare([], 480)).toBe(0);
  });

  it('gives random onsets a share far below the trust threshold', () => {
    const r = rng(11);
    const onsets = Array.from({ length: 2000 }, () => Math.floor(r() * 100000));
    expect(onGridShare(onsets, 480)).toBeLessThan(0.2);
    expect(onGridShare(onsets, 480)).toBeLessThan(TRUST_SHARE);
  });
});

describe('MIDI hands and tracks', () => {
  const pair = (a: string, b: string) =>
    load(midi([conductor(), [trackName(0, a), ...note(0, 480, 72)], [trackName(0, b), ...note(0, 480, 48)]]));

  it('reads hands from track names in several languages', () => {
    for (const [r, l] of [['Piano RH', 'Piano LH'], ['Right Hand', 'Left Hand'], ['右手', '左手'], ['Treble', 'Bass'], ['R.H.', 'L.H.']]) {
      expect(hands(pair(r, l))).toEqual(['48:L', '72:R']);
      expect(hands(pair(l, r))).toEqual(['48:R', '72:L']);
    }
    expect(pair('Left', 'Right').hints.warnings).toEqual(['hand names look swapped: the right-hand part sits more than an octave below the left']);
  });

  it('falls back to channels 0/1 unless the pitches contradict them, then to the higher of two parts', () => {
    const two = (aCh: number, aPitch: number, bCh: number, bPitch: number) =>
      load(midi([conductor(), [trackName(0, 'Piano'), ...note(0, 480, aPitch, aCh)], [trackName(0, 'Piano'), ...note(0, 480, bPitch, bCh)]]));
    expect(hands(two(1, 60, 0, 60))).toEqual(['60:L', '60:R']);
    expect(hands(two(1, 72, 0, 48))).toEqual(['48:L', '72:R']);
    expect(hands(two(3, 50, 4, 70))).toEqual(['50:L', '70:R']);
    expect(two(3, 60, 4, 60).hints.hands).toBe('none');
  });

  it('splits one track by channel; one part or three unnamed parts go by pitch on a trusted grid', () => {
    const format0 = midi([[...conductor(), ...note(0, 480, 76, 0), ...note(0, 480, 45, 1)]]);
    format0[9] = 0;
    expect(hands(load(format0))).toEqual(['45:L', '76:R']);
    const one = load(midi([conductor(), [...note(0, 480, 76), ...note(0, 480, 45)]]));
    expect(hands(one)).toEqual(['45:L', '76:R']);
    expect(one.hints).toMatchObject({ hands: 'none', warnings: ['2 notes without a hand in the file split at middle C'] });
    const three = load(midi([conductor(), note(0, 480, 76), note(0, 480, 60), note(0, 480, 45)]));
    expect(hands(three)).toEqual(['45:L', '60:R', '76:R']);
    expect(three.hints).toMatchObject({ hands: 'none', warnings: ['3 tracks merged into one piano score', '3 notes without a hand in the file split at middle C'] });
    const named = load(midi([conductor(), [trackName(0, 'RH'), ...note(0, 480, 50)], [trackName(0, 'LH'), ...note(0, 480, 40)], [trackName(0, 'Pad'), ...note(0, 480, 64)]]));
    expect(hands(named)).toEqual(['40:L', '50:R', '64:R']);
    expect(named.hints.hands).toBe('tracks');
  });

  it('leaves hands open when the rhythm engine reads the file', () => {
    const s = load(midi([[tempo(0, 120)], [...note(0, 480, 76), ...note(480, 480, 45)]]));
    expect(s.source.rhythm).toBeUndefined();
    expect(s.source.notes.map((n) => n.hand)).toEqual([null, null]);
  });

  it('drops percussion and, among more than two tracks, the non-piano ones', () => {
    const s = load(
      midi([
        conductor(),
        [trackName(0, 'Drums'), ...note(0, 120, 36, 9)],
        [trackName(0, 'Strings'), program(0, 2, 48), ...note(0, 480, 67, 2)],
        [trackName(0, 'RH'), program(0, 0, 0), ...note(0, 480, 72)],
        [trackName(0, 'LH'), ...note(0, 480, 48, 1)],
      ]),
    );
    expect(hands(s)).toEqual(['48:L', '72:R']);
    expect(s.hints.warnings).toEqual(['1 percussion notes (MIDI channel 10) ignored', '1 non-piano tracks ignored']);
    expect(() => load(midi([conductor(), note(0, 120, 36, 9)]))).toThrow('the MIDI file holds only percussion');
  });

  it('lengthens notes without length and drops same-tick duplicates', () => {
    const s = load(midi([conductor(), [noteOn(0, 0, 60, 80), noteOff(0, 0, 60), noteOn(480, 0, 62, 80), noteOn(480, 0, 62, 70), noteOff(960, 0, 62), noteOff(960, 0, 62)]]));
    expect(ticks(s).map(([p, a, b]) => [p, a, b])).toEqual([
      [60, 0, 240],
      [62, 960, 1920],
    ]);
    expect(s.hints.warnings).toEqual(['1 duplicate notes dropped', '1 notes without a length were given a sixteenth', '2 notes without a hand in the file split at middle C']);
  });

  it('takes the title from a conductor track or a format-0 track, never from a hand name', () => {
    expect(load(midi([[trackName(0, 'Piano RH'), timeSignature(0, 4, 4), ...note(0, 480, 72)]])).hints.title).toBeUndefined();
    const f0 = midi([[trackName(0, 'Tune'), timeSignature(0, 4, 4), ...note(0, 480, 72)]]);
    f0[9] = 0;
    expect(load(f0).hints.title).toBe('Tune');
    expect(load(midi([[trackName(0, 'Melody'), timeSignature(0, 4, 4), ...note(0, 480, 72)], note(0, 480, 48)])).hints.title).toBeUndefined();
  });
});

describe('MIDI containers and errors', () => {
  const plain = midi([conductor(), note(0, 480, 72)]);

  it('unwraps a RIFF RMID file', () => {
    const riff = new Uint8Array(20 + plain.length + (plain.length & 1));
    const ascii = (at: number, s: string) => riff.set(Array.from(s, (c) => c.charCodeAt(0)), at);
    const u32 = (at: number, n: number) => riff.set([n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255], at);
    ascii(0, 'RIFF');
    u32(4, riff.length - 8);
    ascii(8, 'RMID');
    ascii(12, 'data');
    u32(16, plain.length);
    riff.set(plain, 20);
    expect(importScore(riff, 'song.rmi')).toEqual(load(plain));
  });

  it('throws on truncated files, files without notes and files that are not MIDI', () => {
    expect(() => load(plain.subarray(0, plain.length - 5))).toThrow('truncated MIDI file');
    expect(() => load(midi([conductor()]))).toThrow('the MIDI file has no notes');
    expect(() => importScore(new TextEncoder().encode('just text'), 'song.mid')).toThrow('not a MIDI file');
  });

  it('warns when the header promises more tracks than the file holds', () => {
    const two = midi([conductor(), note(0, 480, 72)]);
    two[11] = 3;
    expect(load(two).hints.warnings).toEqual(['the file ends early: 2 of 3 tracks read', '1 notes without a hand in the file split at middle C']);
  });
});
