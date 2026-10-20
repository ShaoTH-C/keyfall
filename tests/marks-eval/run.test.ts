import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { QNote, TimedNote } from '../../src/core/contracts.ts';
import { importScore } from '../../src/core/import/index.ts';
import { toRawMidi } from '../../src/core/midi/index.ts';
import { alignNotes } from '../../tools/marks-eval/align.ts';
import { loadAnalyzers, type Analyzers } from '../../tools/marks-eval/analyzers.ts';
import { buildPiece, runAnalyzers, slurSpans, truthMarks, type Row } from '../../tools/marks-eval/run.ts';
import { timelineOf } from '../../tools/marks-eval/timeline.ts';
import { extractTruth } from '../../tools/marks-eval/truth.ts';

const fixture = fileURLToPath(new URL('./fixtures/marks-basic.musicxml', import.meta.url));
const none: Analyzers = { phrasing: null, staccato: null, sections: null, dynamics: null, missing: [] };
const blankRow = (): Row => ({ piece: 'basic', software: '', notes: 0, bars: 0, timing: 'midi', ms: 0, align: { expected: 0, matched: 0, rate: NaN }, midi: null, truth: {}, scores: {}, errors: [], warnings: [] });

describe('slur spans', () => {
  const at = new Map<number, { staff: 1 | 2; start: number }>([
    [0, { staff: 1, start: 0 }],
    [1, { staff: 1, start: 0 }],
    [2, { staff: 1, start: 480 }],
    [3, { staff: 1, start: 960 }],
    [4, { staff: 2, start: 0 }],
    [5, { staff: 2, start: 1440 }],
    [6, { staff: 1, start: 1920 }],
  ]);
  const span = slurSpans(at);

  it('holds every note of the start staff from one end onset to the other, numbered by onset', () => {
    expect(span(0, 3)).toEqual({ staff: 1, first: 0, last: 2, notes: new Set([0, 1, 2, 3]) });
    expect(span(3, 0)).toEqual(span(0, 3));
  });

  it('cuts a slur that ends on the other staff at the last onset of its own staff before that end', () => {
    expect(span(2, 5)).toEqual({ staff: 1, first: 1, last: 2, notes: new Set([2, 3]) });
    expect(span(4, 6)).toEqual({ staff: 2, first: 0, last: 1, notes: new Set([4, 5]) });
    expect(span(0, 42)).toBeNull();
  });
});

describe('truth on the played timeline', () => {
  it('merges a dynamic written on both staves and a slur written twice', () => {
    const t = extractTruth(fs.readFileSync(fixture, 'utf8'), 'basic');
    const tl = timelineOf(t);
    const r = importScore(new Uint8Array(fs.readFileSync(fixture)), 'marks-basic.musicxml').source.rhythm!;
    const al = alignNotes(t, tl, r.notes);
    const span = slurSpans(new Map(r.notes.map((n) => [n.id, { staff: n.hand === 'R' ? (1 as const) : (2 as const), start: n.start }])));
    const before = truthMarks(t, tl, al, span);
    t.dynamics.push({ ...t.dynamics[0], staff: 2 });
    t.slurs.push({ ...t.slurs[0] });
    const after = truthMarks(t, tl, al, span);
    expect(after.dynamics).toEqual(before.dynamics);
    expect(after.slurs).toEqual(before.slurs);
    expect(before.slurs).toHaveLength(2);
    expect(before.dynamics.map((d) => [d.bar, d.level])).toEqual([
      [0, 'p'],
      [2, 'pp'],
    ]);
  });
});

describe('analyzer input', () => {
  it('gives the engraved notes the score MIDI velocities, and the timed notes its timing only with MIDI timing', () => {
    const imp = importScore(new Uint8Array(fs.readFileSync(fixture)), 'marks-basic.musicxml');
    const played = imp.source.notes.map((n, i) => ({ ...n, offset: n.onset + 0.5 * (n.offset - n.onset), velocity: 30 + 7 * i }));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'marks-eval-'));
    const midi = path.join(dir, 'midi_score.mid');
    fs.writeFileSync(midi, toRawMidi(played, 'basic'));
    const t = extractTruth(fs.readFileSync(fixture, 'utf8'), 'basic');
    try {
      for (const timing of ['midi', 'xml'] as const) {
        const row = blankRow();
        const b = buildPiece({ id: 'basic', xml: fixture, midi }, t, none, { timing, staccatoSlurs: 'predicted' }, row);
        expect(row.errors).toEqual([]);
        expect(row.midi).toMatchObject({ matched: played.length });
        expect(b!.qnotes.map((q) => q.velocity)).toEqual(b!.qnotes.map((q) => played[q.id].velocity));
        const held = b!.timed.map((n) => n.srcOffset - n.srcOnset);
        const written = b!.timed.map((n) => imp.source.notes[n.id].offset - imp.source.notes[n.id].onset);
        held.forEach((h, k) => expect(h).toBeCloseTo(timing === 'midi' ? written[k] / 2 : written[k], 2));
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('staccato without slurs', () => {
  const pitches = [48, 52, 55, 52, 48, 52, 55, 52, 48, 48, 48, 48, 48, 48, 48, 48];
  const spb = 0.5;
  const qnotes: QNote[] = pitches.map((pitch, id) => ({ id, pitch, start: id * 480, end: id * 480 + 480, staff: 2, voice: 1, velocity: 64, spelling: { step: 'C', alter: 0, octave: 3 } }));
  const timed: TimedNote[] = qnotes.map((q) => ({ id: q.id, pitch: q.pitch, start: q.start, end: q.end, hand: 'L', velocity: 64, srcOnset: (q.start / 960) * spb, srcOffset: (q.start / 960) * spb + 0.05 }));
  const grid = { beatTicks: 960, barTicks: 3840, pickupTicks: 0, beats: [], measures: 2 };

  it('runs the staccato rule of the phrasing module as analyzePhrasing does, without the slurs when asked', async () => {
    const an = await loadAnalyzers();
    expect(an.staccato).not.toBeNull();
    const ph = an.phrasing!(qnotes, timed, grid);
    const ids = (marks: { id: number; kind: string }[]) => marks.filter((m) => m.kind === 'staccato').map((m) => m.id).sort((a, b) => a - b);
    expect(ids(an.staccato!(qnotes, timed, grid, ph.slurs))).toEqual(ids(ph.articulations));
    const free = ids(an.staccato!(qnotes, timed, grid, []));
    expect(free).toEqual(expect.arrayContaining(ids(ph.articulations)));
    const firstBar = [0, 1, 2, 3, 4, 5, 6, 7];
    expect(free).toEqual(expect.arrayContaining(firstBar));
    expect(ids(an.staccato!(qnotes, timed, grid, [{ from: 0, to: 7 }]))).toEqual(free.filter((id) => !firstBar.includes(id)));

    const errors: string[] = [];
    const inputs = timed.map((n) => ({ pitch: n.pitch, onset: n.srcOnset, offset: n.srcOffset, velocity: n.velocity, hand: n.hand }));
    const pred = runAnalyzers({ ...an, sections: null, dynamics: null }, qnotes, timed, inputs, grid, { timing: 'midi', staccatoSlurs: 'none' }, errors);
    expect(errors).toEqual([]);
    expect(ids(pred.articulations!)).toEqual(free);
    expect(pred.articulations!.filter((m) => m.kind !== 'staccato')).toEqual(ph.articulations.filter((m) => m.kind !== 'staccato'));
    expect(pred.slurs).toEqual(ph.slurs);
  });
});
