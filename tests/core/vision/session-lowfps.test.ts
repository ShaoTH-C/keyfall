import { describe, expect, it } from 'vitest';
import { createVisionSession } from '../../../src/core/vision/session.ts';
import { cropView, layout, renderFrame, rgbaFrame, type SynthNote, type SynthStyle } from './signal/synth.ts';
import { scoreBars } from './signal/barEval.ts';

const base: SynthStyle = { width: 800, height: 450, lowest: 21, highest: 108, speed: 220, background: 'static' };

function piece(): SynthNote[] {
  const n: SynthNote[] = [];
  const add = (pitch: number, a: number, b: number) => n.push({ pitch, onset: a, offset: b, hand: pitch < 60 ? 'L' : 'R' });
  for (let i = 0; i < 24; i++) {
    add(43 + ((i * 5) % 12), 1 + i * 0.45, 1.4 + i * 0.45);
    add(64 + ((i * 7) % 12), 1.2 + i * 0.45, 1.5 + i * 0.45);
  }
  return n;
}

function capture(notes: SynthNote[], fps: number, srcFps: number, seconds: number, still = 0) {
  const lay = layout(base);
  const s = createVisionSession({ learnSeconds: 3 });
  const buf = new Uint8Array(base.width * base.height * 4);
  const warnings = new Set<string>();
  for (let i = 0; i < seconds * fps; i++) {
    const t = i / fps;
    if (!s.wants(t)) continue;
    const video = t < still ? 0 : Math.floor((t - still) * srcFps) / srcFps;
    renderFrame(base, lay, notes, video, buf);
    for (const w of s.push(cropView(rgbaFrame(buf, base.width, base.height), s.wantedRect(base.width, base.height)), t).warnings) warnings.add(w);
  }
  return { res: s.finish(), roll: s.roll(), warnings };
}

describe('captures below the video frame rate', () => {
  const notes = piece();

  it('locks the speed at 13 fps of a 30 fps video', { timeout: 180000 }, () => {
    const { res, roll, warnings } = capture(notes, 13, 30, 12);
    if (!roll) throw new Error('no roll');
    expect(Math.abs(roll.speed / base.speed - 1)).toBeLessThan(0.01);
    expect([...warnings].some((w) => w.startsWith('speed not measured yet'))).toBe(false);
    const est = roll.bars.map((b) => ({ pitch: res.calibration.keys[b.key].midi, onset: b.onset, offset: b.offset }));
    const sc = scoreBars(notes.filter((n) => n.offset < 11), est);
    expect(sc.recall).toBeGreaterThan(0.9);
    expect(Math.abs(sc.onsetBiasMs - 1000 / 60)).toBeLessThan(15);
  });

  it('says why the speed is not measured while the picture stands still', { timeout: 180000 }, () => {
    const { warnings } = capture(notes, 30, 30, 9, 9);
    expect([...warnings]).toContain('speed not measured yet: the picture is not moving');
  });
});
