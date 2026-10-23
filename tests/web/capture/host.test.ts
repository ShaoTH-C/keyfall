import { describe, expect, it } from 'vitest';
import type { AnalysisSession, Loudness, NoteInput, ScoreDraft, ScoreOptions, ScoreResult, VisionConfig } from '../../../src/core/contracts.ts';
import { importScore } from '../../../src/core/import/index.ts';
import { noteOff, noteOn, tempo, timeSignature, writeSmf } from '../../../src/core/midi/smf.ts';
import type { SmfEvent } from '../../../src/core/midi/smf.ts';
import { prepareScore, renderDraft } from '../../../src/core/notation/index.ts';
import type { FromAnalysis, ToAnalysis } from '../../../src/web/protocol.ts';
import { notesMessage } from '../../../src/web/ui/session.ts';
import type { FrameSource, TimedFrame } from '../../../src/web/worker/frames.ts';
import { createAnalysisHost } from '../../../src/web/worker/host.ts';
import type { HostDeps } from '../../../src/web/worker/host.ts';
import { FLOOR_DB } from '../../../src/web/worker/loudness.ts';
import type { AudioSource } from '../../../src/web/worker/loudness.ts';
import { FakeChunk, chunksOf } from './fake-audio.ts';
import { FakeFrame, frameStream, quadImage, until } from './fake-frame.ts';
import type { Rgb } from './fake-frame.ts';
import { createFakeSession, emptyLog, fakeCalibration } from './fake-session.ts';
import type { FakeSessionOptions } from './fake-session.ts';

const COLORS: [Rgb, Rgb, Rgb, Rgb] = [
  [230, 190, 40],
  [40, 120, 230],
  [20, 20, 30],
  [245, 245, 245],
];
const T0 = 1_700_000_000_000; // µs, absolute

function frames(n: number, opts: { format?: VideoPixelFormat; w?: number; h?: number; dtUs?: number; ts?: (i: number) => number } = {}): FakeFrame[] {
  const image = quadImage(opts.w ?? 64, opts.h ?? 48, COLORS);
  return Array.from({ length: n }, (_, i) => new FakeFrame({ image, format: opts.format ?? 'NV12', timestamp: opts.ts ? opts.ts(i) : T0 + i * (opts.dtUs ?? 16667) }));
}

function setup(sessionOpts: FakeSessionOptions = {}, over: Partial<HostDeps> = {}) {
  const msgs: FromAnalysis[] = [];
  const log = emptyLog();
  const clock = { t: 0 };
  const scored: { notes: NoteInput[]; opts: ScoreOptions; loudness?: Loudness; handPrior?: Float32Array; warnings: string[] }[] = [];
  const sessions: AnalysisSession[] = [];
  const timers = new Set<() => void>();
  const host = createAnalysisHost({
    every: (fn) => {
      timers.add(fn);
      return () => timers.delete(fn);
    },
    post: (m) => msgs.push(structuredClone(m)),
    createSession: (cfg: Partial<VisionConfig>) => {
      const s = createFakeSession(cfg, sessionOpts, log);
      sessions.push(s);
      return s;
    },
    prepareScore: (source, opts) => {
      const warnings: string[] = [];
      scored.push({ notes: source.notes, opts, loudness: source.loudness, handPrior: source.handPrior, warnings });
      return { opts, source, warnings } as unknown as ScoreDraft;
    },
    renderDraft: (d) => ({ summary: { notes: d.source.notes.length } }) as unknown as ScoreResult,
    openFile: () => Promise.reject(new Error('no file source in this test')),
    now: () => clock.t,
    ...over,
  });
  const types = () => msgs.map((m) => (m.type === 'phase' ? `phase:${m.phase}` : m.type));
  const ofType = <K extends FromAnalysis['type']>(k: K) => msgs.filter((m): m is Extract<FromAnalysis, { type: K }> => m.type === k);
  const tick = async (ms: number) => {
    clock.t += ms;
    for (const fn of [...timers]) fn();
    await new Promise((r) => setTimeout(r, 0));
  };
  return { host, msgs, log, clock, scored, sessions, types, ofType, tick, timers };
}

function gatedStream(frames: FakeFrame[]) {
  let i = 0;
  let release = () => {};
  const stream = new ReadableStream<FakeFrame>(
    {
      pull(ctrl) {
        return new Promise<void>((resolve) => {
          release = () => {
            ctrl.enqueue(frames[i++]);
            resolve();
          };
        });
      },
    },
    { highWaterMark: 0 },
  );
  return { stream, next: () => release() };
}

function capture(stream: ReadableStream<FakeFrame>, config: Partial<VisionConfig> = {}): ToAnalysis {
  return { type: 'start-capture', readable: stream as unknown as ReadableStream<VideoFrame>, label: 'KEYFALL-PLAYER', surface: 'browser', config };
}

function fileSource(list: FakeFrame[], times: number[], info: Partial<FrameSource['info']> = {}) {
  const calls: { end?: number; signal?: AbortSignal }[] = [];
  let closed = 0;
  const src: FrameSource = {
    info: { duration: times[times.length - 1] + 1 / 30, start: times[0], width: 64, height: 48, codec: 'avc', rotation: 0, yuv: { matrix: 'bt601', fullRange: false }, decoder: 'prefer-software', ...info },
    async *frames(opts): AsyncGenerator<TimedFrame> {
      calls.push(opts);
      for (let i = 0; i < list.length; i++) {
        if (opts.signal?.aborted) return;
        yield { frame: list[i], t: times[i] };
      }
    },
    close: () => {
      closed++;
    },
  };
  return { src, calls, closed: () => closed };
}

