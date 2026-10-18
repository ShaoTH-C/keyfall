import { describe, expect, it } from 'vitest';
import type { AnalysisSession, CreateSession, LiveState, VisionResult } from '../../src/core/contracts.ts';
import { DEFAULT_VISION_CONFIG } from '../../src/core/contracts.ts';
import { meanRgb, type FrameView } from '../../src/core/frame.ts';
import type { DecodedFrame } from '../../tools/eval/ffmpeg.ts';
import { runSession, stageError } from '../../tools/eval/session-run.ts';
import { blocks, rgbaToI420 } from './helpers.ts';

const W = 64;
const H = 48;
const colourAt = (frame: number) => (bx: number, by: number): [number, number, number] => [(bx * 40 + frame * 10) % 256, (by * 60) % 256, 128];

async function* frames(n: number): AsyncGenerator<DecodedFrame> {
  for (let i = 0; i < n; i++) yield { index: i, t: i / 30, width: W, height: H, format: 'i420', data: rgbaToI420(blocks(W, H, 8, colourAt(i)), W, H) };
}

function live(t: number): LiveState {
  return { phase: t < 0.2 ? 'calibrating' : 'tracking', t, videoTime: t, lit: new Uint8Array(0), frames: 0, fps: 30, speed: 0, calibration: null, recalibrated: false, warnings: [] };
}

function fakeSession(seen: { view: FrameView; t: number }[], failAt = -1): CreateSession {
  return (config) => {
    const s: AnalysisSession = {
      config: { ...DEFAULT_VISION_CONFIG, ...config },
      wants: (t) => Math.round(t * 30) % 3 !== 2,
      wantedRect: () => ({ x: 9, y: 17, w: 30, h: 13 }),
      push: (view, t) => {
        if (seen.length === failAt) throw new TypeError('boom');
        seen.push({ view, t });
        return live(t);
      },
      calibration: () => null,
      memoryBytes: () => 1234,
      finishAsync: () => Promise.resolve(s.finish()),
      finish: () => ({ notes: [], clusters: [], colorScheme: 'hands', speed: 100, speedVaries: false, direction: 1, timeline: { frames: seen.length, uniqueFrames: seen.length, seconds: 1, pausedSeconds: 0, seeks: 0, awaySeconds: 0, medianFps: 30 }, calibration: null as unknown as VisionResult['calibration'], warnings: [] }),
    };
    return s;
  };
}

describe('runSession', () => {
  it('skips unwanted frames and hands over aligned rect copies in source coordinates', async () => {
    const seen: { view: FrameView; t: number }[] = [];
    const run = await runSession(frames(12), { matrix: 'bt601', fullRange: false }, { create: fakeSession(seen) });
    expect(run.error).toBeNull();
    expect(run.result?.speed).toBe(100);
    expect(run.stats.frames).toBe(12);
    expect(run.stats.skipped).toBe(4);
    expect(run.stats.pushed).toBe(8);
    expect(run.stats.rects).toEqual([{ x: 8, y: 16, w: 32, h: 14, frames: 8 }]);
    expect(run.stats.phases).toEqual({ calibrating: 4, tracking: 4 });
    expect(run.stats.firstTracking).toBeCloseTo(6 / 30, 9);
    expect(run.stats.maxMemoryBytes).toBe(1234);
    expect(run.stats.bytesPerFrame).toBe(32 * 14 + 2 * 16 * 7);
    for (const { view, t } of seen) {
      expect(view.format).toBe('I420');
      expect([view.originX, view.originY, view.width, view.height, view.frameWidth]).toEqual([8, 16, 32, 14, W]);
      const px = [0, 0, 0];
      meanRgb(view, 16, 16, 24, 24, px);
      const want = colourAt(Math.round(t * 30))(2, 2);
      for (let k = 0; k < 3; k++) expect(Math.abs(px[k] - want[k])).toBeLessThan(3);
    }
  });

  it('reports a stub session as not implemented', async () => {
    const run = await runSession(frames(3), { matrix: 'bt601', fullRange: false }, {
      create: () => {
        throw new Error('vision session not implemented');
      },
    });
    expect(run.result).toBeNull();
    expect(run.error).toMatchObject({ status: 'not-implemented', stage: 'createSession' });
    expect(run.stats.frames).toBe(0);
  });

  it('stops at the frame that throws and keeps the stats so far', async () => {
    const seen: { view: FrameView; t: number }[] = [];
    const run = await runSession(frames(12), { matrix: 'bt601', fullRange: false }, { create: fakeSession(seen, 3) });
    expect(run.result).toBeNull();
    expect(run.error?.status).toBe('error');
    expect(run.error?.stage).toBe('push');
    expect(run.error?.message).toMatch(/^frame 4 .*boom/);
    expect(run.stats.pushed).toBe(3);
  });

  it('points at the first frame outside the harness, relative to the repo', () => {
    const e = stageError('push', new Error('x'));
    expect(e.status).toBe('error');
    expect(e.at).toContain('tests/eval/session-run.test.ts');
    expect(e.at).not.toMatch(/file:|[a-z]:[\\/]/i);
  });
});
