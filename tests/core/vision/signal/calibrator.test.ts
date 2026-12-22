import { describe, expect, it } from 'vitest';
import { toRgba } from '../../../../src/core/frame.ts';
import { Calibrator, detectFactor, downscale } from '../../../../src/core/vision/signal/calibrator.ts';
import { i420Frame, layout, renderFrame, toI420, type SynthNote, type SynthStyle } from './synth.ts';

describe('calibration input', () => {
  it('downscales I420 planes like toRgba', () => {
    const W = 333;
    const H = 187;
    const style: SynthStyle = { width: W, height: H, lowest: 21, highest: 108, speed: 200, background: 'texture' };
    const view = i420Frame(toI420(renderFrame(style, layout(style), [{ pitch: 60, onset: 0.2, offset: 0.6 }], 0.3), W, H), W, H);
    for (const f of [1, 2, 3]) {
      const a = downscale(view, f);
      const b = toRgba(view, f);
      expect([a.width, a.height]).toEqual([b.width, b.height]);
      let worst = 0;
      for (let i = 0; i < a.data.length; i++) worst = Math.max(worst, Math.abs(a.data[i] - b.data[i]));
      expect(worst).toBeLessThanOrEqual(1);
    }
  });

  it('detects on frames at least 960 px wide', () => {
    expect([852, 1280, 1600, 1920, 2560, 3840].map(detectFactor)).toEqual([1, 1, 1, 2, 2, 4]);
  });

  it('stays cheap on large frames without a keyboard and still finds one that appears', () => {
    const W = 2560;
    const H = 1440;
    const blank = new Uint8Array(W * H * 4);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const o = (y * W + x) * 4;
        const a = 60 + 40 * Math.sin(x / 37) * Math.cos(y / 23);
        blank[o] = a;
        blank[o + 1] = a * 0.8 + 20;
        blank[o + 2] = 140 - a * 0.5;
        blank[o + 3] = 255;
      }
    }
    const none = i420Frame(toI420(blank, W, H), W, H);
    const style: SynthStyle = { width: W, height: H, lowest: 21, highest: 108, speed: 300, background: 'static' };
    const lay = layout(style);
    const kb = i420Frame(toI420(renderFrame(style, lay, [], 0), W, H), W, H);
    const c = new Calibrator({ frames: 15, seconds: 3 });
    const ms: number[] = [];
    let t = 0;
    for (; t < 4; t += 0.25) {
      if (!c.wantsSample(t)) continue;
      const t0 = performance.now();
      expect(c.add(none, t)).toBeNull();
      ms.push(performance.now() - t0);
    }
    ms.sort((a, b) => a - b);
    console.log(`2560x1440 without a keyboard: median ${ms[ms.length >> 1].toFixed(0)} ms per attempt, max ${ms[ms.length - 1].toFixed(0)} ms`);
    expect(ms[ms.length >> 1]).toBeLessThan(1000);
    let found = null;
    for (; t < 8 && !found; t += 0.25) if (c.wantsSample(t)) found = c.add(kb, t);
    expect(found?.calibration.keys.length).toBe(88);
    expect(Math.abs((found?.calibration.hitY ?? 0) - lay.hitY)).toBeLessThan(4);
    expect(Math.abs((found?.calibration.whiteWidth ?? 0) / lay.whiteWidth - 1)).toBeLessThan(0.005);
  });

  const notes: SynthNote[] = [];
  for (let i = 0; i < 40; i++) notes.push({ pitch: 30 + ((i * 7) % 60), onset: i * 0.15, offset: i * 0.15 + 0.4, hand: i % 2 ? 'L' : 'R' });

  it('detects a player smaller than the capture at a finer scale', { timeout: 60000 }, () => {
    const W = 2560;
    const H = 1440;
    const style: SynthStyle = { width: 1280, height: 720, lowest: 21, highest: 108, speed: 300, background: 'texture' };
    const lay = layout(style);
    const page = new Uint8Array(W * H * 4);
    const c = new Calibrator({ frames: 15, seconds: 3 });
    let found = null;
    for (let t = 0; t < 1 && !found; t += 1 / 30) {
      if (!c.wantsSample(t)) continue;
      const p = renderFrame(style, lay, notes, t);
      for (let i = 0; i < page.length; i += 4) {
        page[i] = page[i + 1] = page[i + 2] = 18;
        page[i + 3] = 255;
      }
      for (let y = 0; y < 720; y++) page.set(p.subarray(y * 1280 * 4, (y + 1) * 1280 * 4), ((360 + y) * W + 640) * 4);
      found = c.add(i420Frame(toI420(page, W, H), W, H), t);
    }
    expect(found?.calibration.lowest).toBe(21);
    expect(found?.calibration.highest).toBe(108);
    expect(Math.abs((found?.calibration.keyboard.x ?? 0) - 640)).toBeLessThan(8);
    expect(Math.abs((found?.calibration.hitY ?? 0) - (360 + lay.hitY))).toBeLessThan(3);
    expect(Math.abs((found?.calibration.whiteWidth ?? 0) / lay.whiteWidth - 1)).toBeLessThan(0.01);
  });

  it('starts the final window when the keyboard shows up', { timeout: 180000 }, () => {
    const W = 1280;
    const H = 720;
    const style: SynthStyle = { width: W, height: H, lowest: 21, highest: 108, speed: 300, background: 'texture' };
    const lay = layout(style);
    const intro = i420Frame(toI420(renderFrame({ ...style, kbFrac: 0.001 }, layout({ ...style, kbFrac: 0.001 }), [], 0), W, H), W, H);
    const c = new Calibrator({ frames: 15, seconds: 3 });
    const got: { t: number; final: boolean; lowest: number; highest: number }[] = [];
    let seedKeys = NaN;
    for (let t = 0; t < 9; t += 1 / 30) {
      if (!c.wantsSample(t)) continue;
      const view = t < 4 ? intro : i420Frame(toI420(renderFrame(style, lay, notes, t), W, H), W, H);
      const r = c.add(view, t);
      if (!r) continue;
      got.push({ t, final: r.final, lowest: r.calibration.lowest, highest: r.calibration.highest });
      const med = c.median();
      if (got.length === 1 && med) {
        let s = 0;
        for (let i = (H - 12) * W * 4; i < H * W * 4; i += 4) s += med.image.data[i];
        seedKeys = s / (12 * W);
      }
    }
    expect(got[0].final).toBe(false);
    expect(got[0].t).toBeLessThan(4.5);
    expect(seedKeys).toBeGreaterThan(150);
    const fin = got.find((g) => g.final);
    expect(fin && fin.t - got[0].t).toBeGreaterThan(2.5);
    expect(fin && fin.t - got[0].t).toBeLessThan(3.5);
    expect([fin?.lowest, fin?.highest]).toEqual([21, 108]);
  });
});