describe('analysis host: capture', () => {
  it('posts the live notes about twice a second while tracking, when the session has them', async () => {
    const list = frames(40);
    const note = { key: 39, onset: 0.1, offset: 0.4, hand: 'R' as const, cluster: 1, confidence: 0.9 };
    const ctx = setup({ calibrateAt: 3, liveNotes: () => [note] });
    const { stream } = frameStream(list, { onPull: () => (ctx.clock.t += 16.7) });
    await ctx.host.handle(capture(stream));
    await until(() => ctx.types().includes('phase:done'));
    const posted = ctx.ofType('live-notes');
    expect(posted.length).toBeGreaterThanOrEqual(1);
    expect(posted.length).toBeLessThanOrEqual(3);
    expect(posted[0].notes).toEqual([note]);
    expect(posted[0].t).toBeGreaterThanOrEqual(0);
    const t = ctx.types();
    expect(t.indexOf('live-notes')).toBeGreaterThan(t.indexOf('phase:tracking'));
    const plain = setup({ calibrateAt: 3 });
    const { stream: s2 } = frameStream(frames(20), { onPull: () => (plain.clock.t += 16.7) });
    await plain.host.handle(capture(s2));
    await until(() => plain.types().includes('phase:done'));
    expect(plain.ofType('live-notes')).toHaveLength(0);
  });

  it('copies the wanted rect, closes every frame and reports phases, calibration and throttled live states', async () => {
    const list = frames(40);
    const ctx = setup({ calibrateAt: 3, rect: (_w, _h, i) => (i < 3 ? null : { x: 5.5, y: 11, w: 30.2, h: 20 }), probes: [{ x: 8, y: 12, w: 20, h: 8 }], probeEvery: 1 });
    const { stream } = frameStream(list, { onPull: () => (ctx.clock.t += 16.7) });
    await ctx.host.handle(capture(stream));
    await until(() => ctx.types().includes('phase:done'));

    expect(list.every((f) => f.closes === 1)).toBe(true);
    expect(ctx.host.stats()).toMatchObject({ kind: 'capture', frames: 40, pushed: 40, maxOpen: 1, failed: 0, sizeChanges: 0 });
    expect(ctx.log.times[0]).toBe(0);
    expect(ctx.log.times[1]).toBeCloseTo(0.016667, 6);
    expect(ctx.log.whole).toBe(3);
    expect(ctx.log.cropped).toBe(37);
    expect(ctx.log).toMatchObject({ misaligned: 0, uncovered: 0, overgrown: 0, outOfFrame: 0, badPlanes: 0 });
    expect(list[10].rects[0]).toEqual({ x: 4, y: 10, width: 32, height: 22 });
    for (const p of ctx.log.probes) for (let c = 0; c < 3; c++) expect(Math.abs(p.rgb[0][c] - COLORS[0][c])).toBeLessThanOrEqual(2);

    const t = ctx.types();
    expect(t[0]).toBe('source');
    expect(t.slice(-4)).toEqual(['phase:ended', 'phase:analyzing', 'vision', 'phase:done']);
    expect(t.filter((x) => x.startsWith('phase:')).slice(0, 2)).toEqual(['phase:calibrating', 'phase:tracking']);
    const live = ctx.ofType('live').length;
    expect(live).toBeGreaterThanOrEqual(7);
    expect(live).toBeLessThanOrEqual(9);
    const cal = ctx.ofType('calibration');
    expect(cal).toHaveLength(1);
    expect(cal[0].preview).toMatchObject({ width: 64, height: 48 });
    expect(cal[0].calibration.frameWidth).toBe(64);
    const vision = ctx.ofType('vision')[0].result;
    expect(vision.timeline.frames).toBe(40);
    expect(ctx.log.finished).toBe(1);
  });

  it('takes the preview from a separate full copy when the session asked for a crop', async () => {
    const list = frames(3);
    const ctx = setup({ calibrateAt: 1, rect: () => ({ x: 0, y: 30, w: 64, h: 10 }) });
    await ctx.host.handle(capture(frameStream(list).stream));
    await until(() => ctx.types().includes('phase:done'));
    expect(ctx.ofType('calibration')[0].preview).toMatchObject({ width: 64, height: 48 });
    expect(list[1].rects).toEqual([
      { x: 0, y: 30, width: 64, height: 10 },
      { x: 0, y: 0, width: 64, height: 48 },
    ]);
  });

  it('drops unwanted frames without copying them', async () => {
    const list = frames(10);
    const ctx = setup({ wants: (_t, i) => i % 3 !== 2 });
    await ctx.host.handle(capture(frameStream(list).stream));
    await until(() => ctx.types().includes('phase:done'));
    expect(list.filter((f) => f.copies === 0)).toHaveLength(3);
    expect(list.every((f) => f.closes === 1)).toBe(true);
    expect(ctx.host.stats()).toMatchObject({ skipped: 3, pushed: 7 });
  });

  it('drops frames whose timestamps do not increase', async () => {
    const ts = [0, 16667, 16667, 10000, 33333, 50000];
    const list = frames(ts.length, { ts: (i) => T0 + ts[i] });
    const ctx = setup();
    await ctx.host.handle(capture(frameStream(list).stream));
    await until(() => ctx.types().includes('phase:done'));
    expect(ctx.log.times).toEqual([0, 0.016667, 0.033333, 0.05]);
    expect(ctx.ofType('vision')[0].result.warnings.join('\n')).toMatch(/2 frames dropped/);
  });

  it('follows frame size changes', async () => {
    const list = [...frames(4), ...frames(4, { w: 96, h: 54, ts: (i) => T0 + (4 + i) * 16667 })];
    const ctx = setup({ calibrateAt: 0, rect: (w, h) => ({ x: 1, y: h / 2 + 1, w: w - 3, h: h / 4 }) });
    await ctx.host.handle(capture(frameStream(list).stream));
    await until(() => ctx.types().includes('phase:done'));
    expect(ctx.log.frameSizes).toEqual({ '64x48': 4, '96x54': 4 });
    expect(ctx.log).toMatchObject({ uncovered: 0, overgrown: 0, outOfFrame: 0, misaligned: 0 });
    expect(ctx.host.stats()?.sizeChanges).toBe(1);
    expect(ctx.ofType('calibration').map((m) => m.calibration.frameWidth)).toEqual([64, 96]);
    expect(ctx.ofType('vision')[0].result.warnings.join('\n')).toMatch(/frame size changed 1 times \(last 96x54\)/);
  });

  for (const format of ['I420', 'I420A', 'RGBA', 'BGRX', 'I422'] as VideoPixelFormat[]) {
    it(`reads ${format} frames`, async () => {
      const list = frames(2, { format });
      const ctx = setup({ rect: () => ({ x: 33, y: 25, w: 20, h: 12 }), probes: [{ x: 36, y: 28, w: 10, h: 6 }], probeEvery: 1 });
      await ctx.host.handle(capture(frameStream(list).stream));
      await until(() => ctx.types().includes('phase:done'));
      expect(ctx.log.formats).toEqual({ [format === 'I420A' ? 'I420' : format === 'I422' ? 'RGBX' : format]: 2 });
      for (let c = 0; c < 3; c++) expect(Math.abs(ctx.log.probes[1].rgb[0][c] - COLORS[3][c])).toBeLessThanOrEqual(2);
    });
  }

  it('stop ends the stream and still builds the result', async () => {
    const list = frames(5);
    const src = frameStream(list, { holdOpen: true });
    const ctx = setup();
    await ctx.host.handle(capture(src.stream));
    await until(() => ctx.log.pushes === 5);
    await ctx.host.handle({ type: 'stop' });
    expect(src.cancelled()).toBe(true);
    expect(ctx.types().slice(-3)).toEqual(['phase:analyzing', 'vision', 'phase:done']);
    expect(ctx.types()).not.toContain('phase:ended');
  });

  it('finishes a capture whose session stays ended for 5 s, not one that resumes', async () => {
    const src = frameStream(frames(60, { dtUs: 500_000 }), { holdOpen: true });
    const ctx = setup({ calibrateAt: 0, phase: (i) => ((i >= 4 && i < 6) || i >= 10 ? 'ended' : undefined) });
    await ctx.host.handle(capture(src.stream));
    await until(() => ctx.types().includes('phase:done'));
    expect(src.cancelled()).toBe(true);
    expect(ctx.log.pushes).toBe(21);
    expect(ctx.types().filter((x) => x.startsWith('phase:'))).toEqual(['phase:tracking', 'phase:ended', 'phase:tracking', 'phase:ended', 'phase:analyzing', 'phase:done']);
    expect(ctx.ofType('vision')).toHaveLength(1);
  });

  it('repeats the last copy while a static tab sends nothing, so the session can see the end', async () => {
    const list = frames(4, { dtUs: 500_000 });
    const ctx = setup({ calibrateAt: 0, rect: () => ({ x: 4, y: 20, w: 40, h: 20 }), phase: (i) => (i >= 5 ? 'ended' : undefined) });
    const { stream, cancelled } = frameStream(list, { holdOpen: true, onPull: (i) => (ctx.clock.t = i * 500) });
    await ctx.host.handle(capture(stream));
    await until(() => ctx.log.pushes === 4);
    await ctx.tick(500);
    expect(ctx.log.pushes).toBe(4);
    for (let k = 0; k < 7 && !ctx.types().includes('phase:done'); k++) await ctx.tick(1000);
    await until(() => ctx.types().includes('phase:done'));
    expect(cancelled()).toBe(true);
    expect(ctx.host.stats()?.refreshes).toBe(7);
    expect(ctx.log.times.slice(4).map((t) => Number(t.toFixed(3)))).toEqual([2.75, 3.75, 4.75, 5.75, 6.75, 7.75, 8.75]);
    expect(ctx.log).toMatchObject({ uncovered: 0, badPlanes: 0 });
    expect(ctx.types().filter((x) => x.startsWith('phase:'))).toEqual(['phase:tracking', 'phase:ended', 'phase:analyzing', 'phase:done']);
    expect(ctx.timers.size).toBe(0);
  });

  it('repeats only a copy that serves the current request, and real frames take over again', async () => {
    const ts = [0, 500_000, 1_000_000, 3_000_000];
    const list = frames(4, { ts: (i) => T0 + ts[i] });
    const ctx = setup({ rect: (_w, _h, i) => (i < 2 ? { x: 0, y: 30, w: 64, h: 10 } : null) });
    const g = gatedStream(list);
    await ctx.host.handle(capture(g.stream));
    g.next();
    await until(() => ctx.log.pushes === 1);
    ctx.clock.t = 500;
    g.next();
    await until(() => ctx.log.pushes === 2);
    await ctx.tick(1500);
    await ctx.tick(1000);
    expect(ctx.log.pushes).toBe(2);
    ctx.clock.t = 4000;
    g.next();
    await until(() => ctx.log.pushes === 3);
    await ctx.tick(1000);
    expect(ctx.log.pushes).toBe(4);
    expect(ctx.log.times[3]).toBeCloseTo(1.75, 9);
    ctx.clock.t = 6000;
    g.next();
    await until(() => ctx.log.pushes === 5);
    expect(ctx.log.times[4]).toBe(3);
    expect(ctx.host.stats()).toMatchObject({ refreshes: 1, nonMonotonic: 0 });
    await ctx.host.handle({ type: 'stop' });
  });

  it('does not overtake frames that queued up during a long push', async () => {
    const list = frames(6);
    const ctx = setup({ onPush: (i) => i === 2 && (ctx.clock.t += 1200) });
    const g = gatedStream(list);
    await ctx.host.handle(capture(g.stream));
    for (let i = 0; i < 3; i++) {
      g.next();
      await until(() => ctx.log.pushes === i + 1);
    }
    await ctx.tick(250);
    for (let i = 3; i < 6; i++) {
      g.next();
      await until(() => ctx.log.pushes === i + 1);
    }
    expect(ctx.host.stats()).toMatchObject({ refreshes: 0, nonMonotonic: 0, pushed: 6 });
    await ctx.host.handle({ type: 'stop' });
  });

  it('handles messages in order: a score sent right after stop gets the new result', async () => {
    const src = frameStream(frames(5), { holdOpen: true });
    const ctx = setup();
    await ctx.host.handle(capture(src.stream));
    await until(() => ctx.log.pushes === 5);
    await Promise.all([ctx.host.handle({ type: 'stop' }), ctx.host.handle({ type: 'score', options: { title: 'x' } })]);
    expect(ctx.ofType('error')).toEqual([]);
    expect(ctx.types().slice(-6)).toEqual(['phase:analyzing', 'vision', 'phase:done', 'phase:scoring', 'score', 'phase:done']);
  });

  it('cancel discards the run', async () => {
    const src = frameStream(frames(5), { holdOpen: true });
    const ctx = setup();
    await ctx.host.handle(capture(src.stream));
    await until(() => ctx.log.pushes === 5);
    await ctx.host.handle({ type: 'cancel' });
    expect(src.cancelled()).toBe(true);
    expect(ctx.types()).not.toContain('vision');
    expect(ctx.msgs[ctx.msgs.length - 1]).toEqual({ type: 'phase', phase: 'ended', message: 'cancelled' });
    expect(ctx.log.finished).toBe(0);
  });

  it('a new start cancels the running one', async () => {
    const first = frameStream(frames(3), { holdOpen: true });
    const ctx = setup();
    await ctx.host.handle(capture(first.stream));
    await until(() => ctx.log.pushes === 3);
    await ctx.host.handle(capture(frameStream(frames(4)).stream));
    await until(() => ctx.types().includes('phase:done'));
    expect(first.cancelled()).toBe(true);
    expect(ctx.ofType('vision')).toHaveLength(1);
    expect(ctx.ofType('source')).toHaveLength(2);
  });

  it('keeps going over isolated push failures and reports them', async () => {
    const list = frames(10);
    const ctx = setup({ throwAt: (i) => i === 2 || i === 5 });
    await ctx.host.handle(capture(frameStream(list).stream));
    await until(() => ctx.types().includes('phase:done'));
    expect(ctx.ofType('error')).toHaveLength(0);
    expect(list.every((f) => f.closes === 1)).toBe(true);
    expect(ctx.ofType('vision')[0].result.warnings.join('\n')).toMatch(/2 frames failed in analysis \(first: fake push failure at 2\)/);
  });

  it('gives up after 30 failures in a row, keeping what it has', async () => {
    const src = frameStream(frames(60), { holdOpen: true });
    const ctx = setup({ throwAt: (i) => i >= 5 });
    await ctx.host.handle(capture(src.stream));
    await until(() => ctx.types().includes('phase:done'));
    expect(src.cancelled()).toBe(true);
    const err = ctx.ofType('error');
    expect(err).toHaveLength(1);
    expect(err[0].message).toMatch(/30 frames in a row failed; first: fake push failure at 5/);
    expect(err[0].detail).toMatch(/fake push failure/);
    expect(ctx.ofType('vision')[0].result.timeline.frames).toBe(5);
  });

  it('reports a session that cannot be created and releases the stream', async () => {
    const src = frameStream(frames(2));
    const ctx = setup({}, { createSession: () => { throw new Error('vision session not implemented'); } });
    await ctx.host.handle(capture(src.stream));
    await until(() => src.cancelled());
    expect(ctx.msgs).toEqual([expect.objectContaining({ type: 'error', message: 'could not start the analysis: vision session not implemented' })]);
  });

  it('reports a capture that ends before any frame', async () => {
    const ctx = setup();
    await ctx.host.handle(capture(frameStream<FakeFrame>([]).stream));
    await until(() => ctx.types().includes('error'));
    expect(ctx.ofType('error')[0].message).toBe('no frames were analysed');
  });

  it('set-calibration restarts the session with the manual calibration', async () => {
    const src = frameStream(frames(6), { holdOpen: true });
    const ctx = setup({ calibrateAt: 0 });
    await ctx.host.handle(capture(src.stream));
    await until(() => ctx.log.pushes === 6);
    const manual = fakeCalibration(64, 48, 'manual');
    await ctx.host.handle({ type: 'set-calibration', calibration: manual });
    expect(ctx.sessions).toHaveLength(2);
    expect(ctx.log.configs[1].calibration).toEqual(manual);
    expect(ctx.ofType('calibration').map((m) => m.calibration.source)).toEqual(['auto', 'manual']);
    await ctx.host.handle({ type: 'stop' });
    expect(ctx.ofType('vision')[0].result.warnings.join('\n')).toMatch(/calibration replaced/);
  });
});

