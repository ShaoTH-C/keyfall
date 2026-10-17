import { describe, expect, it } from 'vitest';
import { detectKeyboard } from '../../../../src/core/vision/keyboard.ts';
import { buildPlan } from '../../../../src/core/vision/signal/plan.ts';
import { KeySampler, LaneSampler, newLaneFrame } from '../../../../src/core/vision/signal/sampler.ts';
import { createVisionSession } from '../../../../src/core/vision/session.ts';
import { cropView, i420Frame, layout, renderFrame, rgbaFrame, toI420, type SynthNote, type SynthStyle } from './synth.ts';

const style: SynthStyle = { width: 1920, height: 1080, lowest: 21, highest: 108, speed: 390, background: 'static' };
const lay = layout(style);

function notes(): SynthNote[] {
  const out: SynthNote[] = [];
  let t = 0.3;
  for (let i = 0; i < 80; i++) {
    const pitch = 40 + ((i * 7) % 40);
    out.push({ pitch, onset: t, offset: t + 0.25 + (i % 3) * 0.2, hand: pitch < 60 ? 'L' : 'R' });
    t += 0.12;
  }
  return out;
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[s.length >> 1];
}

describe('hot path at 1920x1080', () => {
  const ns = notes();
  const rgba = renderFrame(style, lay, ns, 2);
  const det = detectKeyboard([{ width: style.width, height: style.height, data: rgba }]);
  if (!det.ok) throw new Error(det.reason);
  const plan = buildPlan(det.calibration);

  it('samples lanes and keys quickly', () => {
    const lanes = new LaneSampler(plan);
    const keys = new KeySampler(plan);
    const f = newLaneFrame(plan);
    const lab = new Float32Array(plan.nKeys * 3);
    const i420 = i420Frame(toI420(rgba, style.width, style.height), style.width, style.height);
    const rgbView = rgbaFrame(rgba, style.width, style.height);
    const time = (fn: () => void) => {
      for (let i = 0; i < 5; i++) fn();
      const ms: number[] = [];
      for (let i = 0; i < 40; i++) {
        const t0 = performance.now();
        fn();
        ms.push(performance.now() - t0);
      }
      return median(ms);
    };
    const laneI420 = time(() => lanes.sample(i420, f));
    const laneRgba = time(() => lanes.sample(rgbView, f));
    const keyI420 = time(() => keys.sample(i420, lab));
    console.log(`1080p lanes ${plan.nKeys}x${plan.nBins} cells: I420 ${laneI420.toFixed(2)} ms, RGBA ${laneRgba.toFixed(2)} ms; key ROIs I420 ${keyI420.toFixed(2)} ms`);
    expect(laneI420).toBeLessThan(10);
    expect(keyI420).toBeLessThan(5);
  });

  it('pushes tracking frames well under the frame budget', () => {
    const s = createVisionSession({ learnSeconds: 2 });
    const buf = new Uint8Array(style.width * style.height * 4);
    const byPhase = new Map<string, number[]>();
    const fps = 30;
    for (let i = 0; i < 150; i++) {
      const t = i / fps;
      renderFrame(style, lay, ns, t, buf);
      if (!s.wants(t)) continue;
      const v = cropView(rgbaFrame(buf, style.width, style.height), s.wantedRect(style.width, style.height));
      const t0 = performance.now();
      const st = s.push(v, t);
      const dt = performance.now() - t0;
      const a = byPhase.get(st.phase) ?? [];
      a.push(dt);
      byPhase.set(st.phase, a);
    }
    const tracking = byPhase.get('tracking') ?? [];
    console.log([...byPhase].map(([p, a]) => `${p}: ${a.length} frames, median ${median(a).toFixed(2)} ms`).join('; '));
    expect(tracking.length).toBeGreaterThan(50);
    expect(median(tracking)).toBeLessThan(15);
  });
});
