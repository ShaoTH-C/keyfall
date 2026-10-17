import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Midi } from '@tonejs/midi';
import { describe, expect, it } from 'vitest';
import { TPQ, type NoteInput } from '../../../src/core/contracts.ts';
import { RAW_PPQ, SCORE_PPQ, readMidi, toRawMidi, toScoreMidi } from '../../../src/core/midi/index.ts';
import { noteOff, noteOn, trackName, vlq, writeSmf } from '../../../src/core/midi/smf.ts';
import { EDGE, corpusPieces, loadPiece, model, n, pieceModel } from '../notation/engrave/models.ts';

const utf8 = new TextEncoder();
const half = (ticks: number) => (ticks * SCORE_PPQ) / TPQ;

function contains(hay: Uint8Array, needle: Uint8Array): boolean {
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}

describe('SMF primitives', () => {
  it('encodes variable-length quantities', () => {
    expect(vlq(0)).toEqual([0]);
    expect(vlq(127)).toEqual([0x7f]);
    expect(vlq(128)).toEqual([0x81, 0x00]);
    expect(vlq(0x3fff)).toEqual([0xff, 0x7f]);
    expect(vlq(0x4000)).toEqual([0x81, 0x80, 0x00]);
    expect(vlq(0x0fffffff)).toEqual([0xff, 0xff, 0xff, 0x7f]);
  });

  it('orders events on one tick: meta, note-off, then note-on', () => {
    const bytes = writeSmf(480, [[noteOn(480, 0, 60, 90), noteOff(480, 0, 60), trackName(480, 'x'), noteOn(0, 0, 60, 90)]]);
    const ev = readMidi(bytes).tracks[0].events;
    expect(ev.map((e) => [e.tick, e.status])).toEqual([
      [0, 0x90],
      [480, 0xff],
      [480, 0x80],
      [480, 0x90],
      [480, 0xff],
    ]);
  });

  it('reads running status and rejects other files', () => {
    const track = [0x00, 0x90, 60, 100, 0x60, 62, 100, 0x60, 60, 0, 0x00, 62, 0, 0x00, 0xff, 0x2f, 0x00];
    const bytes = Uint8Array.from([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0x01, 0xe0, 0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, track.length, ...track]);
    const f = readMidi(bytes);
    expect(f.ppq).toBe(480);
    expect(f.tracks[0].notes).toEqual([
      { pitch: 60, velocity: 100, channel: 0, start: 0, end: 192 },
      { pitch: 62, velocity: 100, channel: 0, start: 96, end: 192 },
    ]);
    expect(() => readMidi(utf8.encode('RIFF....'))).toThrow();
  });
});