describe('analysis host: file', () => {
  it('decodes by container time, forces 1x playback and reports progress', async () => {
    const list = frames(30, { format: 'I420' }).map((f) => new FakeFrame({ image: f.image, format: 'I420', timestamp: f.timestamp, colorSpace: { matrix: null, fullRange: null } }));
    const times = list.map((_, i) => 0.5 + i / 30);
    const fs = fileSource(list, times);
    const ctx = setup({}, { openFile: async () => fs.src });
    const onPull = () => (ctx.clock.t += 7);
    let n = 0;
    const src = fs.src;
    const frames0 = src.frames.bind(src);
    src.frames = async function* (opts) {
      for await (const f of frames0(opts)) {
        onPull();
        n++;
        yield f;
      }
    };
    await ctx.host.handle({ type: 'start-file', file: new File([new Uint8Array(10)], 'piece.mp4'), config: { playbackRate: 0.5, maxSeconds: 600 } });
    await until(() => ctx.types().includes('phase:done'));
    expect(n).toBe(30);
    expect(ctx.log.configs[0].playbackRate).toBe(1);
    expect(fs.calls[0].end).toBeCloseTo(600.5, 9);
    expect(fs.closed()).toBe(1);
    expect(ctx.log.times[0]).toBe(0.5);
    expect(ctx.log.matrices).toEqual({ 'bt601/limited': 30 });
    expect(list.every((f) => f.closes === 1)).toBe(true);
    const t = ctx.types();
    expect(t.slice(0, 2)).toEqual(['source', 'phase:decoding']);
    expect(t.slice(-3)).toEqual(['phase:analyzing', 'vision', 'phase:done']);
    expect(t).not.toContain('phase:calibrating');
    expect(ctx.msgs[0]).toEqual({ type: 'source', info: { kind: 'file', name: 'piece.mp4', size: 10, duration: times[29] + 1 / 30, audio: false } });
    const progress = ctx.ofType('progress');
    expect(progress.length).toBeGreaterThanOrEqual(3);
    expect(progress.length).toBeLessThanOrEqual(5);
    expect(progress[progress.length - 1].done).toBeCloseTo(progress[progress.length - 1].total, 9);
    for (let i = 1; i < progress.length; i++) expect(progress[i].done).toBeGreaterThanOrEqual(progress[i - 1].done);
  });

  it('stop before the first frame reports no frames, not a bogus progress', async () => {
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const fs = fileSource(frames(3), [0, 0.1, 0.2]);
    const ctx = setup({}, {
      openFile: async () => {
        await gate;
        return fs.src;
      },
    });
    await ctx.host.handle({ type: 'start-file', file: new File([], 'x.mp4'), config: {} });
    const stopped = ctx.host.handle({ type: 'stop' });
    release();
    await stopped;
    expect(ctx.ofType('progress')).toEqual([{ type: 'progress', done: 0, total: 0.2 + 1 / 30 }]);
    expect(ctx.ofType('error').map((m) => m.message)).toEqual(['no frames were analysed']);
    expect(fs.closed()).toBe(1);
  });

  it('caps decoding at maxSeconds and warns about rotation', async () => {
    const list = frames(3);
    const fs = fileSource(list, [0, 1, 2], { rotation: 90, duration: 3000 });
    const ctx = setup({}, { openFile: async () => fs.src });
    await ctx.host.handle({ type: 'start-file', file: new File([], 'x.mp4'), config: {} });
    await until(() => ctx.types().includes('phase:done'));
    expect(fs.calls[0].end).toBe(1800);
    expect(ctx.ofType('progress').pop()).toEqual({ type: 'progress', done: 1800, total: 1800 });
    expect(ctx.ofType('vision')[0].result.warnings.join('\n')).toMatch(/90 degree rotation/);
  });

  it('reports files it cannot open once', async () => {
    const ctx = setup({}, { openFile: () => Promise.reject(new Error('unsupported container')) });
    await ctx.host.handle({ type: 'start-file', file: new File([], 'x.flv'), config: {} });
    await until(() => ctx.types().includes('error'));
    await new Promise((r) => setTimeout(r, 5));
    expect(ctx.msgs).toEqual([expect.objectContaining({ type: 'error', message: 'decoding failed: unsupported container' })]);
  });

  it('set-calibration re-analyses the last file with it', async () => {
    const opened: number[] = [];
    const ctx = setup({}, {
      openFile: async () => {
        opened.push(opened.length);
        return fileSource(frames(3), [0, 0.1, 0.2]).src;
      },
    });
    await ctx.host.handle({ type: 'start-file', file: new File([], 'x.mp4'), config: { learnSeconds: 4 } });
    await until(() => ctx.types().includes('phase:done'));
    const manual = fakeCalibration(64, 48, 'manual');
    await ctx.host.handle({ type: 'set-calibration', calibration: manual });
    await until(() => ctx.ofType('vision').length === 2);
    expect(opened).toEqual([0, 1]);
    expect(ctx.log.configs[1]).toMatchObject({ learnSeconds: 4, calibration: manual, playbackRate: 1 });
  });

  it('stop mid-file keeps the frames decoded so far', async () => {
    const list = frames(50);
    const fs = fileSource(list, Array.from({ length: 50 }, (_, i) => i / 30));
    const ctx = setup({}, { openFile: async () => fs.src });
    const frames0 = fs.src.frames.bind(fs.src);
    fs.src.frames = async function* (opts) {
      let i = 0;
      for await (const f of frames0(opts)) {
        if (i++ === 10) void ctx.host.handle({ type: 'stop' });
        yield f;
      }
    };
    await ctx.host.handle({ type: 'start-file', file: new File([], 'x.mp4'), config: {} });
    await until(() => ctx.types().includes('phase:done'));
    expect(ctx.log.pushes).toBe(11);
    expect(list.slice(0, 11).every((f) => f.closes === 1)).toBe(true);
    expect(fs.closed()).toBe(1);
    const last = ctx.ofType('progress').pop();
    expect(last?.done).toBeCloseTo(10 / 30, 9);
    expect(last?.total).toBeCloseTo(50 / 30, 9);
  });
});

