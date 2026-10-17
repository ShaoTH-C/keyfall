import { startCapture } from '../../src/web/capture/display.ts';
import type { CaptureHandle } from '../../src/web/capture/display.ts';
import type { FromAnalysis } from '../../src/web/protocol.ts';
import { connectAnalysis } from './client.ts';
import type { AnalysisClient } from './client.ts';
import type { Collected, FakePlan, KeyfallE2E, WorkerReport } from './api.ts';

declare global {
  interface Window {
    keyfall: KeyfallE2E;
  }
}

const GRACE_MS = 300;

function collect(client: AnalysisClient, reports: boolean) {
  const t0 = performance.now();
  const c: Collected = {
    counts: {},
    phases: [],
    live: [],
    calibrations: [],
    progress: { n: 0, first: null, last: null, monotonic: true, at: [] },
    sources: [],
    vision: null,
    errors: [],
    report: null,
    wallMs: 0,
  };
  let ended = false;
  let resolve = () => {};
  const done = new Promise<void>((r) => (resolve = r));
  const end = () => {
    if (ended) return;
    ended = true;
    setTimeout(() => {
      c.wallMs = performance.now() - t0;
      resolve();
    }, GRACE_MS);
  };
  client.subscribe((m: FromAnalysis | WorkerReport) => {
    const at = performance.now() - t0;
    c.counts[m.type] = (c.counts[m.type] ?? 0) + 1;
    switch (m.type) {
      case 'worker-report':
        c.report = m;
        end();
        break;
      case 'source':
        c.sources.push(m.info);
        break;
      case 'phase':
        c.phases.push({ phase: m.phase, message: m.message, at });
        break;
      case 'live':
        c.live.push({ at, phase: m.state.phase, frames: m.state.frames });
        break;
      case 'calibration':
        c.calibrations.push({
          frameWidth: m.calibration.frameWidth,
          frameHeight: m.calibration.frameHeight,
          source: m.calibration.source,
          keys: m.calibration.keys.length,
          lowest: m.calibration.lowest,
          preview: m.preview ? { width: m.preview.width, height: m.preview.height, bytes: m.preview.data.byteLength } : null,
          at,
        });
        break;
      case 'progress': {
        const p = { done: m.done, total: m.total };
        if (c.progress.last && p.done < c.progress.last.done) c.progress.monotonic = false;
        c.progress.first ??= p;
        c.progress.last = p;
        c.progress.n++;
        c.progress.at.push(at);
        break;
      }
      case 'vision': {
        const r = m.result;
        c.vision = {
          frames: r.timeline.frames,
          uniqueFrames: r.timeline.uniqueFrames,
          seconds: r.timeline.seconds,
          medianFps: r.timeline.medianFps,
          speed: r.speed,
          colorScheme: r.colorScheme,
          notes: r.notes.map((n) => ({ pitch: n.pitch, onset: n.onset, offset: n.offset, hand: n.hand })),
          warnings: r.warnings,
        };
        if (!reports) end();
        break;
      }
      case 'error':
        c.errors.push({ message: m.message, detail: m.detail });
        if (!reports) end();
        break;
    }
  });
  return { c, done, t0 };
}

function withTimeout(p: Promise<void>, ms: number, what: () => string): Promise<void> {
  return new Promise((resolve, reject) => {
    const id = setTimeout(() => reject(new Error(`timed out after ${ms} ms; ${what()}`)), ms);
    p.then(() => {
      clearTimeout(id);
      resolve();
    }, reject);
  });
}

export function install(makeWorker: () => Worker, opts: { reports: boolean }): void {
  let active: { cap: CaptureHandle; client: AnalysisClient; col: ReturnType<typeof collect> } | null = null;

  const open = (plan?: FakePlan) => {
    const client = connectAnalysis(makeWorker());
    if (plan) client.worker.postMessage({ type: 'fake-plan', plan });
    return client;
  };

  window.keyfall = {
    async startCapture({ plan, sessionPlan, focus, audio, size }) {
      const client = open(plan);
      if (sessionPlan) client.worker.postMessage({ type: 'session-plan', plan: sessionPlan });
      const col = collect(client, opts.reports);
      const t = performance.now();
      const cap = await startCapture({ focus, audio, size });
      const pickMs = performance.now() - t;
      client.send({ type: 'start-capture', readable: cap.readable, label: cap.label, surface: cap.surface, config: {} });
      active = { cap, client, col };
      return {
        label: cap.label,
        surface: cap.surface,
        settings: cap.settings,
        audio: cap.audio ? cap.audio.getSettings() : null,
        pickMs,
        box: cap.box,
        screen: { width: screen.width, height: screen.height, dpr: devicePixelRatio },
      };
    },

    async stopCapture({ via, timeoutMs }) {
      const a = active;
      if (!a) throw new Error('no capture running');
      let captureStats = a.cap.stats();
      if (via === 'message') a.client.send({ type: 'stop' });
      else if (via === 'track') a.cap.stop();
      if (via === 'auto') {
        const ended = await Promise.race([a.col.done.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), timeoutMs))]);
        captureStats = a.cap.stats();
        if (!ended) {
          a.col.c.autoTimedOut = true;
          a.client.send({ type: 'stop' });
          await withTimeout(a.col.done, 20000, () => JSON.stringify(a.col.c.counts));
        }
      } else {
        await withTimeout(a.col.done, timeoutMs, () => JSON.stringify(a.col.c.counts));
      }
      a.cap.stop();
      a.client.terminate();
      active = null;
      return { ...a.col.c, captureStats };
    },

    async runFile({ url, name, plan, maxSeconds, timeoutMs }) {
      const client = open(plan);
      const blob = await (await fetch(url)).blob();
      const col = collect(client, opts.reports);
      client.send({ type: 'start-file', file: new File([blob], name, { type: blob.type }), config: maxSeconds ? { maxSeconds } : {} });
      await withTimeout(col.done, timeoutMs, () => JSON.stringify(col.c.counts));
      client.terminate();
      return col.c;
    },
  };
}
