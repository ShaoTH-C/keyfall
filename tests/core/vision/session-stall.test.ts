import { describe, expect, it } from 'vitest';
import { createVisionSession } from '../../../src/core/vision/session.ts';
import type { VisionConfig } from '../../../src/core/contracts.ts';
import type { FrameView } from '../../../src/core/frame.ts';
import { cropView, layout, renderFrame, rgbaFrame, type SynthNote, type SynthStyle } from './signal/synth.ts';
import { scoreBars } from './signal/barEval.ts';

const base: SynthStyle = { width: 800, height: 450, lowest: 21, highest: 108, speed: 220, background: 'static' };

function piece(): SynthNote[] {
  const n: SynthNote[] = [];
  const add = (pitch: number, a: number, b: number) => n.push({ pitch, onset: a, offset: b, hand: pitch < 60 ? 'L' : 'R' });
  for (let i = 0; i < 8; i++) {
    add(48 + ((i * 5) % 12), 1 + i * 0.4, 1.35 + i * 0.4);
    add(64 + ((i * 7) % 12), 1.2 + i * 0.4, 1.5 + i * 0.4);
  }
  for (const p of [45, 52, 57, 69]) add(p, 4.6, 7.8);
  for (let i = 0; i < 8; i++) add(60 + ((i * 3) % 12), 7.8 + i * 0.3, 8.05 + i * 0.3);
  return n;
}

function capture(notes: SynthNote[], at: number, pause: number, seconds: number, config: Partial<VisionConfig> = {}) {
  const lay = layout(base);
  const s = createVisionSession({ learnSeconds: 3, ...config });
  const buf = new Uint8Array(base.width * base.height * 4);
  let last: FrameView | null = null;
  let lastT = 0;
  const phases = new Set<string>();
  for (let i = 0; i < seconds * 30; i++) {
    const t = i / 30;
    if (t >= at && t < at + pause) {
      if (last && t - lastT >= 1) {
        phases.add(s.push(last, t).phase);
        lastT = t;
      }
      continue;
    }
    if (!s.wants(t)) continue;
    renderFrame(base, lay, notes, t < at ? t : t - pause, buf);
    last = cropView(rgbaFrame(buf, base.width, base.height), s.wantedRect(base.width, base.height));
    lastT = t;
    phases.add(s.push(last, t).phase);
  }
  return { res: s.finish(), roll: s.roll(), phases };
}

describe('a capture that stops delivering frames is paused', () => {
  const notes = piece();

  it('cuts a pause inside a held chord', { timeout: 180000 }, () => {
    const { res, roll, phases } = capture(notes, 6, 5, 16);
    expect(res.timeline.pausedSeconds).toBeGreaterThan(4.8);
    expect(res.timeline.pausedSeconds).toBeLessThan(5.1);
    expect(phases.has('paused')).toBe(true);
    if (!roll) throw new Error('no roll');
    const est = roll.bars.map((b) => ({ pitch: res.calibration.keys[b.key].midi, onset: b.onset, offset: b.offset }));
    const sc = scoreBars(notes.filter((n) => n.onset > 7.7), est);
    expect(sc.recall).toBeGreaterThan(0.95);
    expect(Math.abs(sc.onsetBiasMs)).toBeLessThan(10);
    const chord = res.notes.filter((n) => n.pitch === 57 && n.onset > 4 && n.onset < 5);
    expect(chord.length).toBe(1);
    expect(Math.abs(chord[0].offset - chord[0].onset - 3.2)).toBeLessThan(0.1);
  });

  it('cuts a pause in a rest', { timeout: 180000 }, () => {
    const rest = notes.filter((n) => n.onset < 4 || n.onset > 7.7).map((n) => (n.onset > 7.7 ? { ...n, onset: n.onset + 2, offset: n.offset + 2 } : n));
    const { res, roll } = capture(rest, 6.5, 3, 16);
    expect(res.timeline.pausedSeconds).toBeGreaterThan(2.8);
    expect(res.timeline.pausedSeconds).toBeLessThan(3.1);
    if (!roll) throw new Error('no roll');
    const est = roll.bars.map((b) => ({ pitch: res.calibration.keys[b.key].midi, onset: b.onset, offset: b.offset }));
    expect(scoreBars(rest.filter((n) => n.onset > 9), est).recall).toBeGreaterThan(0.95);
  });

  it('never pauses a file', { timeout: 180000 }, () => {
    const { res } = capture(notes, 6, 5, 16, { source: 'file' });
    expect(res.timeline.pausedSeconds).toBe(0);
  });
});
