import { describe, expect, it } from 'vitest';
import type { NoteInput } from '../../../../src/core/contracts.ts';
import { snapDurations } from '../../../../src/core/notation/rhythm/durations.ts';
import { continuousGrid, repairGrid, segmentFit, tvFit } from '../../../../src/core/notation/rhythm/fit.ts';
import { cover, posAt, timeAt, uniformGrid } from '../../../../src/core/notation/rhythm/grid.ts';
import { bars, beatFeatures, latticeBase, onsetView } from '../../../../src/core/notation/rhythm/meter.ts';
import type { Grouping, NoteView } from '../../../../src/core/notation/rhythm/meter.ts';
import { clusterOnsets, prepare } from '../../../../src/core/notation/rhythm/prep.ts';
import { primePrior, quantize } from '../../../../src/core/notation/rhythm/quantize.ts';
import type { QuantSpec } from '../../../../src/core/notation/rhythm/quantize.ts';
import { ellisBeats, inducePulse, localPeriod, onsetAutocorrelation, refineLag } from '../../../../src/core/notation/rhythm/tempo.ts';

const SPEC: QuantSpec = { subdivs: [1, 2, 3, 4, 6], beatPrior: primePrior(1.5), depthWeight: 1, switchCost: 1 };

describe('quantize', () => {
  const dur = () => 0.5;
  it('picks sixteenths over triplets when the half-beat is present', () => {
    const x = [0, 0.25, 0.5, 0.75].map((p) => 3 + p + 0.01);
    const r = quantize(x, x.map(() => 0.005), dur, SPEC, 12);
    expect(Array.from(r.u)).toEqual([36, 39, 42, 45]);
    expect(r.sub.get(3)).toBe(4);
  });

  it('picks triplets for three equal onsets in a beat', () => {
    const x = [0, 1 / 3, 2 / 3].map((p) => 1 + p - 0.008);
    const r = quantize(x, x.map(() => 0.005), dur, SPEC, 12);
    expect(Array.from(r.u)).toEqual([12, 16, 20]);
  });

  it('an onset just before a beat belongs to that beat', () => {
    const r = quantize([1.98], [0.005], dur, SPEC, 12);
    expect(r.u[0]).toBe(24);
  });

  it('under jitter a tuplet needs two onsets on its own slots; one pulled from a plain slot does not count', () => {
    const noisy: QuantSpec = { ...SPEC, support: { base: [1, 2, 4], min: 2 } };
    const sub = (phases: number[]) => {
      const x = phases.map((p) => 1 + p);
      return quantize(x, x.map(() => 0.015), () => 0.75, noisy, 12).sub.get(1);
    };
    expect(sub([0, 1 / 3 + 0.01, 0.5])).not.toBe(3);
    expect(sub([0, 1 / 3 + 0.01, 0.5])).not.toBe(6);
    expect(sub([0, 1 / 3 - 0.01, 2 / 3 + 0.01])).toBe(3);
    expect(quantize([1, 1 + 1 / 3, 1.5], [0.015, 0.015, 0.015], () => 0.75, SPEC, 12).sub.get(1)).toBe(6);
  });

  it('a glitch far past sigma still goes to its nearest slot', () => {
    const pulse: QuantSpec = { subdivs: [1, 2, 3, 4, 6, 8], beatPrior: primePrior(1.5), depthWeight: 2, switchCost: 1 };
    const x = [46, 47.452, 47.557, 48, 49];
    const r = quantize(x, x.map(() => 0.002), () => 0.357, pulse, 48);
    expect(Array.from(r.u).map((v) => v / 48)).toEqual([46, 47.5, 47.5, 48, 49]);
  });
});

describe('prepare / clusterOnsets', () => {
  it('merges onsets within three combined sigmas, not a fixed window', () => {
    const notes = prepare([
      { pitch: 60, onset: 1.0, offset: 1.5, onsetSigma: 0.002 },
      { pitch: 64, onset: 1.006, offset: 1.5, onsetSigma: 0.002 },
      { pitch: 67, onset: 1.02, offset: 1.5, onsetSigma: 0.002 },
    ]).notes;
    expect(clusterOnsets(notes, 0, 0.05).length).toBe(2);
    const loose = prepare(notes.map((n) => ({ pitch: n.pitch, onset: n.on, offset: n.off, onsetSigma: 0.01 }))).notes;
    expect(clusterOnsets(loose, 0, 0.05).length).toBe(1);
  });

  it('splits streams by pitch when there are no hands', () => {
    const p = prepare([
      { pitch: 40, onset: 0, offset: 1 },
      { pitch: 45, onset: 1, offset: 2 },
      { pitch: 72, onset: 0, offset: 1 },
      { pitch: 76, onset: 1, offset: 2 },
    ]);
    expect(p.notes.filter((n) => n.upper).map((n) => n.pitch).sort()).toEqual([72, 76]);
  });
});

