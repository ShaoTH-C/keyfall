import { describe, expect, it } from 'vitest';
import { clusterColours, type ColourNote } from '../../../../src/core/vision/notes/colors.ts';
import { gaussian, isBlack } from './synth.ts';

let seed = 11;
const rand = () => ((seed = (seed * 1103515245 + 12345) >>> 0) % 1000003) / 1000003;
const lab = (L: number, c: number, hue: number): [number, number, number] => {
  const h = (hue * Math.PI) / 180;
  return [L, c * Math.cos(h), c * Math.sin(h)];
};

interface Track {
  hue: number;
  lo: number;
  hi: number;
  L?: number;
  chroma?: number;
  dark?: { dL: number; dHue: number };
}

function notesFrom(tracks: Track[], perTrack = 60, source: 'bar' | 'key' = 'bar'): { notes: ColourNote[]; track: number[] } {
  const notes: ColourNote[] = [];
  const track: number[] = [];
  tracks.forEach((t, ti) => {
    for (let i = 0; i < perTrack; i++) {
      const pitch = t.lo + Math.floor(rand() * (t.hi - t.lo + 1));
      const black = isBlack(pitch);
      const d = black && t.dark ? t.dark : { dL: 0, dHue: 0 };
      const col = lab((t.L ?? 0.8) - d.dL + 0.01 * gaussian(rand), (t.chroma ?? 0.12) + 0.01 * gaussian(rand), t.hue + d.dHue + 6 * gaussian(rand));
      notes.push({ pitch, black, onset: i * 0.25 + ti * 0.01, bar: source === 'bar' ? col : null, key: source === 'key' ? col : null });
      track.push(ti);
    }
  });
  return { notes, track };
}

const LH: Track = { hue: 100, lo: 36, hi: 57 };
const RH: Track = { hue: 250, lo: 60, hi: 88 };

