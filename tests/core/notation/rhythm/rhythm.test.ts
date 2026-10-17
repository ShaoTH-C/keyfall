import { describe, expect, it } from 'vitest';
import { TPQ } from '../../../../src/core/contracts.ts';
import type { NoteInput, RhythmResult } from '../../../../src/core/contracts.ts';
import { analyzeRhythm } from '../../../../src/core/notation/rhythm/index.ts';
import { degrade, rng } from './degrade.ts';
import type { Degradation } from './degrade.ts';
import { makePiece } from './fixtures.ts';
import type { PieceSpec } from './fixtures.ts';
import { scoreResult } from './score.ts';

function run(spec: PieceSpec, d: Degradation = {}, opts = {}) {
  const piece = makePiece(spec);
  const deg = degrade(piece, { seed: 5, ...d });
  const r = analyzeRhythm(deg.input, { title: 't', ...opts });
  return { piece, deg, r, s: scoreResult(piece, deg, r, 0) };
}

function invariants(r: RhythmResult, input: NoteInput[]) {
  expect(r.notes.length).toBe(input.length);
  const ids = new Set(r.notes.map((n) => n.id));
  expect(ids.size).toBe(input.length);
  for (const n of r.notes) {
    expect(n.end).toBeGreaterThan(n.start);
    expect(Number.isInteger(n.start) && Number.isInteger(n.end)).toBe(true);
    expect(n.srcOnset).toBe(input[n.id].onset);
  }
  const first = Math.min(...r.notes.map((n) => n.start));
  expect(r.tempos[0].tick).toBeLessThanOrEqual(first);
  expect(r.pickupTicks).toBe(Math.max(0, -first));
  for (let i = 1; i < r.tempos.length; i++) expect(r.tempos[i].tick).toBeGreaterThan(r.tempos[i - 1].tick);
  for (let i = 1; i < r.beats.length; i++) expect(r.beats[i]).toBeGreaterThan(r.beats[i - 1]);
}

describe('analyzeRhythm on quantised input', () => {
  const cases: [string, PieceSpec, number][] = [
    ['4/4', { tempo: 96, time: [4, 4], bars: 12 }, 960],
    ['3/4', { tempo: 120, time: [3, 4], bars: 12 }, 960],
    ['6/8', { tempo: 99, time: [6, 8], bars: 12 }, 1440],
    ['12/8', { tempo: 110, time: [12, 8], bars: 8 }, 1440],
    ['2/4', { tempo: 132, time: [2, 4], bars: 16 }, 960],
  ];
  for (const [name, spec, beatTicks] of cases) {
    it(`recovers ${name}: tempo, metre, every position and duration`, () => {
      const { r, s, deg } = run(spec);
      expect(r.regime).toBe('quantised');
      expect(r.timeSignature).toEqual(spec.time);
      expect(r.beatTicks).toBe(beatTicks);
      expect(r.tempos).toEqual([{ tick: 0, bpm: spec.tempo }]);
      expect(r.measures).toBe(spec.bars);
      expect(s.pos).toBe(1);
      expect(s.dur).toBe(1);
      expect(r.quantizeErrorMs).toBeLessThan(0.5);
      invariants(r, deg.input);
    });
  }

  it('writes a one-beat pickup as negative ticks and an extra measure', () => {
    const { r, s } = run({ tempo: 84, time: [4, 4], bars: 12, pickup: 1 });
    expect(r.pickupTicks).toBe(TPQ);
    expect(r.measures).toBe(13);
    expect(s.pos).toBe(1);
  });

  it('keeps eighth triplets', () => {
    const { r, s } = run({ tempo: 72, time: [4, 4], bars: 12, triplets: true });
    expect(r.notes.some((n) => n.start % 320 === 0 && n.start % 480 !== 0)).toBe(true);
    expect(s.pos).toBe(1);
  });

  it('fills legato gaps: written values survive an 80% gate', () => {
    const { s } = run({ tempo: 100, time: [4, 4], bars: 8, gate: 0.8 });
    expect(s.dur).toBe(1);
  });
});

