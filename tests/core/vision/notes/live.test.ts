import { describe, expect, it } from 'vitest';
import { createLiveKeyTracker } from '../../../../src/core/vision/notes/index.ts';
import { makeCalibration, synthKeys, twoHandPiece } from './synth.ts';

const cal = makeCalibration();
const nKeys = cal.keys.length;

function run(overlay?: Map<number, number>) {
  const notes = twoHandPiece(14);
  const ks = synthKeys(cal, notes, { fps: 30, overlay });
  const tracker = createLiveKeyTracker(cal);
  let agree = 0;
  let total = 0;
  const wrongKeys = new Set<number>();
  for (let i = 0; i < ks.n; i++) {
    const lit = tracker.update(ks.lab.subarray(i * nKeys * 3, (i + 1) * nKeys * 3), false);
    if (i < 200) continue;
    const t = ks.times[i];
    for (let k = 0; k < nKeys; k++) {
      const m = cal.keys[k].midi;
      const want = notes.some((n) => n.pitch === m && n.onset <= t && t < n.offset) ? 1 : 0;
      total++;
      if (lit[k] === want) agree++;
      else wrongKeys.add(m);
    }
  }
  return { agree: agree / total, wrongKeys };
}

describe('live key tracker', () => {
  it('follows the key light once it has learned the idle colours', () => {
    expect(run().agree).toBeGreaterThan(0.999);
  });

  it('learns the idle colour of keys under a static overlay', () => {
    const overlay = new Map([
      [96, 0.6],
      [97, 0.6],
      [98, 0.6],
    ]);
    const r = run(overlay);
    expect(r.agree).toBeGreaterThan(0.999);
    for (const m of overlay.keys()) expect(r.wrongKeys.has(m)).toBe(false);
  });

  it('learns a type idle colour for a key it could not measure during warm-up', () => {
    const notes = [{ pitch: 60, onset: 8, offset: 9, hand: 'R' as const }];
    const ks = synthKeys(cal, notes, { fps: 30, duration: 10 });
    const tracker = createLiveKeyTracker(cal);
    const k60 = cal.keys.findIndex((k) => k.midi === 60);
    for (let i = 0; i < ks.n; i++) {
      const lab = ks.lab.slice(i * nKeys * 3, (i + 1) * nKeys * 3);
      if (i < 220) lab.fill(NaN, k60 * 3, k60 * 3 + 3);
      const lit = tracker.update(lab, false);
      const t = ks.times[i];
      if (t > 7.5 && (t < 7.95 || t > 9.05)) expect(lit[k60]).toBe(0);
      if (t > 8.05 && t < 8.95) expect(lit[k60]).toBe(1);
    }
  });

  it('holds its state through invalid frames and ignores whole-keyboard changes', () => {
    const notes = [{ pitch: 60, onset: 0, offset: 20, hand: 'R' as const }];
    const ks = synthKeys(cal, notes, { fps: 30, duration: 10, fade: [250, 256] });
    const tracker = createLiveKeyTracker(cal);
    const k60 = cal.keys.findIndex((k) => k.midi === 60);
    for (let i = 0; i < ks.n; i++) {
      const lab = ks.lab.subarray(i * nKeys * 3, (i + 1) * nKeys * 3);
      const lit = tracker.update(lab, i >= 220 && i < 230);
      if (i < 5) continue;
      expect(lit[k60]).toBe(1);
      expect(lit.reduce((s, v) => s + v, 0)).toBe(1);
    }
  });
});