describe('score MIDI', () => {
  const m = EDGE['f-sharp-major']();
  const bytes = toScoreMidi(m);
  const f = readMidi(bytes);

  it('writes format 1 with a conductor and two piano tracks on one channel', () => {
    expect(f.format).toBe(1);
    expect(f.ppq).toBe(480);
    expect(f.tracks.map((t) => t.name)).toEqual(['鲸落 F# major', 'Piano RH', 'Piano LH']);
    expect(contains(bytes, utf8.encode('鲸落 F# major'))).toBe(true);
    for (const t of f.tracks.slice(1)) {
      expect(t.events.filter((e) => (e.status & 0xf0) === 0xc0).map((e) => [e.tick, e.status, e.data[0]])).toEqual([[0, 0xc0, 0]]);
      expect(t.notes.every((x) => x.channel === 0)).toBe(true);
    }
    expect(f.tracks[0].notes.length).toBe(0);
  });

  it('carries tempo, metre and key', () => {
    expect(f.tempos).toEqual([{ tick: 0, usPerQuarter: 750000, bpm: 80 }]);
    expect(f.timeSignatures).toEqual([{ tick: 0, num: 4, den: 4 }]);
    expect(f.keySignatures).toEqual([{ tick: 0, fifths: 6, minor: false }]);
  });

  it('puts every note at its quantised tick on its hand track', () => {
    const want = (staff: 1 | 2) =>
      m.notes
        .filter((x) => x.staff === staff)
        .map((x) => [x.pitch, half(x.start), half(x.end), x.velocity])
        .sort((a, b) => a[1] - b[1] || a[0] - b[0]);
    const got = (t: number) => f.tracks[t].notes.map((x) => [x.pitch, x.start, x.end, x.velocity]).sort((a, b) => a[1] - b[1] || a[0] - b[0]);
    expect(got(1)).toEqual(want(1));
    expect(got(2)).toEqual(want(2));
  });

  it('writes a pickup as a short first bar', () => {
    const p = readMidi(toScoreMidi(EDGE.pickup()));
    expect(p.timeSignatures).toEqual([
      { tick: 0, num: 1, den: 4 },
      { tick: 480, num: 4, den: 4 },
    ]);
    expect(Math.min(...p.tracks[1].notes.map((x) => x.start))).toBe(0);
    const eighth = readMidi(toScoreMidi(model({ pickupTicks: TPQ * 1.5, timeSignature: [4, 4], notes: [n('C5', -1.5, 1.5), n('C3', 0, 4)] })));
    expect(eighth.timeSignatures[0]).toEqual({ tick: 0, num: 3, den: 8 });
  });

  it('writes the tempo map and key changes', () => {
    const k = readMidi(toScoreMidi(EDGE['key-and-tempo-change']()));
    expect(k.tempos.map((t) => [t.tick, Math.round(t.bpm)])).toEqual([
      [0, 120],
      [1920, 121],
      [4320, 90],
    ]);
    expect(k.keySignatures).toEqual([
      { tick: 0, fifths: 3, minor: false },
      { tick: 3840, fifths: -2, minor: false },
    ]);
  });

  it('cuts a held pitch where it starts again, keeps unisons of the two hands, drops duplicates', () => {
    const o = readMidi(
      toScoreMidi(
        model({
          notes: [n('C4', 0, 2, { staff: 1 }), n('C4', 1, 2, { staff: 2 }), n('C4', 1, 1, { staff: 1 }), n('C4', 1, 0.5, { staff: 1 })],
        }),
      ),
    );
    expect(o.tracks[1].notes.map((x) => [x.start, x.end])).toEqual([
      [0, 479],
      [480, 960],
    ]);
    expect(o.tracks[2].notes.map((x) => [x.start, x.end])).toEqual([[480, 1440]]);
  });

  it('ends a note a tick early only when the other hand takes over its pitch', () => {
    const o = readMidi(toScoreMidi(model({ notes: [n('C4', 0, 1, { staff: 1 }), n('C4', 1, 1, { staff: 2 }), n('C4', 2, 1, { staff: 2 })] })));
    expect(o.tracks[1].notes.map((x) => [x.start, x.end])).toEqual([[0, 479]]);
    expect(o.tracks[2].notes.map((x) => [x.start, x.end])).toEqual([
      [480, 960],
      [960, 1440],
    ]);
  });

  it('gives notes without a usable velocity the default, skips notes without a time, writes a bad metre as 4/4', () => {
    const notes = [{ ...n('C5', 0, 1), velocity: NaN }, { ...n('D5', 1, 1), velocity: undefined as unknown as number }, { ...n('E5', 2, 1), end: NaN }];
    const f = readMidi(toScoreMidi({ ...model({ notes }), timeSignature: [0, 3] }));
    expect(f.tracks[1].notes.map((x) => [x.pitch, x.velocity])).toEqual([
      [72, 80],
      [74, 80],
    ]);
    expect(f.timeSignatures).toEqual([{ tick: 0, num: 4, den: 4 }]);
  });

  it('starts an upbeat of triplet eighths on the beat before it', () => {
    const p = readMidi(toScoreMidi(model({ pickupTicks: TPQ * (2 / 3), notes: [n('G4', -2 / 3, 1 / 3), n('A4', -1 / 3, 1 / 3), n('C5', 0, 4)] })));
    expect(p.timeSignatures).toEqual([
      { tick: 0, num: 1, den: 4 },
      { tick: 480, num: 4, den: 4 },
    ]);
    expect(p.tracks[1].notes.map((x) => x.start)).toEqual([160, 320, 480]);
  });

  it('round-trips through @tonejs/midi', () => {
    const t = new Midi(bytes);
    expect(t.header.ppq).toBe(480);
    // @tonejs/midi folds a note-less first track into the header
    expect(t.tracks.map((x) => x.name)).toEqual(['Piano RH', 'Piano LH']);
    expect(t.header.tempos[0].bpm).toBeCloseTo(80, 6);
    expect(t.header.timeSignatures[0].timeSignature).toEqual([4, 4]);
    expect(t.header.keySignatures[0]).toMatchObject({ key: 'F#', scale: 'major' });
    const rh = t.tracks[0].notes;
    expect(rh.length).toBe(m.notes.filter((x) => x.staff === 1).length);
    expect(rh.map((x) => [x.midi, x.ticks, x.durationTicks])).toEqual(
      f.tracks[1].notes.map((x) => [x.pitch, x.start, x.end - x.start]),
    );
    expect(rh[0].time).toBeCloseTo(0, 9);
    expect(rh.at(-1)!.time).toBeCloseTo((12 * 60) / 80, 9);
  });
});

