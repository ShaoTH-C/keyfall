import { describe, expect, it } from 'vitest';
import { FrameRate, fpsLine, LitLog, liveStream, nominalFps, rateNote, shownFps, SLOW_NOTICE, SlowFrames } from '../../../src/web/ui/components/AnalysisView.tsx';
import { PLAYBACK_RATES, visionConfigFor } from '../../../src/web/ui/components/StartView.tsx';
import { keyAt, laneX, litRuns, LiveTrail, runSpan } from '../../../src/web/ui/components/LiveRoll.tsx';
import type { TrailRow } from '../../../src/web/ui/components/LiveRoll.tsx';
import { focusRect, sourcePoint, stageSize, stillRect, STRIP_RATIO, videoBox } from '../../../src/web/ui/components/PreviewCanvas.tsx';
import { grabSize } from '../../../src/web/ui/grab.ts';
import { manualCalibration, PRESETS } from '../../../src/web/ui/keys.ts';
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

  it('warns at 31 fps and below', () => {
    expect(fpsLine(30)).toEqual({ text: '30 fps', low: true, warning: '这个视频是 30 帧：隔一帧的重复音可能读成一个音。能找到 60 帧的版本会更准。' });
    expect(fpsLine(31).low).toBe(true);
    expect(fpsLine(24).warning).toBe('这个视频是 24 帧：隔一帧的重复音可能读成一个音。能找到 60 帧的版本会更准。');
    expect(fpsLine(32)).toEqual({ text: '32 fps', low: false, warning: null });
    expect(fpsLine(59.94)).toEqual({ text: '60 fps', low: false, warning: null });
  });

  it('warns whenever the line names a rate of 31 or below', () => {
    expect(fpsLine(31.5)).toEqual(fpsLine(30));
    expect(fpsLine(29.97)).toEqual(fpsLine(30));
    expect(fpsLine(23.976)).toEqual(fpsLine(24));
    expect(fpsLine(59.94)).toEqual(fpsLine(60));
    expect(fpsLine(50).low).toBe(false);
    expect(fpsLine(25).low).toBe(true);
  });

  it('counts a capture of a slowed player per video second', () => {
    expect(fpsLine(15, 0.5)).toEqual(fpsLine(30));
    expect(fpsLine(15, 0.5).low).toBe(true);
    expect(fpsLine(30, 0.5)).toEqual({ text: '60 fps', low: false, warning: null });
    expect(fpsLine(29.97, 0.75).text).toBe('40 fps');
    expect(fpsLine(30, 1)).toEqual(fpsLine(30));
    expect(shownFps(15, 15.5, 0.5)).toBe(15);
    expect(shownFps(15, 30, 0.5)).toBe(30);
  });

  it('says the frame rate is too low after a second of slow playing states, not in a pause', () => {
    const s = new SlowFrames();
    for (let i = 0; i < 9; i++) expect(s.push(14, 'tracking')).toBe(false);
    expect(s.push(14, 'tracking')).toBe(true);
    expect(s.push(18, 'learning')).toBe(true);
    expect(s.push(30, 'tracking')).toBe(false);
    for (let i = 0; i < 20; i++) expect(s.push(0, 'paused')).toBe(false);
    for (let i = 0; i < 20; i++) expect(s.push(1, 'calibrating')).toBe(false);
    for (let i = 0; i < 9; i++) s.push(12, 'tracking');
    expect(s.push(0, 'paused')).toBe(false);
    expect(s.push(12, 'tracking')).toBe(false);
    expect(SLOW_NOTICE).toBe('帧率太低（机器忙或标签页被节流）：识别会漏音；关掉占 CPU 的程序，再试');
  });

  it('notes a slowed player on the status line only', () => {
    expect(rateNote(1)).toBeNull();
    expect(rateNote(0.75)).toBe('按 0.75× 换算');
    expect(rateNote(0.5)).toBe('按 0.5× 换算');
  });

  it('keeps the shown rate while new readings only move the median within it', () => {
    expect(shownFps(59.94, 59.97)).toBe(59.94);
    expect(shownFps(30, 30.5)).toBe(30);
    expect(shownFps(30, 31.5)).toBe(30);
    expect(shownFps(30, 60)).toBe(60);
    expect(shownFps(null, 30)).toBe(30);
    expect(shownFps(30, null)).toBeNull();
    expect(shownFps(32, 31.5)).toBe(31.5);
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

  it('does not run seconds ahead when two states are handled together after a stall', () => {
    const tr = new LiveTrail();
    for (let i = 0; i <= 10; i++) tr.push(i * 0.1, keys(8), i * 100);
    tr.push(1.1, keys(8), 1200);
    tr.push(1.2, keys(8), 1201);
    for (const wall of [1250, 1300, 1400, 2000]) expect(tr.at(wall) - 1.2).toBeLessThan(0.2);
    tr.push(1.3, keys(8), 1300);
    expect(tr.at(1300)).toBeLessThan(1.45);
  });

  it('picks up the pace within a few states after a long pause of once-a-second states', () => {
    const tr = new LiveTrail();
    for (let i = 0; i <= 10; i++) tr.push(i * 0.1, keys(8), i * 100);
    for (let i = 1; i <= 60; i++) tr.push(1, keys(8), 1000 + i * 1000);
    const w0 = 61000;
    for (let i = 1; i <= 3; i++) tr.push(1 + i * 0.1, keys(8), w0 + i * 100);
    expect(tr.at(w0 + 350) - 1.3).toBeGreaterThan(0.04);
  });

  it('keeps one row per video time while the video is paused', () => {
    const tr = new LiveTrail();
    const all: TrailRow[] = [];
    const push = (t: number, lit: Uint8Array, wall: number) => {
      tr.push(t, lit, wall);
      all.push({ t, lit });
    };
    for (let i = 0; i <= 10; i++) push(i * 0.1, keys(8, [1, 2]), i * 100);
    for (let i = 1; i <= 6000; i++) push(1, keys(8, i % 2 ? [2, 4] : [3, 4]), 1000 + i * 100);
    for (let i = 1; i <= 5; i++) push(1 + i * 0.1, keys(8, [4]), 601000 + i * 100);
    expect(tr.rows.length).toBe(16);
    const d = tr.at(601500);
    for (let k = 0; k < 8; k++) expect(litRuns(tr.rows, k, d)).toEqual(litRuns(all, k, d));
  });

  it('keeps the rows a strip can show', () => {
    const tr = new LiveTrail();
    for (let i = 0; i <= 200; i++) tr.push(i * 0.1, keys(8), i * 100);
    expect(tr.rows[0].t).toBeGreaterThanOrEqual(20 - 12 - 1e-9);
    expect(tr.rows[0].t).toBeLessThan(20 - 11.8);
    const short = new LiveTrail(3);
    for (let i = 0; i <= 200; i++) short.push(i * 0.1, keys(8), i * 100);
    expect(short.rows[0].t).toBeGreaterThanOrEqual(17 - 1e-9);
  });
});