describe('analysis host: score', () => {
  it('needs a vision result first', async () => {
    const ctx = setup();
    await ctx.host.handle({ type: 'score', options: { title: 't' } });
    expect(ctx.msgs).toEqual([{ type: 'error', message: 'score: no vision result yet' }]);
  });

  it('builds the score from the last result with the pitch shift applied', async () => {
    const ctx = setup();
    await ctx.host.handle(capture(frameStream(frames(3)).stream));
    await until(() => ctx.types().includes('phase:done'));
    ctx.msgs.length = 0;
    await ctx.host.handle({ type: 'score', options: { title: 'Piece' }, pitchShift: 12 });
    expect(ctx.scored[0].opts).toEqual({ title: 'Piece' });
    expect(ctx.scored[0].notes.map((n) => n.pitch)).toEqual([67, 72, 76]);
    expect(ctx.types()).toEqual(['phase:scoring', 'score', 'phase:done']);
    await ctx.host.handle({ type: 'score', options: { title: 'Piece' } });
    expect(ctx.scored[1].notes.map((n) => n.pitch)).toEqual([55, 60, 64, 120]);
  });

  it('does not score the previous run while a new one is running', async () => {
    const ctx = setup();
    await ctx.host.handle(capture(frameStream(frames(3)).stream));
    await until(() => ctx.types().includes('phase:done'));
    await ctx.host.handle(capture(frameStream(frames(3), { holdOpen: true }).stream));
    await until(() => ctx.log.pushes === 6);
    await ctx.host.handle({ type: 'score', options: { title: 'x' } });
    expect(ctx.scored).toHaveLength(0);
    expect(ctx.ofType('error').map((m) => m.message)).toEqual(['score: no vision result yet']);
  });

  it('gives the staff split the learned hand prior: the model loads once, runs once per source and pitch shift', async () => {
    let loads = 0;
    const runs: number[][] = [];
    const ctx = setup({}, {
      handPrior: async () => {
        loads++;
        return async (notes) => {
          runs.push(notes.map((n) => n.pitch));
          return Float32Array.from(notes, (n) => (n.pitch >= 60 ? 0.9 : 0.1));
        };
      },
    });
    const hands = { modelUrl: 'http://x/hands.onnx', wasmBase: 'http://x/ort/' };
    await ctx.host.handle(capture(frameStream(frames(3)).stream));
    await until(() => ctx.types().includes('phase:done'));
    await ctx.host.handle({ type: 'score', options: { title: 'a' }, hands });
    await ctx.host.handle({ type: 'score', options: { title: 'a', tempoScale: 2 }, hands });
    await ctx.host.handle({ type: 'score', options: { title: 'a' }, pitchShift: -12, hands });
    expect(loads).toBe(1);
    expect(runs).toEqual([[55, 60, 64, 120], [43, 48, 52, 108]]);
    expect([...(ctx.scored[0].handPrior ?? [])].map((p) => Math.round(p * 10) / 10)).toEqual([0.1, 0.9, 0.9, 0.9]);
    expect(ctx.scored[1].handPrior).toBe(ctx.scored[0].handPrior);
    expect(ctx.scored.every((s) => !s.warnings.length)).toBe(true);
  });

  it('splits by the rules alone when the hand model fails to load or is not offered', async () => {
    const ctx = setup({}, { handPrior: () => Promise.reject(new Error('wasm missing')) });
    await ctx.host.handle(capture(frameStream(frames(3)).stream));
    await until(() => ctx.types().includes('phase:done'));
    await ctx.host.handle({ type: 'score', options: { title: 'a' } });
    expect(ctx.scored[0].handPrior).toBeUndefined();
    await ctx.host.handle({ type: 'score', options: { title: 'b' }, hands: { modelUrl: 'http://x/hands.onnx', wasmBase: 'http://x/ort/' } });
    expect(ctx.scored[1].handPrior).toBeUndefined();
    expect(ctx.scored[1].warnings).toEqual(['learned hand model unavailable (wasm missing): staves split by the rules']);
    expect(ctx.ofType('score')).toHaveLength(2);
  });

  it('reports notation failures', async () => {
    const ctx = setup({}, { prepareScore: () => { throw new Error('rhythm analysis not implemented'); } });
    await ctx.host.handle(capture(frameStream(frames(2)).stream));
    await until(() => ctx.types().includes('phase:done'));
    await ctx.host.handle({ type: 'score', options: { title: 't' } });
    expect(ctx.msgs[ctx.msgs.length - 1]).toMatchObject({ type: 'error', message: 'score: rhythm analysis not implemented' });
  });

  it('set-calibration with nothing to apply it to is an error', async () => {
    const ctx = setup();
    await ctx.host.handle({ type: 'set-calibration', calibration: fakeCalibration(10, 10, 'manual') });
    expect(ctx.ofType('error')[0].message).toMatch(/nothing|no capture or file/);
  });
});

