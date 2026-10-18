import { describe, expect, it } from 'vitest';
import { TPQ, type QNote, type RhythmResult, type ScoreModel } from '../../../src/core/contracts.ts';
import { importScore } from '../../../src/core/import/index.ts';
import { toScoreMidi } from '../../../src/core/midi/index.ts';
import { toMusicXml } from '../../../src/core/notation/engrave/index.ts';
import { toMxl } from '../../../src/core/notation/engrave/mxl.ts';
import { EDGE } from '../notation/engrave/models.ts';
import { randomModel } from '../notation/engrave/random.ts';
import { expectConsistent } from './consistent.ts';

const utf8 = new TextEncoder();
type Row = [number, number, number, string];
const order = (a: Row, b: Row) => a[1] - b[1] || a[0] - b[0] || a[3].localeCompare(b[3]) || a[2] - b[2];
const rows = (notes: QNote[]): Row[] => notes.map((n): Row => [n.pitch, n.start + 0, n.end + 0, n.staff === 1 ? 'R' : 'L']).sort(order);
const got = (r: RhythmResult): Row[] => r.notes.map((n): Row => [n.pitch, n.start, n.end, n.hand ?? '-']).sort(order);
const tempoRows = (t: { tick: number; bpm: number }[]) => t.map((x) => [x.tick + 0, Math.round(x.bpm * 100) / 100]);

function deduped(notes: QNote[]): QNote[] {
  const best = new Map<string, QNote>();
  for (const n of notes) {
    const k = `${n.pitch}:${n.start}:${n.staff}`;
    const b = best.get(k);
    if (!b || n.end > b.end) best.set(k, n);
  }
  return [...best.values()];
}

function oneChannel(notes: QNote[]): QNote[] {
  const out = notes.map((n) => ({ ...n }));
  for (const n of out) for (const o of out) if (o.pitch === n.pitch && o.start > n.start && o.start < n.end) n.end = o.start;
  return out;
}

// 4% as in layout.ts printedTempos
function printed(tempos: ScoreModel['tempos']): ScoreModel['tempos'] {
  const out: ScoreModel['tempos'] = [];
  for (const t of [...tempos].sort((a, b) => a.tick - b.tick)) {
    const ref = out[out.length - 1];
    if (!ref || Math.abs(t.bpm / ref.bpm - 1) >= 0.04) out.push(t);
  }
  return out;
}

function expectBars(m: ScoreModel, r: RhythmResult) {
  const bar = (m.timeSignature[0] * 4 * TPQ) / m.timeSignature[1];
  expect(r.timeSignature).toEqual(m.timeSignature);
  expect({ pickupTicks: r.pickupTicks, measures: r.measures }).toEqual({ pickupTicks: m.pickupTicks % bar, measures: m.measures });
  expect(r.regime).toBe('quantised');
  expect(r.notes.map((n) => n.id)).toEqual(r.notes.map((_, i) => i));
}

const cases: [string, () => ScoreModel][] = [
  ...Object.entries(EDGE),
  ...Array.from({ length: 40 }, (_, i): [string, () => ScoreModel] => [`random ${i + 1}`, () => randomModel(i + 1)]),
];

describe('MusicXML from our writer', () => {
  for (const [name, make] of cases) {
    it(name, () => {
      const m = make();
      const s = importScore(utf8.encode(toMusicXml(m)), `${name}.musicxml`);
      expect(s.format).toBe('musicxml');
      const r = s.source.rhythm!;
      expect(got(r)).toEqual(rows(deduped(m.notes)));
      expectBars(m, r);
      expect(tempoRows(r.tempos)).toEqual(tempoRows(printed(m.tempos)));
      const bar = (m.timeSignature[0] * 4 * TPQ) / m.timeSignature[1];
      expectConsistent(r, { endTick: (m.measures - (m.pickupTicks % bar ? 1 : 0)) * bar });
      expect(s.hints).toMatchObject({ hands: 'staves', title: m.title, keyFifths: m.keys[0].fifths, timeSignature: m.timeSignature });
      expect([s.hints.subtitle, s.hints.composer, s.hints.arranger]).toEqual([m.subtitle, m.composer, m.arranger]);
    });
  }

  it('reads the .mxl container like the plain file', () => {
    const xml = toMusicXml(EDGE['f-sharp-major']());
    expect(importScore(toMxl(xml), 'a.mxl')).toEqual(importScore(utf8.encode(xml), 'a.musicxml'));
  });
});

describe('score MIDI from our writer', () => {
  for (const [name, make] of cases) {
    it(name, () => {
      const m = make();
      const s = importScore(toScoreMidi(m), `${name}.mid`);
      expect(s.format).toBe('midi');
      const r = s.source.rhythm!;
      expect(got(r)).toEqual(rows(oneChannel(deduped(m.notes))));
      expectBars(m, r);
      expect(tempoRows(r.tempos)).toEqual(tempoRows(m.tempos));
      expectConsistent(r, { onsets: false });
      expect(s.hints).toMatchObject({ hands: 'tracks', title: m.title, keyFifths: m.keys[0].fifths, timeSignature: m.timeSignature });
    });
  }
});