describe('colour clusters', () => {
  it('finds two hands and orders them by pitch', () => {
    const { notes, track } = notesFrom([RH, LH]);
    const r = clusterColours(notes);
    expect(r.scheme).toBe('hands');
    expect(r.clusters.map((c) => c.hand)).toEqual(['L', 'R']);
    notes.forEach((_, i) => expect(r.hand[i]).toBe(track[i] === 1 ? 'L' : 'R'));
    expect(Math.min(...r.handConfidence)).toBeGreaterThan(0.6);
  });

  it('merges darker black-key variants into their track', () => {
    for (const dark of [
      { dL: 0.25, dHue: 10 },
      { dL: 0.25, dHue: 35 },
    ]) {
      const { notes, track } = notesFrom([
        { ...LH, dark },
        { ...RH, dark },
      ]);
      const r = clusterColours(notes);
      expect(r.clusters.length).toBe(2);
      expect(r.scheme).toBe('hands');
      notes.forEach((_, i) => expect(r.hand[i]).toBe(track[i] === 0 ? 'L' : 'R'));
    }
  });

  it('keeps two tracks of one hue apart when they differ in lightness on every key type', () => {
    const { notes, track } = notesFrom([
      { ...LH, hue: 250, L: 0.55 },
      { ...RH, L: 0.85 },
    ]);
    const r = clusterColours(notes);
    expect(r.scheme).toBe('hands');
    notes.forEach((_, i) => expect(r.hand[i]).toBe(track[i] === 0 ? 'L' : 'R'));
  });

  it('detects pitch-class colouring and leaves hands to the score', () => {
    const notes: ColourNote[] = [];
    for (let i = 0; i < 240; i++) {
      const pitch = 36 + Math.floor(rand() * 50);
      notes.push({ pitch, black: isBlack(pitch), onset: i * 0.1, bar: lab(0.75, 0.13, (pitch % 12) * 30 + 4 * gaussian(rand)), key: null });
    }
    const r = clusterColours(notes);
    expect(r.scheme).toBe('pitch');
    expect(r.hand.every((h) => h === null)).toBe(true);
    expect(r.clusters.every((c) => c.hand === null)).toBe(true);
  });

  it('treats colour by key type as pitch colouring', () => {
    const notes: ColourNote[] = [];
    for (let i = 0; i < 200; i++) {
      const pitch = 36 + Math.floor(rand() * 50);
      notes.push({ pitch, black: isBlack(pitch), onset: i * 0.1, bar: lab(0.75, 0.12, isBlack(pitch) ? 30 : 200), key: null });
    }
    expect(clusterColours(notes).scheme).toBe('pitch');
  });

  it('maps three tracks to hands by mean pitch', () => {
    const { notes, track } = notesFrom([
      { hue: 100, lo: 33, hi: 52 },
      { hue: 200, lo: 55, hi: 70 },
      { hue: 320, lo: 72, hi: 92 },
    ]);
    const r = clusterColours(notes);
    expect(r.scheme).toBe('tracks');
    expect(r.clusters.length).toBe(3);
    expect(r.clusters.map((c) => c.hand)).toEqual(['L', 'R', 'R']);
    notes.forEach((_, i) => expect(r.hand[i]).toBe(track[i] === 0 ? 'L' : 'R'));
  });

  it('reports a single colour without hands', () => {
    const { notes } = notesFrom([{ ...LH, lo: 36, hi: 90 }], 120);
    const r = clusterColours(notes);
    expect(r.scheme).toBe('single');
    expect(r.clusters.length).toBe(1);
    expect(r.hand.every((h) => h === null)).toBe(true);
  });

  it('handles an achromatic hand', () => {
    const { notes, track } = notesFrom([{ ...LH, chroma: 0.005, L: 0.9 }, RH]);
    const r = clusterColours(notes);
    expect(r.scheme).toBe('hands');
    notes.forEach((_, i) => expect(r.hand[i]).toBe(track[i] === 0 ? 'L' : 'R'));
  });

  it('maps notes that only have key colours onto the bar clusters', () => {
    const bars = notesFrom([LH, RH]);
    const keysOnly = notesFrom([{ ...LH, hue: 85 }, { ...RH, hue: 265 }], 15, 'key');
    const both = bars.notes.slice(0, 40).map((n, i) => ({ ...n, key: lab(0.7, 0.1, (bars.track[i] === 0 ? 85 : 265) + 5 * gaussian(rand)) }));
    const notes = [...both, ...bars.notes.slice(40), ...keysOnly.notes];
    const r = clusterColours(notes);
    expect(r.scheme).toBe('hands');
    const off = both.length + bars.notes.length - 40;
    keysOnly.notes.forEach((_, i) => expect(r.hand[off + i]).toBe(keysOnly.track[i] === 0 ? 'L' : 'R'));
  });

  it('takes hands from lit keys when bar cores are whitened', () => {
    const { notes, track } = notesFrom([LH, RH], 60, 'key');
    const whitened = notes.map((n) => ({ ...n, bar: lab(0.98 + 0.01 * gaussian(rand), 0.02 + 0.01 * rand(), 360 * rand()) }));
    const r = clusterColours(whitened);
    expect(r.scheme).toBe('hands');
    whitened.forEach((_, i) => expect(r.hand[i]).toBe(track[i] === 0 ? 'L' : 'R'));
  });

  it('takes hands from the bars when every lit key shows the same highlight', () => {
    const { notes, track } = notesFrom([LH, RH]);
    const highlight = notes.map((n) => ({ ...n, key: lab(0.7, 0.15, 40 + 4 * gaussian(rand)) }));
    const r = clusterColours(highlight);
    expect(r.scheme).toBe('hands');
    highlight.forEach((_, i) => expect(r.hand[i]).toBe(track[i] === 0 ? 'L' : 'R'));
  });

  it('gives notes without colour a hand from their neighbours, at low confidence', () => {
    const { notes } = notesFrom([LH, RH]);
    const blank: ColourNote = { pitch: 40, black: false, onset: 3, bar: null, key: null };
    const r = clusterColours([...notes, blank]);
    expect(r.hand[notes.length]).toBe('L');
    expect(r.cluster[notes.length]).toBe(-1);
    expect(r.handConfidence[notes.length]).toBeLessThan(0.35);
  });
});
