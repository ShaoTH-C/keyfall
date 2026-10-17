import fs from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { CORPUS, alive, runE2E, summarize } from '../../../spikes/capture-e2e/driver.ts';
import type { E2EReport } from '../../../spikes/capture-e2e/driver.ts';

const enabled = !!process.env.KEYFALL_SLOW && ['bili-A.mp4', 'synthesia-C.mp4'].every((f) => fs.existsSync(path.join(CORPUS, f)));

describe.skipIf(!enabled)('capture E2E (headless Chrome)', () => {
  let report: E2EReport;

  beforeAll(async () => {
    report = await runE2E({
      realWorker: { video: 'corpus/bili-A.mp4', maxSeconds: 10 },
      session: [
        { name: 'capture-bili-A', case: 'bili-A', capture: { viewport: { width: 1280, height: 720 }, seconds: 15 } },
        { name: 'capture-bili-A-end', case: 'bili-A', capture: { viewport: { width: 1280, height: 720 }, seconds: 45, untilEnd: { from: 30 } } },
      ],
    });
    process.stdout.write(`${JSON.stringify(summarize(report), null, 1)}\n`);
  }, 400_000);

  const capture = (name: string) => {
    const c = report.capture.find((x) => x.scenario === name);
    if (!c?.result.report?.host || !c.result.report.log) throw new Error(`no capture report for ${name}`);
    return { ...c, host: c.result.report.host, log: c.result.report.log };
  };
  const file = (name: string) => {
    const f = report.files.find((x) => x.scenario === name);
    if (!f?.result.report?.host || !f.result.report.log) throw new Error(`no file report for ${name}`);
    return { ...f, host: f.result.report.host, log: f.result.report.log };
  };

  it('captures the player tab at about 60 fps through the worker', () => {
    const c = capture('60fps-resize');
    expect(c.result.errors).toEqual([]);
    expect(c.start.surface).toBe('browser');
    expect(Object.keys(c.host.formats).every((f) => f === 'I420' || f === 'NV12')).toBe(true);
    const fps = (c.host.frames - 1) / (c.host.lastT - c.host.firstT);
    expect(fps).toBeGreaterThan(50);
    expect(c.host.maxOpen).toBe(1);
    expect(c.host.copyMs.p95).toBeLessThan(8);
  });

  it('copies only the wanted rect, even-aligned, and skips unwanted frames', () => {
    const c = capture('60fps-resize');
    expect(c.log.whole).toBe(30);
    expect(c.log.cropped).toBeGreaterThan(100);
    expect(c.log).toMatchObject({ misaligned: 0, uncovered: 0, overgrown: 0, outOfFrame: 0, badPlanes: 0 });
    expect(c.host.skipped).toBeGreaterThan(0.15 * c.host.frames);
    expect(c.host.skipped).toBeLessThan(0.25 * c.host.frames);
  });

  it('captures at the screen box and follows the tab resize with a fresh preview', () => {
    const c = capture('60fps-resize');
    expect(c.start.box).toEqual({ width: c.start.screen.width * c.start.screen.dpr, height: c.start.screen.height * c.start.screen.dpr });
    const sizes = Object.keys(c.log.frameSizes);
    expect(sizes[0]).toBe(`${c.start.box.width}x${c.start.box.height}`);
    expect(sizes.some((s) => Number(s.split('x')[0]) < c.start.box.width)).toBe(true);
    expect(c.host.sizeChanges).toBeGreaterThanOrEqual(1);
    expect(c.result.calibrations.length).toBeGreaterThanOrEqual(2);
    for (const cal of c.result.calibrations) {
      expect(cal.preview).not.toBeNull();
      expect(cal.preview?.width).toBeLessThanOrEqual(640);
    }
  });

  it('throttles live states to about 10 Hz and reports the session phases', () => {
    const c = capture('60fps-resize');
    const live = c.result.live;
    const rate = (live.length - 1) / ((live[live.length - 1].at - live[0].at) / 1000);
    expect(rate).toBeGreaterThan(7);
    expect(rate).toBeLessThan(12);
    const phases = c.result.phases.map((p) => p.phase);
    expect(phases.slice(0, 2)).toEqual(['calibrating', 'tracking']);
    expect(phases.slice(-2)).toEqual(['analyzing', 'done']);
    expect(c.result.vision?.frames).toBe(c.host.pushed);
  });

  it('gets unprocessed tab audio when asked', () => {
    const c = capture('30fps-track-end');
    expect(c.start.audio).toMatchObject({ echoCancellation: false, noiseSuppression: false, autoGainControl: false });
  });

  it('finishes by itself when the captured track ends', () => {
    const c = capture('30fps-track-end');
    expect(c.result.errors).toEqual([]);
    const fps = (c.host.frames - 1) / (c.host.lastT - c.host.firstT);
    expect(fps).toBeGreaterThan(20);
    expect(fps).toBeLessThan(40);
    expect(c.result.phases.map((p) => p.phase).slice(-3)).toEqual(['ended', 'analyzing', 'done']);
    expect(c.result.vision).not.toBeNull();
  });

  it('decodes every frame of a file in order, by container time, with progress', () => {
    const f = file('bili-A');
    expect(f.result.errors).toEqual([]);
    expect(f.log.pushes).toBe(f.frames);
    const t = f.log.times;
    expect(t[0]).toBe(0);
    expect(t.every((x, i) => i === 0 || x > t[i - 1])).toBe(true);
    for (let i = 1; i < t.length; i++) expect(t[i] - t[i - 1]).toBeCloseTo(1 / 30, 4);
    expect(f.result.progress.monotonic).toBe(true);
    expect(f.result.progress.n).toBeGreaterThanOrEqual(2);
    expect(f.result.progress.last?.done).toBeCloseTo(f.result.progress.last?.total ?? NaN, 6);
    expect(f.result.phases.map((p) => p.phase)).toEqual(['decoding', 'analyzing', 'done']);
    expect(f.log).toMatchObject({ misaligned: 0, uncovered: 0, overgrown: 0, badPlanes: 0 });
    expect(f.host.maxOpen).toBe(1);
    expect(f.fps).toBeGreaterThan(60);
  });

  it('reads the same pixels as ffmpeg', () => {
    const f = file('bili-A');
    if (!f.colors) return;
    expect(f.colors.length).toBeGreaterThanOrEqual(5);
    // untagged video: Chrome says bt709, ffmpeg bt601
    for (const c of f.colors) expect(c.maxYuvDiff).toBeLessThan(2);
    for (const c of f.colors) expect(c.maxDiff).toBeLessThan(8);
    for (const c of f.colors) {
      for (const sad of [c.colSad, c.rowSad]) {
        expect(sad[2]).toBe(Math.min(...sad));
        expect(sad[2]).toBeLessThan(0.5 * Math.min(sad[1], sad[3]));
      }
    }
  });

  it('prefers the software decoder and still works with the hardware one', () => {
    expect(file('bili-A').host.decoder).toBe('prefer-software');
    const hw = file('bili-A-hardware');
    expect(hw.host.decoder).toBe('prefer-hardware');
    expect(hw.result.errors).toEqual([]);
    expect(hw.log.pushes).toBe(300);
    expect(hw.log.badPlanes).toBe(0);
  });

  it('copies whole frames when the session asks for them', () => {
    const f = file('synthesia-C-whole');
    expect(f.result.errors).toEqual([]);
    expect(f.log.pushes).toBe(f.frames);
    expect(f.log.cropped).toBe(0);
    expect(f.log.badPlanes).toBe(0);
  });

  it('builds the production worker and analyses a file with the real session', () => {
    const real = report.real;
    if (!real || 'error' in real) throw new Error(real ? real.error : 'no real-worker run');
    expect(real.result.errors).toEqual([]);
    expect(real.result.phases.map((p) => p.phase)).toEqual(['decoding', 'analyzing', 'done']);
    expect(real.result.vision?.frames).toBe(300);
    expect(real.result.vision?.notes.length).toBeGreaterThan(30);
  });

  it('captures a tab through the real session and finds its notes', () => {
    const s = report.session.find((x) => x.scenario === 'capture-bili-A');
    if (!s?.result.report?.host) throw new Error('no real-session capture');
    const host = s.result.report.host;
    expect(s.result.errors).toEqual([]);
    expect(s.result.calibrations[0]).toMatchObject({ keys: 88, lowest: 21 });
    expect(s.result.phases.map((p) => p.phase)).toEqual(expect.arrayContaining(['learning', 'tracking', 'analyzing', 'done']));
    expect(host.maxOpen).toBe(1);
    expect(host.frames / (host.lastT - host.firstT)).toBeGreaterThan(25);
    expect(s.score?.f1).toBeGreaterThan(0.85);
  });

  it('keeps feeding the session after the video stops, and finishes 5 s after it says ended', () => {
    const s = report.session.find((x) => x.scenario === 'capture-bili-A-end');
    if (!s?.result.report?.host) throw new Error('no end-of-video capture');
    expect(s.result.errors).toEqual([]);
    expect(s.result.report.host.refreshes).toBeGreaterThanOrEqual(5);
    expect(s.result.vision?.warnings.join('\n') ?? '').not.toMatch(/timestamps not increasing/);
    const phases = s.result.phases;
    const names = phases.map((p) => p.phase);
    if (s.result.autoTimedOut) {
      expect(names.slice(-3)).toEqual(['paused', 'analyzing', 'done']);
      return;
    }
    expect(names.slice(-3)).toEqual(['ended', 'analyzing', 'done']);
    const wait = phases[phases.length - 2].at - phases[phases.length - 3].at;
    expect(wait).toBeGreaterThan(4500);
    expect(wait).toBeLessThan(8000);
    expect(s.result.vision?.notes.length).toBeGreaterThan(20);
  });

  it('closes the browser it started', () => {
    expect(report.pid).not.toBeNull();
    expect(alive(report.pid as number)).toBe(false);
  });
});