describe('trail strip under the keyboard', () => {
  // bili-A as captured: a 1280x720 tab in a 1422x804 frame
  const cal = { ...manualCalibration({ frameWidth: 1422, frameHeight: 804, left: 0, right: 1280, top: 640, bottom: 730, lowest: 21, highest: 108 }), waterfall: { x: 0, y: 0, w: 1280, h: 640 } };
  const view = focusRect(cal, true);

  it('crops the picture at the bottom of the keys, so the strip starts where they end', () => {
    expect(view.y).toBe(0);
    expect(view.y + view.h).toBe(730);
    expect(focusRect(cal).y + focusRect(cal).h).toBeCloseTo(730 + 0.04 * 804, 6);
  });

  it('puts every lane exactly under its key: the overlay mapping, the same width', () => {
    const width = 996;
    const scale = width / view.w;
    for (const k of cal.keys) {
      const l = laneX(k, view.x, scale);
      expect(l.x0).toBeCloseTo(k.x0 * scale - view.x * scale, 9);
      expect(l.x1 - l.x0).toBeCloseTo((k.x1 - k.x0) * scale, 9);
    }
    const first = laneX(cal.keys[0], view.x, scale);
    const last = laneX(cal.keys[cal.keys.length - 1], view.x, scale);
    expect(first.x0).toBeCloseTo((cal.keyboard.x - view.x) * scale, 6);
    expect(last.x1).toBeCloseTo((cal.keyboard.x + cal.keyboard.w - view.x) * scale, 6);
  });

  it('finds the key under the pointer, black keys first', () => {
    const scale = 0.7;
    const cs = cal.keys.find((k) => k.midi === 61);
    const c = cal.keys.find((k) => k.midi === 60);
    if (!cs || !c) throw new Error('no C4/C#4');
    expect(keyAt(cal, ((cs.x0 + cs.x1) / 2 - view.x) * scale, view.x, scale)?.midi).toBe(61);
    expect(keyAt(cal, (c.x0 + 1 - view.x) * scale, view.x, scale)?.midi).toBe(60);
    expect(keyAt(cal, (cal.keyboard.x + cal.keyboard.w + 10 - view.x) * scale, view.x, scale)).toBeNull();
  });

  it('draws a run as long as its bar in the video: duration x speed x scale, newest end at the top', () => {
    const speed = 260;
    const scale = 0.7;
    const s = runSpan({ t0: 10, t1: 10.5, v: 1 }, 11, speed * scale);
    expect(s.top).toBeCloseTo(0.5 * 182, 9);
    expect(s.bottom - s.top).toBeCloseTo(0.5 * speed * scale, 9);
  });

  it('fits picture and strip in the height left, the strip 35 % of the picture', () => {
    const aspect = view.w / view.h;
    for (const [boxWidth, maxHeight] of [
      [1068, 748],
      [592, 764],
      [328, 600],
      [1068, 400],
    ]) {
      const s = stageSize(boxWidth, maxHeight, aspect, STRIP_RATIO);
      expect(s.width).toBeLessThanOrEqual(boxWidth);
      expect(s.height + s.stripHeight).toBeLessThanOrEqual(s.boxHeight);
      expect(s.boxHeight).toBeLessThanOrEqual(maxHeight + 1);
      expect(Math.abs(s.stripHeight - 0.35 * s.height)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(s.width / s.height - aspect)).toBeLessThan(0.01);
    }
    expect(stageSize(1600, 2000, 16 / 9, 0)).toEqual({ boxHeight: 900, width: 1600, height: 900, stripHeight: 0 });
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

describe('two-click calibration on a grabbed frame', () => {
  const fw = 1422;
  const fh = 804;
  const width = 900;
  const height = Math.round(width / (fw / fh));
  const box = { left: 37, top: 211, width, height };
  const full = { x: 0, y: 0, w: fw, h: fh };
  const shownAt = (still: { width: number; height: number }, x: number, y: number) => {
    const s = stillRect(full, still, fw, fh);
    return { x: box.left + ((x * (still.width / fw) - s.x) / s.w) * width, y: box.top + ((y * (still.height / fh) - s.y) / s.h) * height };
  };

  it('grabs at most 1280 px wide, keeping the frame shape', () => {
    expect(grabSize(fw, fh)).toEqual({ width: 1280, height: 724 });
    expect(grabSize(1920, 1080)).toEqual({ width: 1280, height: 720 });
    expect(grabSize(640, 360)).toEqual({ width: 640, height: 360 });
    expect(grabSize(3840, 1)).toEqual({ width: 1280, height: 1 });
  });

  it('maps a click on a shown pixel back to that source pixel, from the live grab or the worker preview', () => {
    const grabbed = grabSize(fw, fh);
    const worker = { width: 640, height: Math.round((fh * 640) / fw) };
    for (const still of [grabbed, worker]) {
      for (const [x, y] of [
        [0, 0],
        [3.5, 641.25],
        [1279.75, 731],
        [fw, fh],
      ]) {
        const at = shownAt(still, x, y);
        const p = sourcePoint(full, box, at.x, at.y);
        expect(p.x).toBeCloseTo(x, 9);
        expect(p.y).toBeCloseTo(y, 9);
      }
    }
  });

  it('builds the keyboard in source pixels of the frame the session gets', () => {
    const a = sourcePoint(full, box, box.left + (12 / fw) * width, box.top + (640 / fh) * height);
    const b = sourcePoint(full, box, box.left + (1268 / fw) * width, box.top + (728 / fh) * height);
    const p = PRESETS[0];
    const cal = manualCalibration({ frameWidth: fw, frameHeight: fh, left: a.x, right: b.x, top: a.y, bottom: b.y, lowest: p.lowest, highest: p.highest });
    expect(cal.keyboard.x).toBeCloseTo(12, 9);
    expect(cal.keyboard.y).toBeCloseTo(640, 9);
    expect(cal.keyboard.x + cal.keyboard.w).toBeCloseTo(1268, 9);
    expect(cal.keyboard.y + cal.keyboard.h).toBeCloseTo(728, 9);
    expect([cal.frameWidth, cal.frameHeight]).toEqual([fw, fh]);
  });

  it('reads a cropped view the same way', () => {
    const view = { x: 0, y: 236.8, w: 1312.2, h: 523.4 };
    const b = { left: 0, top: 0, width: 1024, height: Math.round(1024 / (view.w / view.h)) };
    const p = sourcePoint(view, b, b.width / 2, b.height);
    expect(p.x).toBeCloseTo(view.x + view.w / 2, 9);
    expect(p.y).toBeCloseTo(view.y + view.h, 9);
    expect(stillRect(view, { width: 640, height: 362 }, fw, fh)).toEqual({ x: 0, y: (236.8 * 362) / fh, w: (1312.2 * 640) / fw, h: (523.4 * 362) / fh });
  });
});

describe('live capture picture', () => {
  const stream = {} as MediaStream;
  const base = { kind: 'capture' as const, stopping: false, captureEnded: false };

  it('plays the capture until it stops, which leaves the element black', () => {
    expect(liveStream(base, stream)).toBe(stream);
    expect(liveStream({ ...base, stopping: true }, stream)).toBeNull();
    expect(liveStream({ ...base, captureEnded: true }, stream)).toBeNull();
    expect(liveStream({ ...base, kind: 'file' }, stream)).toBeNull();
    expect(liveStream(base, null)).toBeNull();
  });
});

describe('start page options to the vision config', () => {
  const urls = () => ({ modelUrl: 'https://keyfall.test/vendor/keyfall-ml/roll-seg-v1.onnx', wasmBase: 'https://keyfall.test/vendor/onnxruntime/' });

  it('offers 1x, 0.75x and 0.5x', () => {
    expect([...PLAYBACK_RATES]).toEqual([1, 0.75, 0.5]);
  });

  it('passes a slowed player speed for captures only, and nothing at 1x', () => {
    expect(visionConfigFor('capture', { learned: false, rate: 0.5 }, urls)).toStrictEqual({ playbackRate: 0.5 });
    expect(visionConfigFor('capture', { learned: false, rate: 0.75 }, urls)).toStrictEqual({ playbackRate: 0.75 });
    expect(visionConfigFor('capture', { learned: false, rate: 1 }, urls)).toStrictEqual({});
    expect(visionConfigFor('file', { learned: false, rate: 0.5 }, urls)).toStrictEqual({});
  });

  it('keeps the learned model switch next to it', () => {
    expect(visionConfigFor('capture', { learned: true, rate: 0.5 }, urls)).toStrictEqual({ learned: urls(), playbackRate: 0.5 });
    expect(visionConfigFor('file', { learned: true, rate: 0.5 }, urls)).toStrictEqual({ learned: urls() });
    let asked = 0;
    visionConfigFor('capture', { learned: false, rate: 1 }, () => {
      asked++;
      return urls();
    });
    expect(asked).toBe(0);
  });
});
