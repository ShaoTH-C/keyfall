import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TPQ } from '../../../../src/core/contracts.ts';
import type { ScoreModel } from '../../../../src/core/contracts.ts';
import { assignPitch, assignPitchDetailed } from '../../../../src/core/notation/pitch/index.ts';
import { rhythm, voiceViolations } from './build.ts';
import type { N } from './build.ts';
import { evaluatePiece, summarize } from './metrics.ts';
import { corpusPieces, loadDir, pieceRhythm } from './pieces.ts';

function barStarts(m: ScoreModel): Set<number> {
  const bar = (m.timeSignature[0] * 4 * TPQ) / m.timeSignature[1];
  const part = m.pickupTicks % bar;
  const s = new Set<number>(part ? [-m.pickupTicks] : []);
  for (let t = part - m.pickupTicks; s.size <= m.measures; t += bar) s.add(t);
  return s;
}

function expectWellFormed(m: ScoreModel): void {
  const starts = barStarts(m);
  const sorted = [...starts].sort((a, b) => a - b);
  const barOf = (t: number) => sorted.filter((s) => s <= t).length - 1;
  for (const k of m.keys) expect(starts.has(k.tick)).toBe(true);
  for (const c of m.clefs) expect(starts.has(c.tick)).toBe(true);
  for (const o of m.ottavas) {
    expect(o.end).toBeGreaterThan(o.start);
    expect(m.notes.some((q) => q.staff === o.staff && ((q.start < o.start && q.end > o.start) || (q.start < o.end && q.end > o.end)))).toBe(false);
    for (const t of [o.start, o.end]) {
      if (starts.has(t)) continue;
      const b = barOf(t);
      expect(m.notes.some((q) => q.staff === o.staff && q.voice === 2 && barOf(q.start) <= b && barOf(q.end - 1) >= b)).toBe(false);
    }
    expect(m.notes.some((q) => q.staff === o.staff && q.voice === 2 && q.start < o.end && q.end > o.start)).toBe(false);
  }
  expect(voiceViolations(m)).toBe(0);
  const lastBar = Math.max(...starts);
  for (const q of m.notes) {
    expect(q.end).toBeGreaterThan(q.start);
    expect(q.end).toBeLessThanOrEqual(lastBar);
    const pc = ({ C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[q.spelling.step] + q.spelling.alter + 12 * (q.spelling.octave + 1)) - q.pitch;
    expect(pc).toBe(0);
  }
  for (const s of [1, 2] as const) expect(m.clefs.filter((c) => c.staff === s)[0]?.tick).toBe(Math.min(...starts));
}

describe('assignPitch score model', () => {
  const ns: N[] = [
    [67, -1, 1, 'R'],
    [48, 0, 4, 'L'],
    [52, 0, 4, 'L'],
    [55, 0, 4, 'L'],
    [72, 0, 2, 'R'],
    [76, 2, 2, 'R'],
    [43, 4, 4, 'L'],
    [47, 4, 4, 'L'],
    [74, 4, 3, 'R'],
    [71, 7, 1, 'R'],
    [48, 8, 4, 'L'],
    [72, 8, 6, 'R'],
  ];
  const r = rhythm(ns, { pickupQ: 1, bpm: 84 });

  it('fills title, metre, pickup, measures and tempo from the inputs', () => {
    const m = assignPitch(r, { title: '测试曲', subtitle: 'sub', composer: 'c', arranger: 'a' });
    expect(m).toMatchObject({ title: '测试曲', subtitle: 'sub', composer: 'c', arranger: 'a', timeSignature: [4, 4], pickupTicks: 960 });
    expect(m.tempos).toEqual([{ tick: -960, bpm: 84 }]);
    expect(m.measures).toBe(5);
    expect(m.notes.length).toBe(ns.length);
    expect(m.notes.map((q) => q.id).sort((a, b) => a - b)).toEqual(ns.map((_, i) => i));
    expectWellFormed(m);
  });

  it('keeps note ids, velocities and quantised times', () => {
    const m = assignPitch(r, { title: 't' });
    const q = m.notes.find((x) => x.id === 4);
    expect(q).toMatchObject({ pitch: 72, start: 0, end: 2 * TPQ, staff: 1, voice: 1, velocity: 80 });
  });

  it('adds bars for notes that run past the given measure count', () => {
    const short = { ...r, measures: 2 };
    const m = assignPitch(short, { title: 't' });
    expect(m.measures).toBe(5);
    expectWellFormed(m);
  });

  it('keeps every note when the pickup is a whole bar or longer', () => {
    for (const pickupQ of [4, 5]) {
      const ns: N[] = [[67, -pickupQ, 1, 'R'], [43, -pickupQ, 2, 'L'], [69, -3, 1, 'R'], [71, -2, 2, 'R'], [72, 0, 4, 'R'], [48, 0, 4, 'L']];
      const d = assignPitchDetailed(rhythm(ns, { pickupQ }), { title: 't' });
      expect(d.warnings).toEqual([]);
      expect(d.model.pickupTicks).toBe(pickupQ * TPQ);
      expect(d.model.measures).toBe(pickupQ === 4 ? 2 : 3);
      expect(d.model.notes.map((q) => q.start).sort((a, b) => a - b)).toEqual(ns.map((n) => n[1] * TPQ).sort((a, b) => a - b));
      expect(d.model.keys[0].tick).toBe(-pickupQ * TPQ);
      expectWellFormed(d.model);
    }
  });

  it('rejects a time signature without length instead of looping', () => {
    expect(() => assignPitch(rhythm([[60, 0, 1, 'R']], { ts: [0, 4] }), { title: 't' })).toThrow(/time signature/);
  });

  it('handles empty input and a single note', () => {
    const empty = assignPitch(rhythm([]), { title: 'empty' });
    expect(empty.notes).toEqual([]);
    expect(empty.keys).toEqual([{ tick: 0, fifths: 0, mode: 'major' }]);
    expect(empty.clefs.length).toBe(2);
    const one = assignPitch(rhythm([[61, 0, 1, null]]), { title: 'one' });
    expect(one.notes.length).toBe(1);
    expectWellFormed(one);
  });

  it('works in compound and cut time', () => {
    for (const ts of [[6, 8], [12, 8], [2, 2], [3, 8]] as [number, number][]) {
      const bar = (ts[0] * 4) / ts[1];
      const seq: N[] = [];
      for (let i = 0; i < 16; i++) seq.push([60 + (i % 8), i * bar * 0.5, bar * 0.5, 'R'], [48, i * bar * 0.5, bar * 0.5, 'L']);
      const m = assignPitch(rhythm(seq, { ts }), { title: 't' });
      expect(m.timeSignature).toEqual(ts);
      expectWellFormed(m);
    }
  });

  it('drops notes with no duration and reports staff warnings', () => {
    const bad = rhythm([[60, 0, 1, 'R'], [62, 1, 1, 'R']]);
    bad.notes.push({ ...bad.notes[0], id: 2, end: bad.notes[0].start });
    const d = assignPitchDetailed(bad, { title: 't' });
    expect(d.model.notes.length).toBe(2);
    expect(d.warnings).toEqual(['1 notes without duration ignored', 'only one hand colour found; staves split by pitch']);
  });

  it('keeps the model well formed on random input, metres, pickups and options', () => {
    let seed = 1;
    const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const pick = <T>(a: T[]): T => a[Math.floor(rand() * a.length)];
    for (let trial = 0; trial < 60; trial++) {
      const ts = pick<[number, number]>([[4, 4], [3, 4], [6, 8], [9, 8], [3, 8], [5, 4], [7, 8], [2, 2]]);
      const barQ = (ts[0] * 4) / ts[1];
      const pickupQ = pick([0, 0, 0.5, 1, barQ, barQ + 0.5]);
      const hands = rand() < 0.6;
      const ns: N[] = [];
      for (let i = 0, n = Math.floor(rand() * 120); i < n; i++) {
        const pitch = Math.floor(21 + rand() * 88);
        ns.push([pitch, -pickupQ + Math.floor((rand() * (8 * barQ + pickupQ)) / 0.125) * 0.125, pick([0.0625, 0.25, 0.5, 1, 2, 4, 8]), hands ? (pitch < 60 ? 'L' : 'R') : null]);
      }
      const opts = { title: 't', maxVoicesPerStaff: pick([1, 2] as const), swapHands: rand() < 0.1, keyFifths: rand() < 0.1 ? 6 : undefined };
      const d = assignPitchDetailed(rhythm(ns, { ts, pickupQ }), opts);
      expectWellFormed(d.model);
      expect(d.model.notes.length + d.dropped.length).toBe(ns.length);
    }
  });

  it('assigns 6000 notes quickly', () => {
    const big: N[] = [];
    for (let i = 0; i < 1500; i++) {
      big.push([48 + (i % 12), i, 1, null], [55 + (i % 5), i, 1, null], [72 + ((i * 5) % 14), i, 0.5, null], [76 + ((i * 3) % 9), i + 0.5, 0.5, null]);
    }
    const t0 = performance.now();
    const d = assignPitchDetailed(rhythm(big, { hands: false }), { title: 't' });
    const ms = performance.now() - t0;
    expect(d.model.notes.length + d.dropped.length).toBe(big.length);
    expect(ms).toBeLessThan(5000);
    expectWellFormed(d.model);
  });
});

const corpus = corpusPieces();

describe.skipIf(!corpus.length)('compose.py corpus pieces (tests/media/corpus)', () => {
  const ms = corpus.map(({ name, piece }) => evaluatePiece(name, piece));
  const s = summarize(ms);

  it('recovers every key signature', () => {
    expect(s.keyExact).toBe(s.pieces);
    expect(s.keyChangePieces).toBe(0);
  });

  it('spells at least 98% of notes like the truth', () => {
    expect(s.spellFixed).toBeGreaterThanOrEqual(0.98);
  });

  it('puts at least 90% of notes on the right staff without hand colours', () => {
    expect(s.staffNoHands).toBeGreaterThanOrEqual(0.9);
  });

  it('obeys the voice, clef and ottava rules', () => {
    expect(s.violations).toBe(0);
    for (const { piece } of corpus) expectWellFormed(assignPitch(pieceRhythm(piece), { title: 't' }));
  });
});

const dir = process.env.KEYFALL_PIECES;

describe.skipIf(!process.env.KEYFALL_SLOW || !dir || !fs.existsSync(dir))('pieces in KEYFALL_PIECES', () => {
  it('meets the spelling, staff and rule targets', () => {
    const ms = loadDir(dir as string).map(({ name, piece }) => evaluatePiece(name, piece));
    const s = summarize(ms);
    expect(s.keyEnharmonic / s.pieces).toBeGreaterThanOrEqual(0.9);
    expect(s.spellKeyOk).toBeGreaterThanOrEqual(0.98);
    expect(s.staffNoHands).toBeGreaterThanOrEqual(0.9);
    expect(s.violations).toBe(0);
  }, 120000);
});
