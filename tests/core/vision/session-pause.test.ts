import { describe, expect, it } from 'vitest';
import { createVisionSession, type VisionSession } from '../../../src/core/vision/session.ts';
import { layout, renderFrame, rgbaFrame, cropView, type SynthNote, type SynthStyle } from './signal/synth.ts';
import { scoreBars } from './signal/barEval.ts';

const base: SynthStyle = {
  width: 800,
  height: 450,
  lowest: 21,
  highest: 108,
  speed: 220,
  background: 'static',
  overlay: { x: 300, y: 140, w: 90, h: 60, alpha: 0.7, from: 5 },
};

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

function drive(style: SynthStyle, notes: SynthNote[], seconds: number, videoAt: (t: number) => number = (t) => t): VisionSession {
  const lay = layout(style);
  const s = createVisionSession({ learnSeconds: 3 });
  const buf = new Uint8Array(style.width * style.height * 4);
  for (let i = 0; i < seconds * 30; i++) {
    const t = i / 30;
    if (!s.wants(t)) continue;
    renderFrame(style, lay, notes, videoAt(t), buf);
    s.push(cropView(rgbaFrame(buf, style.width, style.height), s.wantedRect(style.width, style.height)), t);
  }
  return s;
}

function late(s: VisionSession, notes: SynthNote[]) {
  const res = s.finish();
  const roll = s.roll();
  if (!roll) throw new Error('no roll');
  const est = roll.bars.map((b) => ({ pitch: res.calibration.keys[b.key].midi, onset: b.onset, offset: b.offset }));
  return { res, sc: scoreBars(notes.filter((n) => n.onset > 7.7), est) };
}

describe('pause detection needs positive evidence', () => {
  const notes = piece();

  it('keeps time through a held chord over a moving background', { timeout: 180000 }, () => {
    const { res, sc } = late(drive({ ...base, background: 'texture' }, notes, 11), notes);
    expect(res.timeline.pausedSeconds).toBeLessThan(0.05);
    expect(sc.recall).toBeGreaterThan(0.95);
    expect(Math.abs(sc.onsetBiasMs)).toBeLessThan(8);
  });

  it('keeps time through a held chord over a still background, and says so', () => {
    const { res, sc } = late(drive(base, notes, 11), notes);
    expect(res.timeline.pausedSeconds).toBeLessThan(0.05);
    expect(sc.recall).toBeGreaterThan(0.95);
    expect(Math.abs(sc.onsetBiasMs)).toBeLessThan(8);
    expect(res.warnings.join(' ')).toContain('kept as playing time');
  });

  it('still removes a real pause taken while bars move', () => {
    const videoAt = (t: number) => (t < 2.5 ? t : t < 4 ? 2.5 : t - 1.5);
    const { res, sc } = late(drive({ ...base, overlay: undefined }, notes, 12.5, videoAt), notes);
    expect(res.timeline.pausedSeconds).toBeGreaterThan(1.4);
    expect(res.timeline.pausedSeconds).toBeLessThan(1.6);
    expect(sc.recall).toBeGreaterThan(0.95);
    expect(Math.abs(sc.onsetBiasMs)).toBeLessThan(8);
  });
});