describe('analyzeRhythm on video-like and performed input', () => {
  it('30 fps frame flooring with reported sigma', () => {
    const { r, s } = run({ tempo: 120, time: [3, 4], bars: 12 }, { fps: 30, jitterMs: 2, reportSigma: true });
    expect(r.regime).toBe('quantised');
    expect(s.tempoOk && s.meterOk && s.pickupOk).toBe(true);
    expect(s.pos).toBeGreaterThanOrEqual(0.98);
  });

  it('degradations: merges, dropouts, hand swaps', () => {
    const { s } = run({ tempo: 96, time: [4, 4], bars: 12 }, { fps: 30, jitterMs: 2, gate: [0.85, 1], mergeSame: true, dropout: 0.005, handSwap: 0.02, reportSigma: true });
    expect(s.tempoOk && s.meterOk && s.pickupOk).toBe(true);
    expect(s.pos).toBeGreaterThanOrEqual(0.97);
  });

  it('does not need hand labels', () => {
    const { s } = run({ tempo: 99, time: [6, 8], bars: 12 }, { fps: 60, noHands: true, reportSigma: true });
    expect(s.meterOk && s.tempoOk).toBe(true);
    expect(s.pos).toBe(1);
  });

  it('humanised 15 ms at a steady tempo: still a grid (quantised), >= 95% positions', () => {
    const { r, s } = run({ tempo: 96, time: [4, 4], bars: 12 }, { jitterMs: 15, gate: [0.85, 1.05] });
    expect(r.regime).toBe('quantised');
    expect(s.tempoOk && s.meterOk).toBe(true);
    expect(s.pos).toBeGreaterThanOrEqual(0.95);
    expect(r.warnings.some((w) => w.includes('performance'))).toBe(false);
  });

  it('follows a slow tempo drift and a final ritardando', () => {
    const { s } = run({ tempo: 100, time: [4, 4], bars: 16 }, { drift: { depth: 0.05, period: 32, rit: 0.15 }, jitterMs: 10 });
    expect(s.meterOk).toBe(true);
    expect(s.pos).toBeGreaterThanOrEqual(0.95);
  });

  it('splits the tempo map at a tempo step', () => {
    const piece = makePiece({ tempo: 100, time: [4, 4], bars: 16 });
    const at = (b: number) => (b < 32 ? (b * 60) / 100 : (32 * 60) / 100 + ((b - 32) * 60) / 125);
    const input = piece.notes.map((n) => ({ pitch: n.pitch, hand: n.hand, onset: at(n.beat), offset: at(n.beat) + (at(n.beat + n.dur) - at(n.beat)) * 0.95 }));
    const r = analyzeRhythm(input, { title: 't' });
    expect(r.tempos).toEqual([
      { tick: 0, bpm: 100 },
      { tick: 32 * TPQ, bpm: 125 },
    ]);
    expect(r.notes.every((n) => n.start === Math.round(piece.notes[n.id].beat * TPQ))).toBe(true);
  });
});

describe('user corrections', () => {
  const spec: PieceSpec = { tempo: 96, time: [4, 4], bars: 8 };

  it('tempoScale 2 doubles the BPM and the written values', () => {
    const { r, piece } = run(spec, {}, { tempoScale: 2 });
    expect(r.tempos[0].bpm).toBe(192);
    expect(r.notes.every((n) => n.start === Math.round(piece.notes[n.id].beat * 2 * TPQ))).toBe(true);
  });

  it('tempoScale 0.5 halves them and keeps the bar lines', () => {
    const { r, piece } = run(spec, {}, { tempoScale: 0.5 });
    expect(r.tempos[0].bpm).toBe(48);
    expect(r.pickupTicks).toBe(0);
    expect(r.notes.every((n) => n.start === Math.round(piece.notes[n.id].beat * 0.5 * TPQ))).toBe(true);
    expect(r.measures * ((r.timeSignature[0] * 4) / r.timeSignature[1])).toBe(8 * 2);
  });

  it('forced time signature', () => {
    expect(run(spec, {}, { timeSignature: [3, 4] }).r.timeSignature).toEqual([3, 4]);
    const six = run({ tempo: 120, time: [3, 4], bars: 8 }, {}, { timeSignature: [6, 8] }).r;
    expect(six.timeSignature).toEqual([6, 8]);
    expect(six.beatTicks).toBe(1440);
    expect(six.pickupTicks).toBe(0);
  });

  it('downbeatShift moves bar lines by beats; pickupQuarters sets the anacrusis', () => {
    expect(run(spec, {}, { downbeatShift: 1 }).r.pickupTicks).toBe(TPQ);
    expect(run(spec, {}, { downbeatShift: -1 }).r.pickupTicks).toBe(3 * TPQ);
    expect(run(spec, {}, { pickupQuarters: 2 }).r.pickupTicks).toBe(2 * TPQ);
    expect(run({ ...spec, pickup: 1 }, {}, { pickupQuarters: 0 }).r.pickupTicks).toBe(0);
  });

  it('grid 8 drops sixteenths; triplets off drops ternary slots', () => {
    const g8 = run({ tempo: 72, time: [4, 4], bars: 8 }, {}, { grid: 8 }).r;
    expect(g8.notes.every((n) => n.start % (TPQ / 2) === 0 || n.start % (TPQ / 3) === 0)).toBe(true);
    const off = run({ tempo: 72, time: [4, 4], bars: 8, triplets: true }, {}, { triplets: 'off' }).r;
    expect(off.notes.every((n) => n.start % (TPQ / 4) === 0)).toBe(true);
  });

  it('alternatives cover x2 and /2 and are ranked', () => {
    const { r } = run(spec);
    expect(r.alternatives[0]).toMatchObject({ tempoScale: 1, timeSignature: [4, 4], score: 1 });
    for (const sc of [0.5, 2]) expect(r.alternatives.some((a) => a.tempoScale === sc)).toBe(true);
    for (let i = 1; i < r.alternatives.length; i++) expect(r.alternatives[i].score).toBeLessThanOrEqual(r.alternatives[i - 1].score);
  });
});