describe('analysis host: imported score', () => {
  const quarters = (pitches: number[]): SmfEvent[] => pitches.flatMap((p, i) => [noteOn(i * 480, 0, p, 80), noteOff(i * 480 + 480, 0, p)]);
  const cc64 = (tick: number, value: number): SmfEvent => ({ tick, rank: 2, data: [0xb0, 64, value] });
  const conductor = [timeSignature(0, 4, 4), tempo(0, 120)];
  const melody = quarters([60, 64, 67, 72, 67, 64, 60, 64]);
  const bytes = writeSmf(480, [conductor, [...melody, cc64(0, 127), cc64(1800, 0), cc64(1920, 127), cc64(3800, 0)]]);
  const parsed = importScore(bytes, 'pedal.mid');
  const opened = () => notesMessage({ name: 'pedal.mid', size: bytes.length }, parsed);

  it("hands the file's sustain pedal to the score: pedal marks on the page, after an octave shift and a new tempo too", async () => {
    expect(parsed.source.rhythm).toBeDefined();
    expect(parsed.source.pedal).toHaveLength(2);
    expect(opened().pedal).toEqual(parsed.source.pedal);
    const ctx = setup({}, { prepareScore, renderDraft });
    await ctx.host.handle(opened());
    await ctx.host.handle({ type: 'score', options: { title: 'p' } });
    await ctx.host.handle({ type: 'score', options: { title: 'p' }, pitchShift: 12 });
    await ctx.host.handle({ type: 'score', options: { title: 'p', tempoBpm: 60 } });
    const scores = ctx.ofType('score').map((m) => m.result);
    expect(scores).toHaveLength(3);
    for (const r of scores) {
      expect(r.model.pedals).toHaveLength(2);
      expect(r.musicxml.match(/<pedal type="start"/g)).toHaveLength(2);
    }
    expect(scores.map((r) => r.summary.tempo)).toEqual([120, 120, 60]);
    expect(scores[2].model.pedals).toEqual(scores[0].model.pedals);
  });

  it('sends no pedal for a file without one', () => {
    const plain = importScore(writeSmf(480, [conductor, melody]), 'plain.mid');
    expect('pedal' in notesMessage({ name: 'plain.mid', size: 1 }, plain)).toBe(false);
  });

  it('builds the draft again for a new tempo, not for a new title', async () => {
    const ctx = setup();
    await ctx.host.handle(opened());
    await ctx.host.handle({ type: 'score', options: { title: 'a' } });
    await ctx.host.handle({ type: 'score', options: { title: 'b' } });
    await ctx.host.handle({ type: 'score', options: { title: 'b', tempoBpm: 72 } });
    await ctx.host.handle({ type: 'score', options: { title: 'c', tempoBpm: 72 } });
    expect(ctx.scored.map((s) => s.opts.tempoBpm)).toEqual([undefined, 72]);
    expect(ctx.ofType('score')).toHaveLength(4);
  });
});

