import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AnalysisSession, CreateSession, LiveState, RollSegmenter, SessionPhase, VisionConfig, VisionResult } from '../../src/core/contracts.ts';
import { createSegmenter } from '../../src/core/vision/ml/index.ts';
import type { DecodedFrame } from './ffmpeg.ts';
import { alignRect, copyRect, frameView, type ColorInfo } from './frames.ts';
import { quantile } from './metrics.ts';
import { repoPath, repoRoot } from './truth.ts';

export const LEARNED_MODEL = repoPath('public', 'vendor', 'keyfall-ml', 'roll-seg-v1.onnx');

export async function loadLearnedSegmenter(model = LEARNED_MODEL, threads = 1): Promise<RollSegmenter> {
  const dist = dirname(createRequire(import.meta.url).resolve('onnxruntime-web/wasm'));
  return createSegmenter({ modelUrl: '', wasmBase: pathToFileURL(join(dist, '/')).href, modelBytes: readFileSync(model), threads });
}

export type StageStatus = 'ok' | 'not-implemented' | 'error' | 'skipped';

export interface StageError {
  status: 'not-implemented' | 'error';
  stage: string;
  message: string;
  at?: string;
}

export function stageError(stage: string, e: unknown): StageError {
  const err = e instanceof Error ? e : new Error(String(e));
  const at = (err.stack ?? '')
    .split('\n')
    .slice(1)
    .map((l) => l.trim())
    .find((l) => !/tools[\\/]eval|node:internal|node_modules/.test(l));
  const roots = [pathToFileURL(repoRoot).href, repoRoot, repoRoot.split('\\').join('/')];
  const rel = at && roots.reduce((s, r) => s.split(r).join(''), at);
  return { status: /not implemented/i.test(err.message) ? 'not-implemented' : 'error', stage, message: err.message, at: rel };
}

export interface SessionStats {
  frames: number;
  pushed: number;
  skipped: number;
  wallSeconds: number;
  pushSeconds: number;
  copySeconds: number;
  finishSeconds: number;
  fps: number;
  pushFps: number;
  pushMs: { mean: number; p50: number; p95: number; max: number };
  rects: { x: number; y: number; w: number; h: number; frames: number }[];
  bytesPerFrame: number;
  phases: Partial<Record<SessionPhase, number>>;
  recalibrations: number;
  maxMemoryBytes: number;
  firstTracking: number | null;
}

export interface SessionRun {
  result: VisionResult | null;
  error: StageError | null;
  stats: SessionStats;
  live: LiveState | null;
}

export interface RunOptions {
  create: CreateSession;
  config?: Partial<VisionConfig>;
  segmenter?: RollSegmenter;
  onProgress?: (f: DecodedFrame, live: LiveState | null, stats: SessionStats) => void;
  progressEvery?: number;
}

export async function runSession(frames: AsyncIterable<DecodedFrame>, color: ColorInfo, opts: RunOptions): Promise<SessionRun> {
  const t0 = performance.now();
  const stats: SessionStats = {
    frames: 0,
    pushed: 0,
    skipped: 0,
    wallSeconds: 0,
    pushSeconds: 0,
    copySeconds: 0,
    finishSeconds: 0,
    fps: 0,
    pushFps: 0,
    pushMs: { mean: NaN, p50: NaN, p95: NaN, max: NaN },
    rects: [],
    bytesPerFrame: 0,
    phases: {},
    recalibrations: 0,
    maxMemoryBytes: 0,
    firstTracking: null,
  };
  const pushTimes: number[] = [];
  const rects = new Map<string, SessionStats['rects'][number]>();
  let bytes = 0;
  let live: LiveState | null = null;
  let error: StageError | null = null;
  let result: VisionResult | null = null;
  const done = () => {
    stats.wallSeconds = (performance.now() - t0) / 1000;
    stats.fps = stats.wallSeconds > 0 ? stats.frames / stats.wallSeconds : 0;
    stats.pushFps = stats.pushSeconds > 0 ? stats.pushed / stats.pushSeconds : 0;
    if (pushTimes.length) {
      stats.pushMs = {
        mean: pushTimes.reduce((s, x) => s + x, 0) / pushTimes.length,
        p50: quantile(pushTimes, 0.5),
        p95: quantile(pushTimes, 0.95),
        max: pushTimes.reduce((m, x) => (x > m ? x : m), 0),
      };
    }
    stats.rects = [...rects.values()].sort((a, b) => b.frames - a.frames);
    stats.bytesPerFrame = stats.pushed ? bytes / stats.pushed : 0;
    return { result, error, stats, live };
  };
  let session: AnalysisSession;
  try {
    session = opts.create(opts.segmenter ? { ...opts.config, segmenter: opts.segmenter } : opts.config);
  } catch (e) {
    error = stageError('createSession', e);
    return done();
  }
  const every = opts.progressEvery ?? 30;
  let nextProgress = every;
  let stage = 'push';
  for await (const f of frames) {
    stats.frames++;
    try {
      stage = 'wants';
      if (!session.wants(f.t)) {
        stats.skipped++;
        continue;
      }
      stage = 'wantedRect';
      const want = session.wantedRect(f.width, f.height);
      const c0 = performance.now();
      let view = frameView(f, color);
      const r = want ? alignRect(want, f.width, f.height) : null;
      if (r && (r.w < f.width || r.h < f.height)) {
        view = copyRect(view, r);
        const key = `${r.x},${r.y},${r.w},${r.h}`;
        const e = rects.get(key);
        if (e) e.frames++;
        else rects.set(key, { ...r, frames: 1 });
      }
      bytes += view.planes.reduce((s, p, i) => (i && p.data === view.planes[0].data ? s : s + p.data.byteLength), 0);
      const p0 = performance.now();
      stats.copySeconds += (p0 - c0) / 1000;
      stage = 'push';
      live = session.push(view, f.t);
      const dt = performance.now() - p0;
      stats.pushSeconds += dt / 1000;
      pushTimes.push(dt);
      stats.pushed++;
      stats.phases[live.phase] = (stats.phases[live.phase] ?? 0) + 1;
      if (live.recalibrated) stats.recalibrations++;
      if (live.phase === 'tracking' && stats.firstTracking === null) stats.firstTracking = f.t;
      if (stats.pushed % 120 === 1) stats.maxMemoryBytes = Math.max(stats.maxMemoryBytes, session.memoryBytes());
    } catch (e) {
      error = stageError(stage, e);
      error.message = `frame ${f.index} (t=${f.t.toFixed(3)}s): ${error.message}`;
      break;
    }
    if (opts.onProgress && f.t >= nextProgress) {
      nextProgress += every;
      opts.onProgress(f, live, stats);
    }
  }
  if (!error) {
    try {
      stats.maxMemoryBytes = Math.max(stats.maxMemoryBytes, session.memoryBytes());
      const f0 = performance.now();
      result = opts.segmenter ? await session.finishAsync() : session.finish();
      stats.finishSeconds = (performance.now() - f0) / 1000;
    } catch (e) {
      error = stageError('finish', e);
    }
  }
  return done();
}
