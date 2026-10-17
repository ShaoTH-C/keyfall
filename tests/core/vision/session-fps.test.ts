import { describe, expect, it } from 'vitest';
import { createVisionSession } from '../../../src/core/vision/session.ts';
import { cropView, layout, renderFrame, rgbaFrame, type SynthNote, type SynthStyle } from './signal/synth.ts';

describe('frame rate', () => {
  it('uses every 60 fps frame while bars scroll, and keeps time through a held chord', { timeout: 60000 }, () => {
    const style: SynthStyle = {
      width: 640,
      height: 360,
      lowest: 21,
      highest: 108,
      speed: 200,
      background: 'texture',
      overlay: { x: 200, y: 100, w: 80, h: 50, alpha: 0.7, from: 4 },
    };
    const notes: SynthNote[] = [];
    for (let i = 0; i < 6; i++) notes.push({ pitch: 50 + i * 3, onset: 0.8 + i * 0.4, offset: 1.1 + i * 0.4, hand: 'L' });
    for (const p of [45, 52, 57, 69]) notes.push({ pitch: p, onset: 3.4, offset: 7.5, hand: p < 60 ? 'L' : 'R' });
    const lay = layout(style);
    const s = createVisionSession({ learnSeconds: 2 });
    const buf = new Uint8Array(style.width * style.height * 4);
    let pushed = 0;
    for (let i = 0; i < 7 * 60; i++) {
      const t = i / 60;
      if (!s.wants(t)) continue;
      renderFrame(style, lay, notes, t, buf);
      s.push(cropView(rgbaFrame(buf, style.width, style.height), s.wantedRect(style.width, style.height)), t);
      pushed++;
    }
    const res = s.finish();
    const ks = s.keySeries();
    if (!ks) throw new Error('no key series');
    const used = (a: number, b: number) => Array.from(ks.times.subarray(0, ks.n)).filter((t) => t >= a && t < b).length;
    expect(res.timeline.medianFps).toBeGreaterThan(59);
    expect(res.timeline.pausedSeconds).toBeLessThan(0.05);
    expect(used(1, 3.3)).toBeGreaterThanOrEqual(137);
    expect(pushed).toBe(420);
  });
});
