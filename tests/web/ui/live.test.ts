import { describe, expect, it } from 'vitest';
import { FrameRate, fpsLine, LitLog, nominalFps } from '../../../src/web/ui/components/AnalysisView.tsx';
import { litRuns, LiveTrail } from '../../../src/web/ui/components/LiveRoll.tsx';
import type { TrailRow } from '../../../src/web/ui/components/LiveRoll.tsx';
import { focusRect, videoBox } from '../../../src/web/ui/components/PreviewCanvas.tsx';
import { fakeCalibration } from '../capture/fake-session.ts';

const keys = (n: number, on: number[] = []) => {
  const lit = new Uint8Array(n);
  for (const i of on) lit[i] = 1;
  return lit;
};

describe('source frame rate', () => {
  it.each([
    [29, 30],
    [30, 30],
    [31, 30],
    [29.97, 30],
    [59, 60],
    [59.94, 60],
    [62, 60],
    [24.4, 24],
    [25, 25],
    [48, 50],
    [45, 45],
    [15, 15],
    [119, 120],
  ])('%s fps measured is a %s fps source', (fps, n) => {
    expect(nominalFps(fps)).toBe(n);
  });

  it('warns at 31 fps and below, in one line', () => {
    expect(fpsLine(30)).toEqual({ text: '源 30 fps：30 fps 的源看不见只隔 1 帧的重复音；能用 60 fps 的视频更准', low: true });
    expect(fpsLine(31).low).toBe(true);
    expect(fpsLine(24).text).toBe('源 24 fps：24 fps 的源看不见只隔 1 帧的重复音；能用 60 fps 的视频更准');
    expect(fpsLine(32)).toEqual({ text: '源 32 fps', low: false });
    expect(fpsLine(59.94)).toEqual({ text: '源 60 fps', low: false });
  });

  it('takes the median of recent readings and ignores pauses and still pages', () => {
    const r = new FrameRate(5);
    expect(r.value()).toBeNull();
    for (const fps of [1, 1, 2, 1, 1, 1]) r.push(fps);
    expect(r.value()).toBeNull();
    for (const fps of [60, 59, 0, 0, 61, 40]) r.push(fps);
    expect(r.value()).toBeNull();
    r.push(60);
    expect(r.value()).toBe(60);
    for (const fps of [30, 30, 29, 31, 30]) r.push(fps);
    expect(r.value()).toBe(30);
    r.push(Number.NaN);
    expect(r.value()).toBe(30);
  });
});

describe('lit keys by frame time', () => {
  it('finds a recent state by its exact time and forgets old runs', () => {
    const log = new LitLog();
    log.add(1.5, keys(4, [0]));
    log.add(1.6, keys(4, [1]));
    log.add(1.6, keys(4, [3]));
    expect(log.find(1.5)?.[0]).toBe(1);
    expect(log.find(1.6)?.[1]).toBe(1);
    expect(log.find(1.55)).toBeNull();
    log.add(0.1, keys(4, [2]));
    expect(log.find(1.5)).toBeNull();
    expect(log.find(0.1)?.[2]).toBe(1);
    for (let i = 1; i <= 40; i++) log.add(0.1 + i, keys(4));
    expect(log.find(0.1)).toBeNull();
    expect(log.find(40.1)).not.toBeNull();
  });
});

