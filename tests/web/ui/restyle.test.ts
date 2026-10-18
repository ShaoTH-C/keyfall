import { describe, expect, it } from 'vitest';
import type { Timeline } from '../../../src/web/player/timeline.ts';
import { columns, hardFrom } from '../../../src/web/ui/components/ArrangePanel.tsx';
import { barStep } from '../../../src/web/ui/components/Player.tsx';
import { PlayLink } from '../../../src/web/ui/playlink.ts';
import type { PlayPosition } from '../../../src/web/ui/playlink.ts';

const tl = (secs: number[], duration: number): Timeline => ({
  tempo: [],
  origin: 0,
  notes: [],
  ghosts: [],
  bars: secs.map((sec, i) => ({ number: i + 1, tick: i * 1920, sec })),
  duration,
  longest: 0,
  range: null,
});

describe('arrow keys step by bars', () => {
  const t = tl([0, 3, 6], 9);

  it('goes to the next bar start, and to the end after the last bar', () => {
    expect(barStep(t, 1.2, 1)).toBe(3);
    expect(barStep(t, 3, 1)).toBe(6);
    expect(barStep(t, 7, 1)).toBe(9);
  });

  it('goes back to the start of the bar, or to the previous bar right after a bar line', () => {
    expect(barStep(t, 4.5, -1)).toBe(3);
    expect(barStep(t, 3.1, -1)).toBe(0);
    expect(barStep(t, 0.1, -1)).toBe(0);
  });

  it('falls back to 5 s steps without bars', () => {
    expect(barStep(tl([], 20), 4, 1)).toBe(9);
  });
});

describe('per-bar difficulty strip', () => {
  it('gives every bar a column up to 154 bars, then bins with the hardest bar of the bin', () => {
    expect(columns([0.1, 0.5, 0.2], [])).toEqual([
      { from: 0, to: 0, v: 0.1, flags: [] },
      { from: 1, to: 1, v: 0.5, flags: [] },
      { from: 2, to: 2, v: 0.2, flags: [] },
    ]);
    const many = Array.from({ length: 300 }, (_, i) => (i === 7 ? 0.9 : 0.1));
    const cols = columns(many, []);
    expect(cols).toHaveLength(150);
    expect(cols[3]).toEqual({ from: 6, to: 7, v: 0.9, flags: [] });
  });

  it('carries each flag text once into its column', () => {
    const cols = columns([0.2, 0.3], [
      { code: 'pulse-gap', text: '这小节有一拍两手都休止', bars: [1] },
      { code: 'range', text: '有音超出该级的音域', bars: [1] },
    ]);
    expect(cols[1].flags).toEqual(['这小节有一拍两手都休止', '有音超出该级的音域']);
    expect(cols[0].flags).toEqual([]);
  });

  it('marks the hardest tenth of the bars', () => {
    const bars = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1];
    expect(hardFrom(bars)).toBe(1);
    expect(hardFrom([...bars, 0.95]).toFixed(2)).toBe('0.95');
    expect(hardFrom([0, 0, 0])).toBeGreaterThan(0);
    expect(hardFrom([])).toBe(Infinity);
  });
});

describe('play link', () => {
  it('tells a new listener the last position and skips repeats', () => {
    const link = new PlayLink();
    const seen: (PlayPosition | null)[] = [];
    link.emit({ bar: 2, t: 6.5, playing: true, sounding: [3] });
    const off = link.subscribe((p) => seen.push(p));
    link.emit({ bar: 2, t: 6.5, playing: true, sounding: [3] });
    link.emit({ bar: 2, t: 6.5, playing: true, sounding: [3, 4] });
    link.emit({ bar: 2, t: 6.6, playing: true, sounding: [3, 4] });
    link.emit(null);
    link.emit(null);
    off();
    link.emit({ bar: 3, t: 9, playing: true, sounding: [] });
    expect(seen).toEqual([
      { bar: 2, t: 6.5, playing: true, sounding: [3] },
      { bar: 2, t: 6.5, playing: true, sounding: [3, 4] },
      { bar: 2, t: 6.6, playing: true, sounding: [3, 4] },
      null,
    ]);
  });

  it('counts timeline changes so cached positions are rebuilt', () => {
    const link = new PlayLink();
    expect(link.timelineVersion).toBe(0);
    link.setTimeline({ bars: [{ start: 0, end: 3 }], onset: new Map([[1, 0]]) });
    expect(link.timelineVersion).toBe(1);
    expect(link.timeline?.bars[0].end).toBe(3);
  });
});