describe('tempo induction and DP beats', () => {
  const train = (period: number, n: number, offbeats = false) => {
    const t: number[] = [];
    for (let i = 0; i < n; i++) {
      t.push(0.3 + i * period);
      if (offbeats) t.push(0.3 + (i + 0.5) * period);
    }
    return clusterOnsets(prepare(t.sort((a, b) => a - b).map((x) => ({ pitch: 60, onset: x, offset: x + 0.1 }))).notes, 0, 0.05);
  };

  it('finds the pulse of a regular train', () => {
    const ev = train(0.5, 40);
    const ac = onsetAutocorrelation(ev, 0.008);
    expect(refineLag(ac, inducePulse(ac)[0].period)).toBeCloseTo(0.5, 3);
  });

  it('DP beats sit on the onsets and follow a local period', () => {
    const ev = train(0.4, 40, true);
    const p = localPeriod(ev, 0.4, 0.008);
    expect(p(5)).toBeCloseTo(0.4, 2);
    const beats = ellisBeats(ev, p, 400, 0.01);
    const on = beats.filter((b) => ev.some((e) => Math.abs(e.t - b) < 0.006));
    expect(on.length).toBeGreaterThanOrEqual(38);
  });

  it('the beat path keeps a weak, sparse intro instead of restarting after it', () => {
    const intro = [0.3, 1.1, 2.7].map((t) => ({ pitch: 60, onset: t, offset: t + 0.3, confidence: 0.1 }));
    const body: NoteInput[] = [];
    for (let k = 0, t = 3.04; k < 40; k++, t += k % 4 === 1 ? 0.34 : 0.42) body.push({ pitch: 48, onset: t, offset: t + 0.2 });
    const ev = clusterOnsets(prepare([...intro, ...body]).notes, 0, 0.05);
    const beats = ellisBeats(ev, () => 0.4, 400, 0.01);
    expect(beats[0]).toBeLessThan(0.3);
  });
});

describe('time maps', () => {
  const q: number[] = [];
  const t: number[] = [];
  for (let k = 0; k < 40; k++) {
    q.push(k);
    t.push(k < 20 ? k * 0.5 : 10 + (k - 20) * 0.4);
  }
  const w = q.map(() => 1);

  it('segmentFit puts the change point at the tempo step; continuousGrid has no jump', () => {
    const segs = segmentFit(q, t, w, 40, 0.002, 4);
    expect(segs.map((s) => s.from)).toEqual([0, 20]);
    const g = continuousGrid(segs, q, t, w, 40);
    expect(g[20]).toBeCloseTo(10, 6);
    expect(segs[1].p).toBeCloseTo(0.4, 6);
  });

  it('tvFit keeps a single kink instead of smoothing it away', () => {
    const g = tvFit(q, t, w, uniformGrid(0, 0.45, 40), 0.002 ** 2 / (0.03 * 0.45), 0.001, 10);
    expect(g[10]).toBeCloseTo(5, 2);
    expect(g[30]).toBeCloseTo(14, 2);
  });

  it('grid helpers invert each other and extrapolate', () => {
    const g = uniformGrid(1, 0.5, 4);
    expect(posAt(g, timeAt(g, 2.25))).toBeCloseTo(2.25, 9);
    expect(timeAt(g, -1)).toBeCloseTo(0.5, 9);
    const c = cover(g, 0, 4);
    expect(c.shift).toBe(2);
    expect(c.grid[0]).toBeCloseTo(0, 9);
  });

  it('repairGrid drops one knot of a doubled pulse and fills a skipped one', () => {
    const fix = (g: number[]) => Array.from(repairGrid(Float64Array.from(g)) ?? []);
    expect(fix([0, 1, 2, 2.5, 3, 4, 5, 6, 7, 8, 9])).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(fix([0, 1, 2, 3, 5, 6, 7, 8, 9, 10])).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(repairGrid(Float64Array.from([0, 1, 2, 3, 3.45, 5, 6, 7, 8, 9]))).toBeNull();
  });
});