describe('robustness on capture-like input', () => {
  it('the first alternative is always the result itself', () => {
    for (const time of [[4, 4], [3, 4], [2, 4], [6, 8], [12, 8]] as [number, number][]) {
      for (const tempo of [66, 120, 150]) {
        for (const seed of [1, 2]) {
          for (const d of [{}, { jitterMs: 15 }]) {
            const r = analyzeRhythm(degrade(makePiece({ tempo, time, bars: 10, seed }), { seed, ...d }).input, { title: 't' });
            expect(r.alternatives[0], `${time.join('/')} q${tempo} seed ${seed}`).toEqual({ tempoScale: 1, timeSignature: r.timeSignature, score: 1 });
          }
        }
      }
    }
  });

  it('a stray long note after the final chord does not decide the metre', () => {
    const p = makePiece({ tempo: 100, time: [4, 4], bars: 12 });
    const input: NoteInput[] = p.notes.map((n) => ({ pitch: n.pitch, onset: n.onset, offset: n.offset, hand: n.hand }));
    const last = Math.max(...input.map((n) => n.onset));
    input.push({ pitch: 46, onset: last + 1.2, offset: last + 2.5, hand: 'L' });
    expect(analyzeRhythm(input, { title: 't' }).timeSignature).toEqual([4, 4]);
  });

  it('captures started and stopped mid-piece keep metre and in-bar positions', () => {
    let ok = 0;
    for (const time of [[4, 4], [3, 4], [6, 8]] as [number, number][]) {
      for (const seed of [1, 2, 3, 4, 5, 6]) {
        const p = makePiece({ tempo: 96, time, bars: 16, seed });
        const r0 = rng(seed * 7);
        const a = 4 + 3 * r0();
        const b = 22 + 3 * r0();
        const keep = p.notes.filter((n) => n.onset >= a && n.onset <= b);
        const r = analyzeRhythm(keep.map((n) => ({ pitch: n.pitch, onset: n.onset - a, offset: Math.min(n.offset, b + 0.2) - a, hand: n.hand })), { title: 't' });
        const barQ = (time[0] * 4) / time[1];
        const inBar = (q: number) => ((q % barQ) + barQ) % barQ;
        if (r.timeSignature.join() === time.join() && r.notes.every((n) => Math.abs(inBar(keep[n.id].beat) - inBar(n.start / TPQ)) < 1e-6)) ok++;
      }
    }
    expect(ok).toBeGreaterThanOrEqual(17);
  });

  it('staccato eighths are written as eighths, never shorter than their beat grid', () => {
    const p = makePiece({ tempo: 120, time: [4, 4], bars: 8 });
    const r = analyzeRhythm(p.notes.map((n) => ({ pitch: n.pitch, onset: n.onset, offset: n.hand === 'L' ? n.onset + 0.06 : n.offset, hand: n.hand })), { title: 't' });
    const lh = r.notes.filter((n) => n.hand === 'L');
    expect(lh.every((n) => n.end - n.start >= TPQ / 4)).toBe(true);
    expect(lh.filter((n) => n.start % TPQ === TPQ / 2).every((n) => n.end - n.start === TPQ / 2)).toBe(true);
  });

  it('notes already sounding when the capture started (onset sigma 1 s) make no pickup', () => {
    const p = makePiece({ tempo: 100, time: [4, 4], bars: 8 });
    const input: NoteInput[] = p.notes.map((n) => ({ pitch: n.pitch, onset: n.onset + 2, offset: n.offset + 2, hand: n.hand, onsetSigma: 0.002 }));
    input.push({ pitch: 95, onset: 0, offset: 0.3, hand: 'R', onsetSigma: 1 }, { pitch: 30, onset: 0, offset: 3.1, hand: 'L', onsetSigma: 1 });
    const r = analyzeRhythm(input, { title: 't' });
    expect(r.pickupTicks).toBe(0);
    expect(r.notes.some((n) => n.pitch === 95)).toBe(false);
    expect(r.notes.find((n) => n.pitch === 30)).toMatchObject({ start: 0, end: 1680 });
    expect(r.warnings.some((w) => w.includes('unknown onset'))).toBe(true);
  });

  it('a sparse, low-confidence intro keeps its chords on the beats', () => {
    const spq = 60 / 150;
    const r0 = rng(9);
    const intro = [-8, -6, -2].flatMap((b) =>
      [56, 61, 66].map((pitch) => ({ pitch, onset: 1 + (b + 8) * spq * 1.03 + 0.01 * r0(), offset: 1 + (b + 9.5) * spq, hand: 'R' as const, confidence: 0.4, onsetSigma: 0.016 })),
    );
    const body = makePiece({ tempo: 150, time: [4, 4], bars: 12, seed: 4 }).notes.map((n) => ({
      pitch: n.pitch,
      onset: 1 + 8 * spq * 1.03 + n.onset + 0.024 * (r0() - 0.5),
      offset: 1 + 8 * spq * 1.03 + n.offset,
      hand: n.hand,
      onsetSigma: 0.002,
    }));
    const r = analyzeRhythm([...intro, ...body], { title: 't' });
    const first = Math.min(...r.notes.filter((n) => n.id >= intro.length).map((n) => n.start));
    const starts = new Set(r.notes.filter((n) => n.id < intro.length).map((n) => (n.start - first) / TPQ));
    expect([...starts]).toEqual([-8, -6, -2]);
  });
});

