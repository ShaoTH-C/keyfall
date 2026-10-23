import { describe, expect, it } from 'vitest';
import type { ScoreResult, VisionResult } from '../../../src/core/contracts.ts';
import { FrameFlow, FrameRate, fpsLine, keyHint, LitLog, liveLine, liveProblems, liveStream, nominalFps, REPLAY, shownFps, statusLine } from '../../../src/web/ui/components/AnalysisView.tsx';
import { pipLine, pipStage } from '../../../src/web/ui/components/Pip.tsx';
import type { PipStage } from '../../../src/web/ui/components/Pip.tsx';
import { visionConfigFor } from '../../../src/web/ui/components/StartView.tsx';
import { keyAt, laneX, litRuns, LiveTrail, runSpan, TRAIL_LABEL } from '../../../src/web/ui/components/LiveRoll.tsx';
import { explainWarning, warningItems } from '../../../src/web/ui/explain.ts';
import type { TrailRow } from '../../../src/web/ui/components/LiveRoll.tsx';
import { focusRect, sourcePoint, stageSize, stillRect, STRIP_RATIO, videoBox } from '../../../src/web/ui/components/PreviewCanvas.tsx';
import { grabSize } from '../../../src/web/ui/grab.ts';
import { manualCalibration, PRESETS, shownCalibration } from '../../../src/web/ui/keys.ts';
import { INITIAL } from '../../../src/web/ui/state.ts';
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

  it('says in plain words what 31 fps and below costs', () => {
    expect(fpsLine(30)).toEqual({ n: 30, text: '每秒 30 帧', low: true, warning: '这个视频每秒 30 帧：同一个音连得很快时，可能读成一个音。有每秒 60 帧的版本会更准。' });
    expect(fpsLine(31).low).toBe(true);
    expect(fpsLine(24).warning).toBe('这个视频每秒 24 帧：同一个音连得很快时，可能读成一个音。有每秒 60 帧的版本会更准。');
    expect(fpsLine(32)).toEqual({ n: 32, text: '每秒 32 帧', low: false, warning: null });
    expect(fpsLine(59.94)).toEqual({ n: 60, text: '每秒 60 帧', low: false, warning: null });
  });

  it('warns whenever the line names a rate of 31 or below', () => {
    expect(fpsLine(31.5)).toEqual(fpsLine(30));
    expect(fpsLine(29.97)).toEqual(fpsLine(30));
    expect(fpsLine(23.976)).toEqual(fpsLine(24));
    expect(fpsLine(59.94)).toEqual(fpsLine(60));
    expect(fpsLine(50).low).toBe(false);
    expect(fpsLine(25).low).toBe(true);
  });

  it('tells a slow capture after a second of slow playing states, not in a pause', () => {
    const f = new FrameFlow();
    for (let i = 0; i < 9; i++) expect(f.push(14, 'tracking')).toBe('ok');
    expect(f.push(14, 'tracking')).toBe('slow');
    expect(f.push(18, 'learning')).toBe('slow');
    expect(f.push(30, 'tracking')).toBe('ok');
    for (let i = 0; i < 20; i++) expect(f.push(0, 'paused')).toBe('ok');
    for (let i = 0; i < 20; i++) expect(f.push(1, 'calibrating')).toBe('ok');
    for (let i = 0; i < 9; i++) f.push(12, 'tracking');
    expect(f.push(0, 'paused')).toBe('ok');
    expect(f.push(12, 'tracking')).toBe('ok');
  });

  it('tells a picture that stands still from a slow one', () => {
    const f = new FrameFlow();
    expect(f.push(1, 'learning')).toBe('ok');
    expect(f.push(0, 'learning')).toBe('ok');
    expect(f.push(1, 'learning')).toBe('still');
    for (let i = 0; i < 12; i++) expect(f.push(1, 'tracking')).toBe('still');
    expect(f.push(30, 'tracking')).toBe('ok');
  });

  it('says what is wrong in plain words, and nothing when all is well', () => {
    const ok = { kind: 'capture' as const, phase: 'tracking' as const, flow: 'ok' as const, recorded: 30, learning: 0 };
    expect(liveProblems(ok)).toEqual([]);
    expect(liveProblems({ ...ok, phase: 'learning', flow: 'still', recorded: 0 })).toEqual(['画面没在动：请从头播放视频']);
    expect(liveProblems({ ...ok, flow: 'still' })).toEqual(['画面没在动：继续播放视频，会接着识别']);
    expect(liveProblems({ ...ok, kind: 'file', flow: 'still' })).toEqual([]);
    expect(liveProblems({ ...ok, flow: 'slow' })).toEqual(['帧率太低，可能漏音：关掉占 CPU 的程序再试']);
    expect(liveProblems({ ...ok, phase: 'learning', learning: 10 })).toEqual([]);
    expect(liveProblems({ ...ok, phase: 'learning', learning: 15 })).toEqual(['还没找到下落的音符：确认视频在播放、键盘没被挡住']);
    expect(liveProblems({ ...ok, phase: 'learning', learning: 30, flow: 'still', recorded: 0 })).toEqual(['画面没在动：请从头播放视频']);
  });

  it('gives one plain line while it reads notes', () => {
    expect(liveLine('tracking', 29.97)).toBe('正在识别音符，画面每秒 30 帧');
    expect(liveLine('learning', 59.94)).toBe('正在识别音符，画面每秒 60 帧');
    expect(liveLine('tracking', null)).toBe('正在识别音符');
    expect(liveLine('calibrating', 30)).toBeNull();
    expect(liveLine('paused', 30)).toBeNull();
  });

  it('tells a capture it may leave the tab, a file that it ends by itself', () => {
    expect(statusLine('capture', 59.94)).toBe('正在识别音符，画面每秒 60 帧。可以切回视频标签页，标签页标题会显示进度。放完后点「停止并出谱」，或者等它自己结束。');
    expect(statusLine('file', 30)).toBe('正在识别音符，画面每秒 30 帧。读完自动出谱，也可以点「停止并出谱」提前结束。');
    expect(statusLine('demo', null)).toBe('正在识别音符。放完后点「停止并出谱」，或者等它自己结束。');
  });

  it('folds the count-only diagnostics and keeps the ones to act on in the open', () => {
    const items = warningItems(['keyboard moved; recalibrated', '12 short bar pieces joined to their neighbours', 'no keyboard found', 'something new']);
    expect(items.map((i) => i.fold)).toEqual([true, true, false, false]);
    expect(items[0]).toEqual({ text: '键盘在画面里的位置变了，重新找了一次。', title: 'keyboard moved; recalibrated', fold: true });
    expect(items[3]).toEqual({ text: 'something new', title: undefined, fold: false });
  });

  it('puts the engine messages a capture shows into Chinese', () => {
    for (const w of [
      'seek or cut at 12.40 s',
      'keyboard moved; recalibrated',
      'calibration over all frames differs from the first estimate; restarted',
      'keyboard range changed; earlier data remapped by pitch',
      'almost no bars while learning; default coverage levels',
      '3 still stretches (4.2 s) kept as playing time: no moving bar was in view to tell a pause from a rest or a held chord',
      '12 short bar pieces joined to their neighbours',
      '2 holes in bars closed where the key stayed lit',
      'stopped at the 1800 s analysis cap',
      'given calibration is for 1280x720, frames are 1422x804; detecting instead',
      'learned segmenter failed (no model); classical notes used',
      'no roll image for the learned segmenter; classical notes used',
      'learned re-strikes split 4 notes into 9',
      'frame size changed to 1422x804; recalibrating',
    ]) {
      const shown = explainWarning(w);
      expect(shown, w).not.toBe(w);
      expect(/[A-Za-z]{3,}/.test(shown), shown).toBe(false);
    }
    expect(explainWarning('seek or cut at 12.40 s')).toBe('第 12 秒画面跳了一下（拖了进度条或视频剪过），前后分开接上了。');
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

describe('floating window', () => {
  const vision = { notes: [{ pitch: 60 }] } as unknown as VisionResult;
  const score = {} as ScoreResult;

  it('follows the run from the picker to the score', () => {
    const at = (s: Partial<typeof INITIAL>, picking = false) => pipStage({ ...INITIAL, ...s }, picking);
    expect(at({}, true)).toBe('picking');
    expect(at({})).toBeNull();
    expect(at({ view: 'analysis' })).toBe('running');
    expect(at({ view: 'analysis', error: { message: 'capture stream failed: x' } })).toBe('failed');
    expect(at({ view: 'results', vision })).toBe('scoring');
    expect(at({ view: 'results', vision, score })).toBe('done');
    expect(at({ view: 'results', vision, scoreError: { message: 'score: x' } })).toBe('failed');
    expect(at({ view: 'results', vision: { ...vision, notes: [] }, score })).toBe('empty');
  });

  it('says in one line what happens and what to do, without numbers', () => {
    expect(pipLine('picking')).toBe('在弹窗里选正在放视频的标签页');
    expect(pipLine('done')).toBe('乐谱好了：回到 keyfall 标签页查看');
    expect(pipLine('running', [], 'tracking')).toBe('正在识别音符');
    expect(pipLine('running', [], 'learning')).toBe('正在识别音符');
    expect(pipLine('running', [], 'calibrating')).toBeNull();
    expect(pipLine('running', ['画面没在动：继续播放视频，会接着识别', REPLAY], 'tracking')).toBe('画面没在动：继续播放视频，会接着识别');
    expect(pipLine('running', [REPLAY], 'tracking')).toBe(REPLAY);
    const all: PipStage[] = ['picking', 'scoring', 'done', 'empty', 'failed'];
    for (const s of all) expect(pipLine(s), s).not.toMatch(/\d/);
  });
});

describe('keyboard hint', () => {
  const piano = manualCalibration({ frameWidth: 1280, frameHeight: 720, left: 0, right: 1280, top: 600, bottom: 700, lowest: 21, highest: 108 });

  it('names the C labels as drawn, also after an octave was set', () => {
    expect(keyHint('demo', piano)).toBe('画面上标了 C1–C8，和视频里的 C 键标记对一下：整体差一个八度就点低八度或高八度；键框没套住琴键就手动标定。');
    expect(keyHint('demo', shownCalibration(piano, { lowest: 33, keys: 88 }))).toContain('画面上标了 C2–C9');
  });

  it('says what a keyboard placed by hand costs: a file starts over, a capture needs the video again; the octave costs nothing', () => {
    expect(keyHint('file', piano)).toMatch(/手动标定后文件会从头重新识别。$/);
    expect(keyHint('capture', piano)).toMatch(/手动标定后要把视频拉回开头再放一遍。$/);
    expect(keyHint('file', piano)).not.toContain('改了以后');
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

describe('vision config of a run from the start page', () => {
  const urls = () => ({ modelUrl: 'https://keyfall.test/vendor/keyfall-ml/roll-seg-v1.onnx', wasmBase: 'https://keyfall.test/vendor/onnxruntime/' });

  it('always asks for the learned model, and nothing else', () => {
    expect(visionConfigFor(urls)).toStrictEqual({ learned: urls() });
  });

  it('labels the strip in user words', () => {
    expect(TRAIL_LABEL).toBe('识别出的音和上面同速下落：绿是右手，蓝是左手，灰是亮过的键。对不上就是漏了');
  });
});
