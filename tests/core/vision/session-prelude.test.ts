import { describe, expect, it } from 'vitest';
import { createVisionSession } from '../../../src/core/vision/session.ts';
import { cropView, drawOverlays, layout, renderFrame, rgbaFrame, type SynthNote, type SynthOverlay, type SynthStyle } from './signal/synth.ts';
import { matchNotes } from '../../../tools/eval/metrics.ts';

const base: SynthStyle = { width: 800, height: 450, lowest: 21, highest: 108, speed: 220, background: 'static' };
const PRELUDE = 3;

function piece(): SynthNote[] {
  const n: SynthNote[] = [];
  const add = (pitch: number, a: number, b: number) => n.push({ pitch, onset: a, offset: b, hand: pitch < 60 ? 'L' : 'R' });
  for (let i = 0; i < 16; i++) {
    add(45 + ((i * 5) % 12), 1 + i * 0.45, 1.4 + i * 0.45);
    add(62 + ((i * 7) % 12), 1.2 + i * 0.45, 1.5 + i * 0.45);
  }
  return n;
}

function capture(notes: SynthNote[], seconds: number) {
  const lay = layout(base);
  const s = createVisionSession({ learnSeconds: 3 });
  const buf = new Uint8Array(base.width * base.height * 4);
  const icon: SynthOverlay = { x: 700, y: lay.hitY + 12, w: 50, h: 50, rgb: [235, 240, 255], alpha: 0.9 };
  for (let i = 0; i < seconds * 30; i++) {
    const t = i / 30;
    if (!s.wants(t)) continue;
    renderFrame(base, lay, notes, Math.max(0, t - PRELUDE), buf);
    if (t < PRELUDE) {
      const bar: SynthOverlay = { x: 0, y: base.height - 28, w: base.width, h: 28, rgb: [10, 10, 14], alpha: 0.65 * Math.min(1, Math.max(0, (t - 1) / 0.5)) };
      drawOverlays(buf, base.width, [icon, bar]);
    }
    s.push(cropView(rgbaFrame(buf, base.width, base.height), s.wantedRect(base.width, base.height)), t);
  }
  return s.finish();
}

describe('before playback starts', () => {
  it('takes no notes from a paused first frame with player UI on the keys', { timeout: 180000 }, () => {
    const notes = piece();
    const res = capture(notes, 12);
    const truth = notes.map((n) => ({ ...n, onset: n.onset + PRELUDE, offset: n.offset + PRELUDE }));
    const early = res.notes.filter((n) => n.onset < PRELUDE + 0.9);
    expect(early).toEqual([]);
    const m = matchNotes(truth.filter((n) => n.offset < 11.5), res.notes.filter((n) => n.onset < 11.5), { onsetTol: 0.05 });
    expect(m.f1).toBeGreaterThan(0.95);
  });
});