describe('analysis host: live frames for the view', () => {
  class FakeBitmap {
    closed = 0;
    readonly width: number;
    constructor(width: number) {
      this.width = width;
    }
    close(): void {
      this.closed++;
    }
  }

  interface Made {
    frame: FakeFrame;
    width: number;
    open: boolean;
    bitmap: FakeBitmap;
    settle(ok: boolean): void;
    asked: number;
    settled: number;
  }

  function liveFile(n: number, opts: { session?: FakeSessionOptions; hold?: boolean; fail?: boolean; gate?: number; lag?: number; onAbort?: (made: Made[]) => void } = {}) {
    const sent: { msg: FromAnalysis; transfer: Transferable[]; at: number }[] = [];
    const made: Made[] = [];
    const late: { left: number; m: Made }[] = [];
    const lists: FakeFrame[][] = [];
    let seq = 0;
    const open = (): FrameSource => {
      const list = frames(n);
      const first = !lists.length;
      lists.push(list);
      const { src } = fileSource(
        list,
        list.map((_, i) => i / 30),
      );
      const frames0 = src.frames.bind(src);
      src.frames = async function* (o) {
        if (opts.onAbort) o.signal?.addEventListener('abort', () => opts.onAbort?.(made), { once: true });
        let i = 0;
        for await (const f of frames0(o)) {
          if (first && i === opts.gate) await new Promise((r) => o.signal?.addEventListener('abort', r, { once: true }));
          if (o.signal?.aborted) return;
          i++;
          ctx.clock.t += 7;
          for (const w of late) if (--w.left === 0) w.m.settle(true);
          yield f;
        }
      };
      return src;
    };
    const ctx = setup(opts.session ?? { calibrateAt: 0 }, {
      post: (msg, transfer = []) => sent.push({ msg, transfer, at: ctx.clock.t }),
      openFile: async () => open(),
      bitmap: (frame, width) =>
        new Promise<ImageBitmap>((resolve, reject) => {
          const bitmap = new FakeBitmap(width);
          const m: Made = {
            frame: frame as FakeFrame,
            width,
            open: (frame as FakeFrame).closes === 0,
            bitmap,
            settle: (ok) => {
              if (m.settled >= 0) return;
              m.settled = seq++;
              if (ok) resolve(bitmap as unknown as ImageBitmap);
              else reject(new Error('no bitmap'));
            },
            asked: seq++,
            settled: -1,
          };
          made.push(m);
          if (opts.lag) late.push({ left: opts.lag, m });
          else if (!opts.hold) m.settle(!opts.fail);
        }),
    });
    const of = <K extends FromAnalysis['type']>(k: K) => sent.filter((s): s is { msg: Extract<FromAnalysis, { type: K }>; transfer: Transferable[]; at: number } => s.msg.type === k);
    const done = () => sent.some((s) => s.msg.type === 'phase' && s.msg.phase === 'done');
    const start = () => ctx.host.handle({ type: 'start-file', file: new File([], 'x.mp4'), config: {} });
    return {
      ctx,
      sent,
      made,
      lists,
      get list(): FakeFrame[] {
        return lists[0];
      },
      of,
      done,
      start,
    };
  }

  it('posts about 5 transferred bitmaps a second, each of a frame that just gave a live state', async () => {
    const f = liveFile(150);
    await f.start();
    await until(f.done);
    const posted = f.of('frame');
    expect(posted.length).toBe(5);
    for (let i = 1; i < posted.length; i++) expect(posted[i].at - posted[i - 1].at).toBe(210);
    const liveT = new Set(f.of('live').map((s) => s.msg.state.t));
    for (const p of posted) {
      expect(p.transfer).toHaveLength(1);
      expect(p.transfer[0]).toBe(p.msg.bitmap);
      expect(liveT.has(p.msg.t)).toBe(true);
    }
    expect(f.made.every((m) => m.open && m.width === 64)).toBe(true);
    expect(f.list.every((fr) => fr.closes === 1)).toBe(true);
    expect(f.ctx.host.stats()).toMatchObject({ previewFrames: 5, previewFailed: 0 });
    expect(f.ctx.log.configs[0].source).toBe('file');
    const types = f.sent.map((s) => s.msg.type);
    expect(types.lastIndexOf('frame')).toBeLessThan(types.indexOf('vision'));
  });

  it('keeps one bitmap in the works, never waits for it, and drops it once the run is over', async () => {
    const f = liveFile(60, { hold: true });
    await f.start();
    await until(f.done);
    expect(f.ctx.log.pushes).toBe(60);
    expect(f.made).toHaveLength(1);
    f.made[0].settle(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(f.of('frame')).toHaveLength(0);
    expect(f.made[0].bitmap.closed).toBe(1);
  });

  it('closes a bitmap that comes back after cancel instead of posting it', async () => {
    const f = liveFile(60, { hold: true, gate: 20 });
    await f.start();
    await until(() => f.ctx.log.pushes === 20);
    expect(f.made).toHaveLength(1);
    await f.ctx.host.handle({ type: 'cancel' });
    f.made[0].settle(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(f.of('frame')).toHaveLength(0);
    expect(f.made[0].bitmap.closed).toBe(1);
    expect(f.sent[f.sent.length - 1].msg).toEqual({ type: 'phase', phase: 'ended', message: 'cancelled' });
  });

  it('keeps the picture moving while the session skips frames and sends no live states', async () => {
    const f = liveFile(120, { session: { calibrateAt: 0, wants: (_t, i) => i < 5 } });
    await f.start();
    await until(f.done);
    expect(f.ctx.log.pushes).toBe(5);
    const liveT = new Set(f.of('live').map((s) => s.msg.state.t));
    const unsynced = f.of('frame').filter((p) => !liveT.has(p.msg.t));
    expect(unsynced.length).toBe(6);
    expect(f.list.every((fr) => fr.closes === 1)).toBe(true);
  });

  it('counts bitmaps that fail and carries on', async () => {
    const f = liveFile(60, { fail: true });
    await f.start();
    await until(f.done);
    expect(f.of('frame')).toHaveLength(0);
    expect(f.made.length).toBeGreaterThanOrEqual(2);
    expect(f.ctx.host.stats()?.previewFailed).toBe(f.made.length);
    expect(f.of('vision')).toHaveLength(1);
  });

  function accounted(f: ReturnType<typeof liveFile>): void {
    const posted = new Set(f.of('frame').map((p) => p.msg.bitmap as unknown as FakeBitmap));
    for (const m of f.made) {
      if (m.settled < 0) continue;
      expect(posted.has(m.bitmap) ? 1 : m.bitmap.closed).toBe(1);
      if (posted.has(m.bitmap)) expect(m.bitmap.closed).toBe(0);
    }
  }

  it('posts nothing once a stop is asked for: a bitmap that comes back while the run winds down is closed', async () => {
    const f = liveFile(60, { hold: true, gate: 20, onAbort: (made) => made.forEach((m) => m.settle(true)) });
    await f.start();
    await until(() => f.ctx.log.pushes === 20);
    expect(f.made).toHaveLength(1);
    await f.ctx.host.handle({ type: 'stop' });
    await until(f.done);
    expect(f.of('frame')).toHaveLength(0);
    expect(f.made[0].bitmap.closed).toBe(1);
    expect(f.of('vision')).toHaveLength(1);
  });

  it('posts nothing once the run has failed: the error comes next and the view stops drawing', async () => {
    let made: { settle(ok: boolean): void }[] = [];
    const f = liveFile(60, { hold: true, session: { calibrateAt: 0, throwAt: (i) => i >= 1, onPush: (i) => i === 30 && made.forEach((m) => m.settle(true)) } });
    made = f.made;
    await f.start();
    await until(() => f.of('error').length > 0);
    await new Promise((r) => setTimeout(r, 0));
    expect(f.made).toHaveLength(1);
    expect(f.of('frame')).toHaveLength(0);
    expect(f.made[0].bitmap.closed).toBe(1);
  });

  it('asks for the next bitmap only after a slow one is back, and accounts for every one', async () => {
    const f = liveFile(150, { lag: 25 });
    await f.start();
    await until(f.done);
    expect(f.ctx.log.pushes).toBe(150);
    for (let i = 1; i < f.made.length; i++) expect(f.made[i].asked).toBeGreaterThan(f.made[i - 1].settled);
    const posted = f.of('frame');
    expect(posted.length).toBeGreaterThanOrEqual(3);
    for (let i = 1; i < posted.length; i++) expect(posted[i].msg.t).toBeGreaterThan(posted[i - 1].msg.t);
    for (const m of f.made) m.settle(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(f.of('frame')).toHaveLength(posted.length);
    accounted(f);
  });

  it('closes the bitmap of the last run when a new run starts', async () => {
    const f = liveFile(60, { hold: true, gate: 20 });
    await f.start();
    await until(() => f.ctx.log.pushes === 20);
    const old = f.made[0];
    await f.ctx.host.handle({ type: 'start-file', file: new File([], 'y.mp4'), config: {} });
    old.settle(true);
    await until(f.done);
    for (const m of f.made) m.settle(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(old.bitmap.closed).toBe(1);
    expect(f.of('frame').some((p) => (p.msg.bitmap as unknown as FakeBitmap) === old.bitmap)).toBe(false);
    accounted(f);
  });

  it('posts no frames for a capture, which shows the stream itself', async () => {
    const asked: unknown[] = [];
    const ctx = setup({ calibrateAt: 0 }, {
      bitmap: (frame) => {
        asked.push(frame);
        return Promise.reject(new Error('not for captures'));
      },
    });
    await ctx.host.handle(capture(frameStream(frames(30), { onPull: () => (ctx.clock.t += 17) }).stream));
    await until(() => ctx.types().includes('phase:done'));
    expect(asked).toHaveLength(0);
    expect(ctx.ofType('frame')).toHaveLength(0);
    expect(ctx.log.configs[0].source).toBeUndefined();
  });
});

describe('analysis host: audio', () => {
  const dB = (v: number) => 20 * Math.log10(v);

  function captureWithAudio(frames: ReadableStream<FakeFrame>, audio: ReadableStream<FakeChunk>, config: Partial<VisionConfig> = {}): ToAnalysis {
    return { type: 'start-capture', readable: frames as unknown as ReadableStream<VideoFrame>, audio: audio as unknown as ReadableStream<AudioData>, label: 'KEYFALL-PLAYER', surface: 'browser', config };
  }

  function framesUntil(list: FakeFrame[], ready: () => boolean, onPull?: (i: number) => void): ReadableStream<FakeFrame> {
    let i = 0;
    return new ReadableStream<FakeFrame>(
      {
        async pull(ctrl) {
          if (i < list.length) {
            onPull?.(i);
            ctrl.enqueue(list[i++]);
            return;
          }
          await until(ready);
          ctrl.close();
        },
      },
      { highWaterMark: 0 },
    );
  }

  function gated(list: FakeFrame[]) {
    let i = 0;
    let release: (() => void) | null = null;
    const stream = new ReadableStream<FakeFrame>(
      {
        pull(ctrl) {
          return new Promise<void>((resolve) => {
            release = () => {
              release = null;
              if (i < list.length) ctrl.enqueue(list[i++]);
              else ctrl.close();
              resolve();
            };
          });
        },
      },
      { highWaterMark: 0 },
    );
    return { stream, next: () => release?.() };
  }

  it('places the tab audio on the pause-free timeline: the burst at its time, NaN through the pause', async () => {
    const list = frames(60, { dtUs: 100_000 });
    const ctx = setup({ calibrateAt: 0, phase: (i) => (i >= 20 && i < 30 ? 'paused' : undefined) });
    const audio = chunksOf({ from: 0.005, to: 6.005, value: (t) => (t >= 1.005 && t < 1.205 ? 0.5 : 0) });
    const stream = framesUntil(list, () => audio.every((c) => c.closes === 1), (i) => (ctx.clock.t = i * 100 + 5));
    await ctx.host.handle(captureWithAudio(stream, frameStream(audio).stream));
    await until(() => ctx.types().includes('phase:done'));
    expect(ctx.msgs[0]).toEqual({ type: 'source', info: { kind: 'capture', label: 'KEYFALL-PLAYER', surface: 'browser', audio: true } });
    expect(ctx.types().slice(-4)).toEqual(['phase:ended', 'phase:analyzing', 'vision', 'phase:done']);
    expect(audio.every((c) => c.closes === 1)).toBe(true);
    const v = ctx.ofType('vision')[0];
    const l = v.loudness;
    if (!l) throw new Error('no loudness');
    expect(l.t0).toBe(0);
    expect(l.dt).toBe(0.02);
    expect(l.db).toHaveLength(295);
    for (let j = 51; j < 59; j++) expect(l.db[j]).toBeCloseTo(dB(0.5), 3);
    expect(l.db[48]).toBe(FLOOR_DB);
    expect(l.db[61]).toBe(FLOOR_DB);
    expect(l.db[75]).toBe(FLOOR_DB);
    for (let j = 95; j < 150; j++) expect(l.db[j]).toBeNaN();
    expect(l.db[94]).toBe(FLOOR_DB);
    expect(l.db[150]).toBe(FLOOR_DB);
    expect(l.db[175]).toBe(FLOOR_DB);
    expect(v.result.warnings.join('\n')).not.toMatch(/audio/);
    const stats = ctx.host.stats();
    expect(stats?.audio).toMatchObject({ chunks: 600, failed: 0, bins: 295 });
    expect(stats?.audio?.seconds).toBeCloseTo(6.02, 9);
    expect(stats?.audio?.skewMs).toBeCloseTo(T0 / 1000 - 5, 6);
    expect(stats?.audio?.covered).toBeCloseTo(240 / 295, 9);
    expect(ctx.host.loudness()?.db.length).toBe(295);
    await ctx.host.handle({ type: 'score', options: { title: 'x' } });
    expect(ctx.scored[0].loudness?.db.length).toBe(295);
  });

  it('decodes the file audio beside the frames, caps it like the video, and keeps it for the score', async () => {
    const list = frames(60);
    const times = list.map((_, i) => 0.5 + i / 30);
    const fs = fileSource(list, times);
    const audio = chunksOf({ from: 0.5, to: 2.6, value: (t) => (t >= 1.5 && t < 1.7 ? 0.5 : 0), chunkS: 1024 / 48000 });
    const calls: { end?: number; signal?: AbortSignal }[] = [];
    let closed = 0;
    const source: AudioSource = {
      info: { codec: 'aac', sampleRate: 48000, channels: 2, start: 0.5, duration: 2.6 },
      async *chunks(opts) {
        calls.push(opts);
        for (const c of audio) {
          if (opts.signal?.aborted) return;
          yield c;
        }
      },
      close: () => {
        closed++;
      },
    };
    const ctx = setup({}, { openFile: async () => fs.src, openAudio: async () => source });
    await ctx.host.handle({ type: 'start-file', file: new File([], 'piece.mp4'), config: { maxSeconds: 100 } });
    await until(() => ctx.types().includes('phase:done'));
    expect(ctx.msgs[0]).toEqual({ type: 'source', info: { kind: 'file', name: 'piece.mp4', size: 0, duration: times[59] + 1 / 30, audio: true } });
    expect(calls).toHaveLength(1);
    expect(calls[0].end).toBeCloseTo(100.5, 9);
    expect(closed).toBe(1);
    expect(audio.every((c) => c.closes === 1)).toBe(true);
    const l = ctx.ofType('vision')[0].loudness;
    if (!l) throw new Error('no loudness');
    expect(l.t0).toBe(0);
    for (let j = 51; j < 59; j++) expect(l.db[j]).toBeCloseTo(dB(0.5), 3);
    expect(l.db[48]).toBe(FLOOR_DB);
    expect(l.db[61]).toBe(FLOOR_DB);
    expect(l.db.length * l.dt).toBeCloseTo(59 / 30, 1);
    expect(ctx.host.stats()?.audio?.covered).toBe(1);
    await ctx.host.handle({ type: 'score', options: { title: 'x' } });
    expect(ctx.scored[0].loudness).toEqual(l);
  });

  it('says when a file has no audio track or the browser cannot decode it, and goes on without', async () => {
    const none = setup({}, { openFile: async () => fileSource(frames(3), [0, 0.1, 0.2]).src, openAudio: async () => null });
    await none.host.handle({ type: 'start-file', file: new File([], 'x.mp4'), config: {} });
    await until(() => none.types().includes('phase:done'));
    expect(none.msgs[0]).toMatchObject({ type: 'source', info: { audio: false } });
    const v = none.ofType('vision')[0];
    expect('loudness' in v).toBe(false);
    expect(v.result.warnings).toContain('audio: the file has no audio track; the score gets no dynamics');
    expect(none.host.stats()?.audio).toBeNull();

    const bad = setup({}, { openFile: async () => fileSource(frames(3), [0, 0.1, 0.2]).src, openAudio: () => Promise.reject(new Error('this browser cannot decode opus audio')) });
    await bad.host.handle({ type: 'start-file', file: new File([], 'x.mkv'), config: {} });
    await until(() => bad.types().includes('phase:done'));
    expect(bad.ofType('error')).toEqual([]);
    expect(bad.msgs[0]).toMatchObject({ type: 'source', info: { audio: false } });
    expect(bad.ofType('vision')[0].result.warnings).toContain('audio: track not decoded (this browser cannot decode opus audio); the score gets no dynamics');

    const plain = setup({}, { openFile: async () => fileSource(frames(3), [0, 0.1, 0.2]).src });
    await plain.host.handle({ type: 'start-file', file: new File([], 'x.mp4'), config: {} });
    await until(() => plain.types().includes('phase:done'));
    expect(plain.ofType('vision')[0].result.warnings.join('\n')).not.toMatch(/audio/);
  });

  it('a capture without audio has no loudness and says nothing about it', async () => {
    const ctx = setup({ calibrateAt: 0 });
    await ctx.host.handle(capture(frameStream(frames(5)).stream));
    await until(() => ctx.types().includes('phase:done'));
    expect(ctx.msgs[0]).toEqual({ type: 'source', info: { kind: 'capture', label: 'KEYFALL-PLAYER', surface: 'browser', audio: false } });
    const v = ctx.ofType('vision')[0];
    expect('loudness' in v).toBe(false);
    expect(v.result.warnings.join('\n')).not.toMatch(/audio/);
    expect(ctx.host.stats()?.audio).toBeNull();
    expect(ctx.host.loudness()).toBeNull();
    await ctx.host.handle({ type: 'score', options: { title: 'x' } });
    expect(ctx.scored[0].loudness).toBeUndefined();
  });

  it('stop cancels the audio stream too and keeps what arrived', async () => {
    const list = frames(5, { dtUs: 100_000 });
    const ctx = setup({ calibrateAt: 0 });
    const src = frameStream(list, { holdOpen: true, onPull: (i) => (ctx.clock.t = i * 100) });
    const audio = chunksOf({ from: 0, to: 0.5, value: () => 0.5 });
    const a = frameStream(audio, { holdOpen: true });
    await ctx.host.handle(captureWithAudio(src.stream, a.stream));
    await until(() => ctx.log.pushes === 5 && audio.every((c) => c.closes === 1));
    await ctx.host.handle({ type: 'stop' });
    expect(src.cancelled()).toBe(true);
    expect(a.cancelled()).toBe(true);
    const l = ctx.ofType('vision')[0].loudness;
    expect(l?.t0).toBe(0);
    expect(l?.db).toHaveLength(20);
    for (const v of l?.db ?? []) expect(v).toBeCloseTo(dB(0.5), 4);
    expect(ctx.types()).not.toContain('phase:ended');
  });

  it('reports an audio stream that fails and still builds the result from what it heard', async () => {
    const list = frames(5, { dtUs: 100_000 });
    const ctx = setup({ calibrateAt: 0 });
    const audio = chunksOf({ from: 0, to: 0.5, value: () => 0.5 });
    let i = 0;
    let errored = false;
    const a = new ReadableStream<FakeChunk>(
      {
        pull(ctrl) {
          if (i < 10) ctrl.enqueue(audio[i++]);
          else {
            errored = true;
            ctrl.error(new Error('audio track lost'));
          }
        },
      },
      { highWaterMark: 0 },
    );
    const stream = framesUntil(list, () => errored, (k) => (ctx.clock.t = k * 100));
    await ctx.host.handle(captureWithAudio(stream, a));
    await until(() => ctx.types().includes('phase:done'));
    expect(ctx.ofType('error')).toEqual([]);
    const v = ctx.ofType('vision')[0];
    expect(v.result.warnings).toContain('audio stream failed: audio track lost');
    expect(audio.slice(0, 10).every((c) => c.closes === 1)).toBe(true);
    expect(v.loudness?.db).toHaveLength(5);
  });

  it("set-calibration during a capture puts the loudness on the new session's timeline", async () => {
    const list = frames(20, { dtUs: 100_000 });
    const ctx = setup({ calibrateAt: 0 });
    const audio = chunksOf({ from: 0, to: 2, value: () => 0.5 });
    const g = gated(list);
    await ctx.host.handle(captureWithAudio(g.stream, frameStream(audio).stream));
    const feed = async (i: number) => {
      ctx.clock.t = i * 100;
      g.next();
      await until(() => ctx.log.pushes === i + 1);
    };
    for (let i = 0; i < 10; i++) await feed(i);
    await ctx.host.handle({ type: 'set-calibration', calibration: fakeCalibration(64, 48, 'manual') });
    for (let i = 10; i < 20; i++) await feed(i);
    await until(() => audio.every((c) => c.closes === 1));
    g.next();
    await until(() => ctx.types().includes('phase:done'));
    expect(ctx.sessions).toHaveLength(2);
    const l = ctx.ofType('vision')[0].loudness;
    expect(l?.t0).toBe(0);
    expect(l?.db).toHaveLength(45);
    for (const v of l?.db ?? []) expect(v).toBeCloseTo(dB(0.5), 4);
  });
});
