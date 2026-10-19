import { describe, expect, it } from 'vitest';
import { TPQ } from '../../../../src/core/contracts.ts';
import type { NoteInput } from '../../../../src/core/contracts.ts';
import { analyzeRhythm } from '../../../../src/core/notation/rhythm/index.ts';
import { degrade, rng } from './degrade.ts';
import { makePiece } from './fixtures.ts';
import type { PieceSpec } from './fixtures.ts';
import { scoreResult } from './score.ts';

function playback(spec: PieceSpec, jitterMs = 15) {
  const piece = makePiece(spec);
  const deg = degrade(piece, { seed: spec.seed ?? 3, jitterMs, gate: [0.85, 1] });
  const input: NoteInput[] = deg.input.map((n) => ({ ...n, onsetSigma: 0.002 }));
  return { piece, deg: { ...deg, input }, input };
}

const SIXTEENTH = TPQ / 4;
const ternary = (t: number) => t % (TPQ / 3) === 0 && t % SIXTEENTH !== 0;

describe('steady tempo with humanised timing', () => {
  it('locks to the grid at the written level: quarter = 80, 4/4, steady, every onset a sixteenth', () => {
    for (const seed of [1, 2, 3]) {
      const { piece, deg, input } = playback({ tempo: 80, time: [4, 4], bars: 16, seed });
      const r = analyzeRhythm(input, { title: 't' });
      const s = scoreResult(piece, deg, r, 0);
      expect(r.tempos[0].bpm).toBe(80);
      expect(r.timeSignature).toEqual([4, 4]);
      expect(r.regime).toBe('quantised');
      expect(s.pos).toBe(1);
      expect(r.notes.every((n) => n.start % SIXTEENTH === 0)).toBe(true);
    }
  });

  it('a fast piece with sixteenths is not halved', () => {
    for (const seed of [1, 2, 3]) {
      const { piece, deg, input } = playback({ tempo: 150, time: [4, 4], bars: 16, seed });
      const r = analyzeRhythm(input, { title: 't' });
      expect(r.tempos[0].bpm).toBe(150);
      expect(scoreResult(piece, deg, r, 0).pos).toBeGreaterThanOrEqual(0.99);
    }
  });

  it('one stray onset near a triplet position does not make a tuplet', () => {
    for (const seed of [1, 2]) {
      const { piece, input } = playback({ tempo: 80, time: [4, 4], bars: 16, seed });
      const r0 = rng(seed + 50);
      const t0 = piece.notes[0].onset;
      for (let k = 0; k < 12; k++) {
        const t = t0 + (8 + Math.floor(r0() * 40) + 1 / 3) * 0.75 + 0.01 * (r0() - 0.5);
        input.push({ pitch: 90, onset: t, offset: t + 0.1, hand: 'R', onsetSigma: 0.002 });
      }
      expect(analyzeRhythm(input, { title: 't' }).notes.filter((n) => ternary(n.start))).toEqual([]);
    }
  });

  it('quarters played three-quarters long are quarters, not dotted eighths and sixteenth rests', () => {
    const { piece, input } = playback({ tempo: 80, time: [4, 4], bars: 16, seed: 6, gate: 1 });
    const quarters = input.filter((_, i) => piece.notes[i].dur === 1 && piece.notes[i].hand === 'R');
    expect(quarters.length).toBeGreaterThan(10);
    for (const n of quarters) n.offset = n.onset + 0.75 * 0.75;
    const r = analyzeRhythm(input, { title: 't' });
    const ids = new Set(quarters.map((n) => input.indexOf(n)));
    const written = r.notes.filter((n) => ids.has(n.id) && n.end - n.start !== TPQ);
    expect(written.length).toBeLessThanOrEqual(0.05 * quarters.length);
  });

  it('a late, rolled final chord is one chord on its downbeat; a stray detection after it is left out', () => {
    const { piece, input } = playback({ tempo: 80, time: [4, 4], bars: 16, seed: 4 });
    const lastBeat = Math.max(...piece.notes.map((n) => n.beat));
    const final = input.filter((_, i) => Math.abs(piece.notes[i].beat - lastBeat) < 1e-9);
    expect(final.length).toBeGreaterThanOrEqual(4);
    final.forEach((n, k) => {
      n.onset += 0.05 + 0.04 * k;
      n.offset = n.onset + 6;
    });
    const end = Math.max(...input.map((n) => n.offset));
    input.push({ pitch: 56, onset: end + 3, offset: end + 3.8, hand: 'L', onsetSigma: 0.006, confidence: 0.77 });
    const r = analyzeRhythm(input, { title: 't' });
    const bar = 4 * TPQ;
    const ids = new Set(final.map((n) => input.indexOf(n)));
    const chord = r.notes.filter((n) => ids.has(n.id));
    expect(new Set(chord.map((n) => n.start)).size).toBe(1);
    expect(chord[0].start % bar).toBe(0);
    expect(chord.every((n) => n.end === chord[0].end && n.end % bar === 0)).toBe(true);
    expect(r.notes.some((n) => n.id === input.length - 1)).toBe(false);
    expect(r.measures).toBe(Math.max(...r.notes.map((n) => n.end)) / bar);
  });

  it('a late final chord votes for its beat; a stray detection after it, on a half-bar downbeat, does not flip 4/4 to 2/4', () => {
    for (const seed of [1, 2, 3, 4]) {
      const { piece, input } = playback({ tempo: 80, time: [4, 4], bars: 16, seed });
      const r0 = rng(400 + seed);
      for (let bar = 0; bar < 15; bar++) {
        const on = (4 * bar + 2) * 0.75 + 0.02 * (r0() - 0.5);
        input.push({ pitch: [36, 31, 33, 29][bar % 4], onset: on, offset: on + 0.7, hand: 'L', onsetSigma: 0.002 });
      }
      const last = piece.notes[piece.notes.length - 1].onset;
      for (const n of input) if (Math.abs(n.onset - last) < 0.05) n.onset += 0.1;
      const stray = last + 18 * 0.75 + 0.02;
      input.push({ pitch: 56, onset: stray, offset: stray + 0.8, hand: 'R', onsetSigma: 0.006, confidence: 0.77 });
      const r = analyzeRhythm(input, { title: 't' });
      expect(r.timeSignature, `seed ${seed}`).toEqual([4, 4]);
      expect(r.tempos[0].bpm).toBe(80);
      expect(r.pickupTicks).toBe(0);
    }
  });

  it('a final chord held past its bar by the closing ritardando lasts one bar, whatever the gate and its longest member', () => {
    for (const seed of [1, 2, 3]) {
      const piece = makePiece({ tempo: 80, time: [4, 4], bars: 16, seed });
      const input: NoteInput[] = degrade(piece, { seed, jitterMs: 15, gate: [0.7, 0.8] }).input.map((n) => ({ ...n, onsetSigma: 0.002 }));
      const lastBeat = Math.max(...piece.notes.map((n) => n.beat));
      const final = input.filter((_, i) => Math.abs(piece.notes[i].beat - lastBeat) < 1e-9).sort((a, b) => a.pitch - b.pitch);
      expect(final.length).toBeGreaterThanOrEqual(3);
      final.forEach((n, k) => (n.offset = n.onset + 3 * (k === 0 ? 1.7 : 1.2 + 0.05 * k)));
      const r = analyzeRhythm(input, { title: 't' });
      const ids = new Set(final.map((n) => input.indexOf(n)));
      const chord = r.notes.filter((n) => ids.has(n.id));
      expect(chord.every((n) => n.end - n.start === 4 * TPQ)).toBe(true);
    }
  });

  it('two stray onsets on sextuplet slots do not make a lone sextuplet beat; a sextuplet run does', () => {
    for (const seed of [1, 2]) {
      const { piece, input } = playback({ tempo: 80, time: [4, 4], bars: 16, seed });
      const r0 = rng(seed + 70);
      const t0 = piece.notes[0].onset;
      const used = new Set<number>();
      for (let k = 0; k < 10; k++) {
        const b = 8 + Math.floor(r0() * 40) * 1;
        if (used.has(b) || used.has(b - 1) || used.has(b + 1)) continue;
        used.add(b);
        for (const [ph, pitch] of [[1 / 6, 91], [2 / 3, 93]] as const) {
          const t = t0 + (b + ph) * 0.75 + 0.008 * (r0() - 0.5);
          input.push({ pitch, onset: t, offset: t + 0.08, hand: 'R', onsetSigma: 0.002 });
        }
      }
      expect(analyzeRhythm(input, { title: 't' }).notes.filter((n) => ternary(n.start))).toEqual([]);
    }
    const { piece, input } = playback({ tempo: 80, time: [4, 4], bars: 16, seed: 3 });
    const t0 = piece.notes[0].onset;
    for (const b of [20, 21, 36, 37]) for (let k = 0; k < 6; k++) {
      const t = t0 + (b + k / 6) * 0.75;
      input.push({ pitch: 84 + k, onset: t, offset: t + 0.1, hand: 'R', onsetSigma: 0.002 });
    }
    const runs = analyzeRhythm(input, { title: 't' }).notes.filter((n) => n.pitch >= 84 && n.pitch <= 89 && n.start % (TPQ / 6) === 0 && n.start % SIXTEENTH !== 0);
    expect(runs.length).toBe(4 * 4);
  });

  it('triplets played as triplets stay triplets', () => {
    for (const seed of [1, 2]) {
      const { piece, deg, input } = playback({ tempo: 80, time: [4, 4], bars: 16, seed, triplets: true });
      const r = analyzeRhythm(input, { title: 't' });
      const want = piece.notes.filter((n) => ternary(Math.round(n.beat * TPQ))).length;
      expect(want).toBeGreaterThan(10);
      expect(r.notes.filter((n) => ternary(n.start)).length).toBe(want);
      expect(scoreResult(piece, deg, r, 0).pos).toBe(1);
    }
  });

  it('a held note split off the grid with no gap is one note again; touching re-strikes on the grid stay', () => {
    const { input } = playback({ tempo: 80, time: [4, 4], bars: 16, seed: 2 });
    const r0 = rng(91);
    const split: NoteInput[] = [];
    for (const n of input) {
      if (n.offset - n.onset > 0.6 && r0() < 0.7) {
        const cut = n.onset + 0.15 + r0() * (n.offset - n.onset - 0.3);
        split.push({ ...n, offset: cut }, { ...n, onset: cut });
      } else split.push(n);
    }
    const joined = analyzeRhythm(split, { title: 't' });
    expect(joined.notes.length).toBe(input.length);
    expect(joined.tempos[0].bpm).toBe(80);

    const touching = input.map((n) => ({ ...n }));
    const byPitch = new Map<number, NoteInput[]>();
    for (const n of touching) byPitch.set(n.pitch, [...(byPitch.get(n.pitch) ?? []), n]);
    let pairs = 0;
    for (const l of byPitch.values()) {
      l.sort((a, b) => a.onset - b.onset);
      for (let i = 1; i < l.length; i++) {
        if (l[i].onset - l[i - 1].offset < 0.1) {
          l[i - 1].offset = l[i].onset;
          pairs++;
        }
      }
    }
    expect(pairs).toBeGreaterThan(20);
    const kept = analyzeRhythm(touching, { title: 't' });
    expect(kept.notes.length).toBe(touching.length);
    expect(kept.warnings.some((w) => w.includes('joined'))).toBe(false);
  });

  it('touching re-strikes survive heavy-tailed, hand-biased jitter among many off-grid splits', () => {
    // hand offsets and jitter as on the real video
    const gauss = (r: () => number) => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
    for (const seed of [1, 2, 3, 4]) {
      const piece = makePiece({ tempo: 80, time: [4, 4], bars: 24, seed });
      const r0 = rng(100 + seed);
      const input: NoteInput[] = piece.notes.map((n) => {
        const on = n.onset + (n.hand === 'L' ? -0.006 : 0.008) + (r0() < 0.2 ? 0.018 : 0.008) * gauss(r0);
        return { pitch: n.pitch, onset: on, offset: on + (n.offset - n.onset) * (0.85 + 0.15 * r0()), hand: n.hand, onsetSigma: 0.002 };
      });
      const byPitch = new Map<number, number[]>();
      input.forEach((n, i) => byPitch.set(n.pitch, [...(byPitch.get(n.pitch) ?? []), i]));
      const touching: number[] = [];
      for (const l of byPitch.values()) {
        l.sort((a, b) => input[a].onset - input[b].onset);
        for (let k = 1; k < l.length; k++) {
          const n = input[l[k]];
          if (n.onset - input[l[k - 1]].offset >= 0.15) continue;
          if (r0() < 0.33) {
            n.onset += 0.0333 * r0() - 0.0167;
            n.onsetSigma = 0.0167;
          }
          input[l[k - 1]].offset = n.onset;
          touching.push(l[k]);
        }
      }
      const rs = rng(200 + seed);
      const split: NoteInput[] = input.map((n) => ({ ...n }));
      const pieces: number[] = [];
      input.forEach((n, i) => {
        if (n.offset - n.onset <= 0.7 || rs() >= 0.9) return;
        const cut = n.onset + 0.2 + rs() * (n.offset - n.onset - 0.4);
        split[i].offset = cut;
        pieces.push(split.length);
        split.push({ ...n, onset: cut });
      });
      const ids = new Set(analyzeRhythm(split, { title: 't' }).notes.map((n) => n.id));
      expect(touching.filter((i) => ids.has(i)).length).toBeGreaterThanOrEqual(0.9 * touching.length);
      expect(pieces.filter((i) => !ids.has(i)).length).toBeGreaterThanOrEqual(0.7 * pieces.length);
    }
  });

  it('humanised, frame-floored legato re-strikes are all junctions and all real: they are not joined', () => {
    const gauss = (r: () => number) => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
    for (const [seed, tempo] of [[5, 120], [6, 100], [6, 120], [2, 100]]) {
      const piece = makePiece({ tempo, time: [4, 4], bars: 24, seed, gate: 1 });
      const r0 = rng(300 + seed);
      const frame = 1 / 30;
      const phase = r0() * frame;
      const floor = (t: number) => Math.ceil((t - phase) / frame) * frame + phase;
      const input: NoteInput[] = piece.notes.map((n) => {
        const on = floor(n.onset + 0.02 * gauss(r0));
        return { pitch: n.pitch, onset: on, offset: floor(on + (n.offset - n.onset) * (0.85 + 0.15 * r0())), hand: n.hand };
      });
      const byPitch = new Map<number, number[]>();
      input.forEach((n, i) => byPitch.set(n.pitch, [...(byPitch.get(n.pitch) ?? []), i]));
      let touching = 0;
      for (const l of byPitch.values()) {
        l.sort((a, b) => input[a].onset - input[b].onset);
        for (let k = 1; k < l.length; k++) {
          if (input[l[k]].onset - input[l[k - 1]].offset >= 0.15) continue;
          input[l[k - 1]].offset = input[l[k]].onset;
          touching++;
        }
      }
      expect(touching).toBeGreaterThan(90);
      expect(input.length - analyzeRhythm(input, { title: 't' }).notes.length).toBeLessThanOrEqual(0.03 * touching);
    }
  });

  it('a hand with no tuplet of its own keeps the plain grid under the other hand\'s sextuplets', () => {
    const r0 = rng(5);
    const g = () => 0.012 * (r0() - 0.5);
    const input: NoteInput[] = [];
    for (let beat = 0; beat < 32; beat++) {
      const t = 1 + beat * 0.75;
      const six = beat % 4 === 2;
      for (let k = 0; k < (six ? 6 : 2); k++) input.push({ pitch: 72 + k, onset: t + (k * 0.75) / (six ? 6 : 2) + g(), offset: t + ((k + 0.9) * 0.75) / (six ? 6 : 2), hand: 'R', onsetSigma: 0.002 });
      for (const k of [0, 2, 3]) input.push({ pitch: 40 + k, onset: t + k * 0.1875 + g(), offset: t + (k + 0.9) * 0.1875, hand: 'L', onsetSigma: 0.002 });
    }
    const r = analyzeRhythm(input, { title: 't' });
    const left = r.notes.filter((n) => n.hand === 'L');
    expect(left.every((n) => n.start % SIXTEENTH === 0 && n.end % SIXTEENTH === 0)).toBe(true);
    expect(r.notes.filter((n) => n.hand === 'R' && n.start % (TPQ / 6) === 0 && n.start % SIXTEENTH !== 0).length).toBeGreaterThanOrEqual(8 * 3);
  });

  it('a scale too fast for the beat grid, 16th triplets then 32nds, keeps every step on its own slot', () => {
    const r0 = rng(8);
    const g = () => 0.008 * (r0() - 0.5);
    const phases = [0, 1 / 6, 1 / 3, 1 / 2, 5 / 8, 3 / 4, 7 / 8];
    const scale = [66, 68, 69, 71, 73, 74, 76];
    const input: NoteInput[] = [];
    const runs: number[][] = [];
    for (let beat = 0; beat < 32; beat++) {
      const t = 1 + beat * 0.75;
      if (beat % 8 === 5) {
        runs.push(phases.map((ph, k) => input.push({ pitch: scale[k], onset: t + ph * 0.75 + g(), offset: t + ph * 0.75 + 0.08, hand: 'R', onsetSigma: 0.002 }) - 1));
      } else input.push({ pitch: 78 + (beat % 3), onset: t + g(), offset: t + 0.7, hand: 'R', onsetSigma: 0.002 });
      for (const k of [0, 1]) input.push({ pitch: 42 + k, onset: t + k * 0.375 + g(), offset: t + (k + 0.9) * 0.375, hand: 'L', onsetSigma: 0.002 });
    }
    const r = analyzeRhythm(input, { title: 't' });
    const start = new Map(r.notes.map((n) => [n.id, n.start]));
    for (const ids of runs) {
      const s = ids.map((id) => start.get(id)!);
      expect(s[0] % TPQ).toBe(0);
      expect(s.map((x) => x - s[0])).toEqual(phases.map((ph) => ph * TPQ));
    }
  });
});
