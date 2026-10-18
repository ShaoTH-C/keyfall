import { describe, expect, it } from 'vitest';
import { createVisionSession, type VisionSession } from '../../../src/core/vision/session.ts';
import { cropView, layout, renderFrame, rgbaFrame, type SynthNote, type SynthStyle } from './signal/synth.ts';
import { scoreBars } from './signal/barEval.ts';

const base: SynthStyle = {
  width: 800,
  height: 450,
  lowest: 21,
  highest: 108,
  speed: 220,
  background: 'static',
  danmaku: { rows: [30, 75, 120, 165, 210, 255, 300], speed: 150, w: 240, h: 22 },
};

function piece(): SynthNote[] {
  const n: SynthNote[] = [];
  const add = (pitch: number, a: number, b: number) => n.push({ pitch, onset: a, offset: b, hand: pitch < 60 ? 'L' : 'R' });
  for (let i = 0; i < 26; i++) {
    add(43 + ((i * 5) % 12), 1 + i * 0.45, 1.3 + i * 0.45);
    if (i % 2) add(67 + ((i * 7) % 12), 1.2 + i * 0.45, 1.55 + i * 0.45);
  }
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

describe('seeks under danmaku', () => {
  const notes = piece();

  it('scrolling text is not a seek, also once the waterfall empties', { timeout: 180000 }, () => {
    const s = drive({ ...base, danmaku: { ...(base.danmaku as NonNullable<SynthStyle['danmaku']>), rows: [30, 120, 210] } }, notes, 13);
    const res = s.finish();
    const roll = s.roll();
    if (!roll) throw new Error('no roll');
    expect(res.timeline.seeks).toBe(0);
    const est = roll.bars.map((b) => ({ pitch: res.calibration.keys[b.key].midi, onset: b.onset, offset: b.offset }));
    expect(scoreBars(notes.filter((n) => n.onset > 4 && n.offset < 12), est).recall).toBeGreaterThan(0.9);
  });

  it('a jump in the video is one seek', { timeout: 180000 }, () => {
    const res = drive(base, notes, 13, (t) => (t < 7 ? t : t + 3)).finish();
    expect(res.timeline.seeks).toBe(1);
    expect(drive({ ...base, danmaku: undefined }, notes, 13, (t) => (t < 7 ? t : t + 3)).finish().timeline.seeks).toBe(1);
  });
});