describe('live roll clock', () => {
  it('moves between 10 Hz states at the measured rate, never more than 1.5 gaps ahead', () => {
    const tr = new LiveTrail();
    expect(tr.at(0)).toBeNaN();
    for (let i = 0; i <= 10; i++) tr.push(i * 0.1, keys(8), i * 100);
    expect(tr.at(1000)).toBeCloseTo(1, 9);
    expect(tr.at(1050)).toBeCloseTo(1.05, 6);
    expect(tr.at(1100)).toBeCloseTo(1.1, 6);
    expect(tr.at(5000)).toBeCloseTo(1.15, 6);
  });

  it('follows a file decoded faster than real time', () => {
    const tr = new LiveTrail();
    for (let i = 0; i <= 20; i++) tr.push(i * 0.4, keys(8), i * 100);
    expect(tr.at(2050)).toBeCloseTo(8.2, 3);
  });

  it('never goes backwards when a state comes in behind the shown time', () => {
    const tr = new LiveTrail();
    for (let i = 0; i <= 10; i++) tr.push(i * 0.1, keys(8), i * 100);
    const ahead = tr.at(1150);
    expect(ahead).toBeCloseTo(1.15, 6);
    tr.push(1, keys(8), 1200);
    expect(tr.at(1200)).toBe(ahead);
    expect(tr.at(1250)).toBeGreaterThanOrEqual(ahead);
  });

  it('starts over when the clock restarts or the keyboard changes', () => {
    const tr = new LiveTrail();
    for (let i = 0; i <= 10; i++) tr.push(5 + i * 0.1, keys(8, [2]), i * 100);
    const v = tr.version;
    tr.push(0, keys(8), 1100);
    expect(tr.rows).toHaveLength(1);
    expect(tr.at(1100)).toBe(0);
    expect(tr.version).toBeGreaterThan(v);
    tr.push(0.1, keys(10), 1200);
    expect(tr.rows).toHaveLength(1);
    expect(tr.rows[0].lit).toHaveLength(10);
  });

  it('keeps only what the roll can show', () => {
    const tr = new LiveTrail();
    for (let i = 0; i <= 200; i++) tr.push(i * 0.1, keys(8), i * 100);
    expect(tr.rows[0].t).toBeGreaterThanOrEqual(20 - 7.6 - 1e-9);
    expect(tr.rows[0].t).toBeLessThan(20 - 7.4);
  });
});

describe('live roll rects', () => {
  const rows = (spec: [number, number[]][]): TrailRow[] => spec.map(([t, on]) => ({ t, lit: keys(4, on) }));

  it('draws a held key as one span, up to the shown time for the newest state', () => {
    const r = rows([
      [0, [1]],
      [0.1, [1]],
      [0.2, [1, 2]],
      [0.3, [2]],
    ]);
    expect(litRuns(r, 1, 0.35)).toEqual([{ t0: 0, t1: 0.3, v: 1 }]);
    expect(litRuns(r, 2, 0.35)).toEqual([{ t0: 0.2, t1: 0.35, v: 1 }]);
    expect(litRuns(r, 0, 0.35)).toEqual([]);
  });

  it('splits at a colour change, a release and a long gap', () => {
    const r: TrailRow[] = [
      { t: 0, lit: Uint8Array.of(1) },
      { t: 0.1, lit: Uint8Array.of(2) },
      { t: 0.2, lit: Uint8Array.of(0) },
      { t: 0.3, lit: Uint8Array.of(2) },
      { t: 1.5, lit: Uint8Array.of(2) },
    ];
    expect(litRuns(r, 0, 1.6)).toEqual([
      { t0: 0, t1: 0.1, v: 1 },
      { t0: 0.1, t1: 0.2, v: 2 },
      { t0: 0.3, t1: 0.8, v: 2 },
      { t0: 1.5, t1: 1.6, v: 2 },
    ]);
  });
});

describe('live video placement', () => {
  it('puts the whole frame where the cropped view fills the box', () => {
    expect(videoBox({ x: 0, y: 100, w: 1280, h: 500 }, 1280, 720, 640)).toEqual({ left: -0, top: -50, width: 640, height: 360 });
    expect(videoBox({ x: 0, y: 0, w: 1920, h: 1080 }, 1920, 1080, 960)).toEqual({ left: -0, top: -0, width: 960, height: 540 });
    expect(videoBox({ x: 40, y: 10, w: 400, h: 200 }, 800, 600, 800)).toEqual({ left: -80, top: -20, width: 1600, height: 1200 });
  });

  it('crops the padding beside the keyboard as well as above and below', () => {
    const cal = { ...fakeCalibration(1422, 804), keyboard: { x: 0, y: 640, w: 1280, h: 90 }, waterfall: { x: 0, y: 0, w: 1280, h: 640 } };
    const r = focusRect(cal);
    expect(r.x).toBe(0);
    expect(r.y).toBe(0);
    expect(r.w).toBeCloseTo(1280 + 0.04 * 804, 6);
    expect(r.h).toBeCloseTo(730 + 0.04 * 804, 6);
    const inset = focusRect({ ...cal, keyboard: { x: 200, y: 640, w: 800, h: 90 }, waterfall: { x: 200, y: 100, w: 800, h: 540 } });
    expect(inset.x).toBeCloseTo(200 - 0.04 * 804, 6);
    expect(inset.w).toBeCloseTo(800 + 0.08 * 804, 6);
  });
});