const corpus = fileURLToPath(new URL('../../media/corpus/', import.meta.url));

describe.skipIf(!existsSync(corpus))('score MIDI against compose.py', () => {
  it.each(corpusPieces().filter((p) => loadPiece(p).score.humanize_ms === 0))('piece %s has the same onsets per hand', (p) => {
    const ours = new Midi(toScoreMidi(pieceModel(p)));
    const theirs = new Midi(readFileSync(`${corpus}piece-${p}.mid`));
    const onsets = (m: Midi, name: string) => m.tracks.find((t) => t.name === name)!.notes.map((x) => `${x.ticks}:${x.midi}`).sort();
    expect(onsets(ours, 'Piano RH')).toEqual(onsets(theirs, 'Right'));
    expect(onsets(ours, 'Piano LH')).toEqual(onsets(theirs, 'Left'));
  });
});

describe('raw MIDI', () => {
  const notes: NoteInput[] = [
    { pitch: 72, onset: 0.25, offset: 0.75, hand: 'R', velocity: 100 },
    { pitch: 48, onset: 1.234, offset: 2.5, hand: 'L', velocity: null },
    { pitch: 64, onset: 2.001, offset: 2.002 },
    { pitch: 59, onset: 3, offset: 3.5, hand: null },
    { pitch: 60, onset: 4, offset: 3.9 },
  ];
  const bytes = toRawMidi(notes, '测试 raw');
  const f = readMidi(bytes);

  it('maps seconds to milliseconds exactly at 120 bpm', () => {
    expect(f.ppq).toBe(RAW_PPQ);
    expect(f.tempos).toEqual([{ tick: 0, usPerQuarter: 500000, bpm: 120 }]);
    expect(f.tracks[0].name).toBe('测试 raw');
    const t = new Midi(bytes);
    const times = t.tracks.flatMap((x) => x.notes.map((y) => [y.midi, y.time, y.time + y.duration])).sort((a, b) => a[1] - b[1]);
    const want = [
      [72, 0.25, 0.75],
      [48, 1.234, 2.5],
      [64, 2.001, 2.002],
      [59, 3, 3.5],
      [60, 4, 4.01],
    ];
    expect(times.map((x) => x[0])).toEqual(want.map((x) => x[0]));
    times.forEach((x, i) => {
      expect(x[1]).toBeCloseTo(want[i][1], 12);
      expect(x[2]).toBeCloseTo(want[i][2], 12);
    });
  });

  it('splits hands by colour, else at middle C, and repairs empty notes', () => {
    expect(f.tracks[1].notes.map((x) => x.pitch)).toEqual([72, 64, 60]);
    expect(f.tracks[2].notes.map((x) => [x.pitch, x.velocity])).toEqual([
      [48, 80],
      [59, 80],
    ]);
    const broken = f.tracks[1].notes.find((x) => x.pitch === 60)!;
    expect([broken.start, broken.end]).toEqual([4000, 4010]);
  });
});
