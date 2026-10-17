import { describe, expect, it } from 'vitest';
import { detectKeyboard, midiName } from '../../src/core/vision/keyboard.ts';
import { drawKeyboard, fixture, loadPng } from '../helpers/images.ts';

describe('detectKeyboard on the bilibili screenshot', () => {
  const img = loadPng(fixture('bilibili-frame-01.png'));
  const r = detectKeyboard([img]);

  it('finds a full 88-key keyboard', () => {
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const c = r.calibration;
    expect(c.lowest).toBe(21);
    expect(c.highest).toBe(108);
    expect(c.keys.length).toBe(88);
    expect(c.whiteWidth).toBeGreaterThan(15.5);
    expect(c.whiteWidth).toBeLessThan(16.5);
  });

  it('places the hit line at the top of the keys and the waterfall above', () => {
    if (!r.ok) throw new Error(r.reason);
    const c = r.calibration;
    expect(c.hitY).toBeGreaterThanOrEqual(470);
    expect(c.hitY).toBeLessThanOrEqual(484);
    expect(c.blackBottomY).toBeGreaterThan(535);
    expect(c.blackBottomY).toBeLessThan(552);
    expect(c.waterfall.y).toBeLessThan(140);
    expect(c.waterfall.y).toBeGreaterThan(90);
  });

  it('puts A#0 just right of the A0/B0 boundary', () => {
    if (!r.ok) throw new Error(r.reason);
    const k = r.calibration.keys.find((k) => k.midi === 22);
    expect(k?.black).toBe(true);
    const cx = ((k?.x0 ?? 0) + (k?.x1 ?? 0)) / 2;
    expect(cx).toBeGreaterThan(17);
    expect(cx).toBeLessThan(22);
  });
});

describe('detectKeyboard on drawn keyboards', () => {
  it.each([
    [21, 108, 1280, 720],
    [36, 96, 1280, 720],
    [36, 84, 960, 540],
    [28, 103, 1920, 1080],
  ])('range %i-%i at %ix%i', (lo, hi, w, h) => {
    const { image, hitY } = drawKeyboard({ width: w, height: h, lowest: lo, highest: hi });
    const r = detectKeyboard([image]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(midiName(r.calibration.lowest)).toBe(midiName(lo));
    expect(r.calibration.highest).toBe(hi);
    expect(Math.abs(r.calibration.hitY - hitY)).toBeLessThanOrEqual(1);
  });

  it('tolerates lit keys in a single frame', () => {
    const lit = new Map<number, [number, number, number]>();
    for (const m of [37, 42, 49, 54, 61, 66, 70, 73, 78, 85]) lit.set(m, [80, 180, 255]);
    for (const m of [40, 45, 52, 60, 64, 67]) lit.set(m, [255, 220, 60]);
    const { image } = drawKeyboard({ width: 1280, height: 720, lowest: 21, highest: 108, lit });
    const r = detectKeyboard([image]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.calibration.lowest).toBe(21);
    expect(r.calibration.keys.length).toBe(88);
  });

  it('honours a forced lowest key', () => {
    const { image } = drawKeyboard({ width: 1280, height: 720, lowest: 36, highest: 72 });
    const r = detectKeyboard([image], { lowest: 24 });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.calibration.lowest).toBe(24);
  });

  it('rejects a frame without a keyboard', () => {
    const data = new Uint8Array(640 * 360 * 4).fill(30);
    expect(detectKeyboard([{ width: 640, height: 360, data }]).ok).toBe(false);
  });
});