describe('latticeBase / snapDurations', () => {
  it('latticeBase returns the residue holding most onsets', () => {
    expect(latticeBase([48, 144, 240, 96, 336], 96)).toBe(48);
  });

  it('legato notes end at the next onset of their stream; detached ones snap to the grid', () => {
    const r = snapDurations(
      { start: [0, 960, 1920, 0], end: [870, 1800, 2400, 3840], upper: [true, true, true, false], pitch: [72, 74, 76, 48] },
      960,
      (pos) => Math.round(pos / 240) * 240,
      () => 120,
    );
    expect(Array.from(r.end)).toEqual([960, 1920, 2400, 3840]);
  });

  it('unify: notes of a stream that start together end together unless something starts before', () => {
    const snap = (pos: number) => Math.round(pos / 240) * 240;
    const chord = { start: [0, 0, 0, 960], end: [230, 470, 470, 1900], upper: [true, true, true, true], pitch: [72, 67, 64, 74] };
    expect(Array.from(snapDurations(chord, 960, snap, () => 240).end)).toEqual([240, 480, 480, 1920]);
    expect(Array.from(snapDurations(chord, 960, snap, () => 240, true).end)).toEqual([480, 480, 480, 1920]);
    const inner = { start: [...chord.start, 240], end: [...chord.end, 470], upper: [...chord.upper, true], pitch: [...chord.pitch, 76] };
    expect(Array.from(snapDurations(inner, 960, snap, () => 240, true).end).slice(0, 3)).toEqual([240, 480, 480]);
  });

  it('a note never overlaps the next onset of its own pitch', () => {
    const r = snapDurations({ start: [0, 480], end: [900, 900], upper: [true, false], pitch: [60, 60] }, 960, (pos) => Math.round(pos / 240) * 240, () => 120);
    expect(r.end[0]).toBe(480);
  });
});

describe('bar ending evidence', () => {
  interface Extra {
    start: number;
    dur: number;
    pitch: number;
    upper: boolean;
    trusted?: boolean;
  }
  function vamp(nBars: number, extra: Extra[]): NoteView {
    const n = { start: [] as number[], end: [] as number[], pitch: [] as number[], upper: [] as boolean[], value: [] as number[], trusted: [] as boolean[] };
    const add = (e: Extra) => {
      n.start.push(e.start);
      n.end.push(e.start + e.dur);
      n.pitch.push(e.pitch);
      n.upper.push(e.upper);
      n.value.push(e.dur);
      n.trusted.push(e.trusted ?? true);
    };
    for (let b = 0; b < nBars; b++) {
      for (const k of [0, 2]) add({ start: (4 * b + k) * 48, dur: 96, pitch: 36, upper: false });
      for (const k of [1, 3]) for (const pitch of [52, 55]) add({ start: (4 * b + k) * 48, dur: 48, pitch, upper: false });
      for (let k = 0; k < 4; k++) add({ start: (4 * b + k) * 48, dur: 48, pitch: [72, 76, 79, 76][k], upper: true });
    }
    for (const e of extra) add(e);
    return n;
  }
  const g: Grouping = { quarter: 48, beat: 48, phase: 0, compound: false, score: 0 };
  const chord = (late: number): Extra[] => [36, 48, 64, 67, 72].map((pitch) => ({ start: 32 * 48 + late, dur: 16 * 48 - late, pitch, upper: pitch >= 60 }));

  it('the final chord, played late, votes for its nearest beat; a stray detection after it does not vote', () => {
    const stray: Extra = { start: (32 + 18) * 48, dur: 54, pitch: 56, upper: true, trusted: false };
    const nv = vamp(8, [...chord(6), stray]);
    const f = beatFeatures(48, 0, nv);
    expect(f.finalBeat).toBe(32);
    const b = bars(g, f, onsetView(nv), [2, 3, 4]);
    expect(b[0].beatsPerBar).toBe(4);
    expect(b[0].downbeat).toBe(0);
    expect(b[0].parts.ends).toBe(2);
    expect(b.find((x) => x.beatsPerBar === 2)?.parts.ends).toBe(2);
  });

  it('a held note with the melody going on is not the final chord: nothing is found and the last onsets vote as before', () => {
    const nv = vamp(8, []);
    const f = beatFeatures(48, 0, nv);
    expect(f.finalBeat).toBeNaN();
    const b = bars(g, f, onsetView(nv), [2, 3, 4]);
    expect(b[0].beatsPerBar).toBe(4);
    expect(b[0].parts.ends).toBe(-0.5);
  });

  it('a trusted note of another pitch after the final chord leaves the decision to the old tail vote; its own repeat does not', () => {
    const late: Extra = { start: (32 + 18) * 48, dur: 54, pitch: 56, upper: true };
    expect(beatFeatures(48, 0, vamp(8, [...chord(6), late])).finalBeat).toBeNaN();
    const repeat: Extra = { start: (32 + 2) * 48, dur: 48, pitch: 72, upper: true };
    expect(beatFeatures(48, 0, vamp(8, [...chord(6), repeat])).finalBeat).toBe(32);
  });
});