describe('edge cases', () => {
  it('empty input', () => {
    const r = analyzeRhythm([], { title: 't' });
    expect(r.notes).toEqual([]);
    expect(r.measures).toBe(1);
    expect(r.tempos.length).toBe(1);
  });

  it('one note, a chord, two notes', () => {
    for (const input of [
      [{ pitch: 60, onset: 1, offset: 2 }],
      [60, 64, 67].map((pitch) => ({ pitch, onset: 1, offset: 2 })),
      [
        { pitch: 60, onset: 1, offset: 1.4 },
        { pitch: 62, onset: 1.5, offset: 2 },
      ],
    ]) {
      const r = analyzeRhythm(input, { title: 't' });
      invariants(r, input);
    }
  });

  it('ignores invalid notes and repairs non-positive durations', () => {
    const input = [
      { pitch: 60, onset: Number.NaN, offset: 1 },
      { pitch: 62, onset: 0.5, offset: 0.5 },
      ...makePiece({ tempo: 100, time: [4, 4], bars: 4 }).notes.map((n) => ({ pitch: n.pitch, onset: n.onset + 1, offset: n.offset + 1 })),
    ];
    const r = analyzeRhythm(input, { title: 't' });
    expect(r.notes.length).toBe(input.length - 1);
    expect(r.notes.some((n) => n.id === 0)).toBe(false);
    expect(r.warnings.length).toBeGreaterThan(0);
  });

  it('6000 notes in well under a second', () => {
    const base = makePiece({ tempo: 120, time: [4, 4], bars: 16 }).notes;
    const span = 16 * 2;
    const input: NoteInput[] = [];
    for (let k = 0; input.length < 6000; k++) {
      for (const n of base) input.push({ pitch: n.pitch, hand: n.hand, onset: n.onset + k * span, offset: n.offset + k * span });
    }
    input.length = 6000;
    const t0 = performance.now();
    const r = analyzeRhythm(input, { title: 't' });
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(r.tempos[0].bpm).toBe(120);
  });
});
