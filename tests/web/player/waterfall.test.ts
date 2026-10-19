import { describe, expect, it } from 'vitest';
import { keyAt, pianoLayout } from '../../../src/web/player/keyboard.ts';
import type { PlayNote, Timeline } from '../../../src/web/player/timeline.ts';
import type { Palette } from '../../../src/web/player/waterfall.ts';
import { darken, drawWaterfall, keyboardHeight, litKeys, noteY } from '../../../src/web/player/waterfall.ts';

const PAL: Palette = {
  bg: 'bg',
  lane: 'lane',
  grid: 'grid',
  bar: 'bar',
  barText: 'barText',
  chip: 'chip',
  keyWhite: 'keyWhite',
  keyBlack: 'keyBlack',
  keyLine: 'keyLine',
  keyText: 'keyText',
  felt: 'felt',
  rh: 'rh',
  rhDark: 'rhDark',
  lh: 'lh',
  lhDark: 'lhDark',
  ghost: 'ghost',
  edge: 'edge',
};

interface Call {
  op: string;
  args: number[];
  fill: string;
}

function recorder() {
  const calls: Call[] = [];
  let path: number[] = [];
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    fillRect(...a: number[]) {
      calls.push({ op: 'fillRect', args: a, fill: ctx.fillStyle });
    },
    beginPath() {
      path = [];
    },
    roundRect(...a: number[]) {
      path = a;
    },
    rect(...a: number[]) {
      path = a;
    },
    fill() {
      calls.push({ op: 'bar', args: path, fill: ctx.fillStyle });
    },
    stroke() {},
    save() {},
    restore() {},
    clip() {},
    fillText(text: string, ...a: number[]) {
      calls.push({ op: 'text:' + text, args: a, fill: ctx.fillStyle });
    },
    measureText(text: string) {
      return { width: 6 * text.length };
    },
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

const byStart = (a: PlayNote, b: PlayNote) => a.start - b.start || a.pitch - b.pitch;
const noteBars = (calls: Call[]) => calls.filter((c) => c.op === 'bar' && c.fill !== 'chip');
const barLabels = (calls: Call[]) => calls.filter((c) => c.op.startsWith('text:') && c.fill === 'barText').map((c) => ({ n: c.op.slice(5), y: c.args[1] }));

function timeline(notes: PlayNote[], ghosts: PlayNote[] = [], bars = [0, 2, 4, 6, 8]): Timeline {
  return {
    tempo: [{ tick: 0, sec: 0, spt: 1 / 1920 }],
    origin: 0,
    notes: [...notes].sort(byStart),
    ghosts: [...ghosts].sort(byStart),
    bars: bars.map((sec, i) => ({ number: i + 1, tick: sec * 1920, sec })),
    duration: 10,
    longest: Math.max(0, ...[...notes, ...ghosts].map((n) => n.end - n.start)),
    range: [48, 84],
  };
}

const n = (pitch: number, start: number, end: number, staff: 1 | 2 = 1): PlayNote => ({ id: pitch * 100 + start, pitch, start, end, velocity: 80, staff });

describe('waterfall drawing', () => {
  const layout = pianoLayout(48, 84, 660);
  const frame = { width: 660, height: 300, lookAhead: 3 };

  it('draws only the notes inside the look-ahead window, white-key notes before black-key notes', () => {
    const tl = timeline([n(60, 0, 1), n(61, 0.5, 2), n(64, 2.9, 3.5), n(67, 3.2, 4), n(72, -2, -0.5), n(40, 1, 2)]);
    const { ctx, calls } = recorder();
    drawWaterfall(ctx, tl, 0.2, layout, PAL, frame);
    const bars = noteBars(calls);
    expect(bars.map((c) => c.fill)).toEqual(['rh', 'rh', 'rhDark']);
    const kb = keyboardHeight(layout, 300);
    const rollH = 300 - kb - 3;
    const first = bars[0];
    expect(first.args[0]).toBeCloseTo((keyAt(layout, 60)?.x ?? 0) + layout.whiteWidth * 0.06, 6);
    expect(first.args[1] + first.args[3]).toBeCloseTo(noteY(0, 0.2, rollH, 3), 6);
  });

  it('colours the hands and dims ghosts', () => {
    const tl = timeline([n(60, 0, 1, 1), n(50, 0, 1, 2), n(51, 0, 1, 2)], [n(64, 0, 1)]);
    const { ctx, calls } = recorder();
    drawWaterfall(ctx, tl, 0.5, layout, PAL, frame);
    expect(noteBars(calls).map((c) => c.fill)).toEqual(['ghost', 'lh', 'rh', 'lhDark']);
  });

  it('lights the keys that sound at the playhead, not the ghosts', () => {
    const tl = timeline([n(60, 0, 1, 1), n(51, 0.4, 1, 2), n(62, 1, 2)], [n(64, 0, 1)]);
    expect([...litKeys(tl, 0.5).entries()]).toEqual([
      [60, 1],
      [51, 2],
    ]);
    expect(litKeys(tl, 1).has(60)).toBe(false);
    expect(litKeys(tl, 1).get(62)).toBe(1);
    const { ctx, calls } = recorder();
    drawWaterfall(ctx, tl, 0.5, layout, PAL, frame);
    const c4 = keyAt(layout, 60);
    const keyFill = calls.find((c) => c.op === 'fillRect' && c.args[0] === c4?.x && c.args[2] === c4?.w && c.fill !== 'lane');
    expect(keyFill?.fill).toBe('rh');
    const eb3 = keyAt(layout, 51);
    expect(calls.some((c) => c.op === 'fillRect' && c.args[0] === eb3?.x && c.fill === 'lhDark')).toBe(true);
  });

  it('draws bar lines inside the window, upcoming numbers above their lines and the sounding bar pinned above the keyboard', () => {
    const tl = timeline([n(60, 0, 1)]);
    const { ctx, calls } = recorder();
    drawWaterfall(ctx, tl, 1, layout, PAL, frame);
    const rollH = 300 - keyboardHeight(layout, 300) - 3;
    expect(barLabels(calls).map((l) => l.n)).toEqual(['1', '2']);
    const [now, next] = barLabels(calls);
    expect(now.y).toBe(rollH - 4 - 16 + 12);
    expect(next.y).toBe(Math.round(noteY(2, 1, rollH, 3)) - 4 - 16 + 12);
    expect(calls.filter((c) => c.op === 'fillRect' && c.fill === 'bar')).toHaveLength(2);
  });

  it('hands the pinned number over to the next bar as its line reaches the keyboard', () => {
    const tl = timeline([n(60, 0, 1)]);
    const rollH = 300 - keyboardHeight(layout, 300) - 3;
    const { ctx, calls } = recorder();
    drawWaterfall(ctx, tl, 2 - (10 / rollH) * 3, layout, PAL, frame);
    expect(barLabels(calls).map((l) => l.n)).toEqual(['2', '3']);
    const after = recorder();
    drawWaterfall(after.ctx, tl, 2.01, layout, PAL, frame);
    expect(barLabels(after.calls)[0]).toEqual({ n: '2', y: rollH - 4 - 16 + 12 });
  });

  it('pins nothing before the first bar and skips pickup bars', () => {
    const tl = { ...timeline([n(60, 0, 1)], [], [0.5, 2.5]), bars: [{ number: 0, tick: 960, sec: 0.5 }, { number: 1, tick: 4800, sec: 2.5 }] };
    const before = recorder();
    drawWaterfall(before.ctx, tl, 0, layout, PAL, frame);
    expect(barLabels(before.calls).map((l) => l.n)).toEqual(['1']);
    const inPickup = recorder();
    drawWaterfall(inPickup.ctx, tl, 1, layout, PAL, frame);
    expect(barLabels(inPickup.calls).map((l) => l.n)).toEqual(['1']);
  });

  it('labels the Cs when the keys are wide enough', () => {
    const { ctx, calls } = recorder();
    drawWaterfall(ctx, timeline([]), 0, layout, PAL, frame);
    expect(calls.filter((c) => c.op.startsWith('text:C')).map((c) => c.op.slice(5))).toEqual(['C3', 'C4', 'C5', 'C6']);
  });
});

describe('helpers', () => {
  it('maps the playhead to the keyboard top and the look-ahead to the top edge', () => {
    expect(noteY(5, 5, 200, 3)).toBe(200);
    expect(noteY(8, 5, 200, 3)).toBe(0);
    expect(noteY(6.5, 5, 200, 3)).toBe(100);
  });

  it('darkens hex colours and leaves the rest alone', () => {
    expect(darken('#ffffff', 0.5)).toBe('rgb(128, 128, 128)');
    expect(darken('#2257d4', 0)).toBe('rgb(34, 87, 212)');
    expect(darken('rgb(1, 2, 3)', 0.5)).toBe('rgb(1, 2, 3)');
  });
});
