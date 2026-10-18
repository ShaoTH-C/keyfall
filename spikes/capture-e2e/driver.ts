import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import type { BrowserContext } from 'playwright';
import { build } from 'vite';
import { meanRgb, rgbaView } from '../../src/core/frame.ts';
import { alignNotes, applyAlignment } from '../../tools/eval/align.ts';
import { probe, readFrameAt } from '../../tools/eval/ffmpeg.ts';
import { evaluateNotes } from '../../tools/eval/metrics.ts';
import { loadVideoTruth } from '../../tools/eval/truth.ts';
import type { Box, CaptureResult, CaptureStart, Collected, CollectedNote, FakePlan, KeyfallE2E, SessionPlan } from './api.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
export const CORPUS = path.join(repo, 'tests', 'media', 'corpus');
export const REAL = path.join(repo, 'tests', 'media', 'real');
const PLAYER_TITLE = 'KEYFALL-PLAYER';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
  '.json': 'application/json',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
};

interface Server {
  origin: string;
  close(): Promise<void>;
}

function serve(routes: Record<string, string>): Promise<Server> {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const prefix = Object.keys(routes).find((p) => url.pathname.startsWith(p));
    const root = prefix ? routes[prefix] : '';
    const file = prefix ? path.join(root, decodeURIComponent(url.pathname.slice(prefix.length))) : '';
    if (!prefix || !file.startsWith(root) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404).end();
      return;
    }
    const size = fs.statSync(file).size;
    const type = TYPES[path.extname(file)] ?? 'application/octet-stream';
    const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range ?? '');
    if (range) {
      const start = range[1] ? Number(range[1]) : 0;
      const end = range[2] ? Math.min(size - 1, Number(range[2])) : size - 1;
      res.writeHead(206, { 'content-type': type, 'content-range': `bytes ${start}-${end}/${size}`, 'accept-ranges': 'bytes', 'content-length': end - start + 1 });
      fs.createReadStream(file, { start, end }).pipe(res);
      return;
    }
    res.writeHead(200, { 'content-type': type, 'content-length': size, 'accept-ranges': 'bytes' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        origin: `http://127.0.0.1:${port}`,
        close: () =>
          new Promise<void>((r) => {
            server.closeAllConnections();
            server.close(() => r());
          }),
      });
    });
  });
}

export async function buildHarness(mode: 'fake' | 'real'): Promise<{ dir: string; ms: number }> {
  const t = performance.now();
  await build({ configFile: path.join(here, 'vite.config.ts'), mode, logLevel: 'warn' });
  return { dir: path.join(here, 'dist', mode), ms: performance.now() - t };
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export interface CaptureScenario {
  name: string;
  video: string;
  viewport: { width: number; height: number };
  seconds: number;
  resizeTo?: { width: number; height: number };
  via: 'message' | 'track';
  plan: FakePlan;
  audio?: boolean;
}

export interface FileScenario {
  name: string;
  video: string;
  plan: FakePlan;
  maxSeconds?: number;
  probes?: ProbeSet;
}

export interface ProbeCheck {
  t: number;
  index: number;
  maxDiff: number;
  maxYuvDiff: number;
  colSad: number[];
  rowSad: number[];
  got: number[][];
  ref: number[][];
}

export interface ProbeSet {
  areas: Box[];
  cols: Box[];
  rows: Box[];
}

type Matrix = 'bt601' | 'bt709';

// limited range, inverse of yuvToRgb in frame.ts
function toYuv(rgb: number[], m: Matrix): number[] {
  const [kr, kb] = m === 'bt709' ? [0.2126, 0.0722] : [0.299, 0.114];
  const y = kr * rgb[0] + (1 - kr - kb) * rgb[1] + kb * rgb[2];
  return [16 + (y * 219) / 255, 128 + ((rgb[2] - y) / (2 * (1 - kb))) * (224 / 255), 128 + ((rgb[0] - y) / (2 * (1 - kr))) * (224 / 255)];
}

export interface SessionScenario {
  name: string;
  case: string;
  capture?: {
    viewport: { width: number; height: number };
    seconds: number;
    size?: { width: number; height: number };
    untilEnd?: { from: number };
    ignoreFirst?: number;
    skipBlackStart?: boolean | 'log';
  };
  maxSeconds?: number;
}

export interface NoteScore {
  ref: number;
  est: number;
  matched: number;
  precision: number;
  recall: number;
  f1: number;
  onsetErrMedianMs: number;
  onsetErrP95Ms: number;
  onsetBiasMs: number;
  // truth time = a * session time + b
  alignment: { a: number; b: number; pairs: number; residualMedianMs: number };
  window: [number, number];
  lostAtStart: number;
  lostAtEnd: number;
}

export interface SessionRun {
  scenario: string;
  case: string;
  kind: 'capture' | 'file';
  start: CaptureStart | null;
  result: Collected | CaptureResult;
  score: NoteScore | null;
}

export interface E2EReport {
  chrome: string;
  pid: number | null;
  buildMs: number;
  capture: { scenario: string; start: CaptureStart; result: CaptureResult }[];
  files: { scenario: string; video: string; frames: number; fps: number; result: Collected; colors: ProbeCheck[] | null }[];
  real: { buildMs: number; result: Collected } | { error: string } | null;
  session: SessionRun[];
}

export interface E2EOptions {
  capture?: CaptureScenario[];
  files?: FileScenario[];
  realWorker?: { video: string; maxSeconds: number } | null;
  session?: SessionScenario[];
  log?: (msg: string) => void;
}

export function sessionScenarios(): SessionScenario[] {
  const viewport = { width: 1280, height: 720 };
  const x2 = { width: 2560, height: 1440 };
  return [
    { name: 'capture-bili-A-2x', case: 'bili-A', capture: { viewport, seconds: 20, size: x2 } },
    { name: 'capture-bili-A-1x', case: 'bili-A', capture: { viewport, seconds: 20 } },
    { name: 'capture-synthesia-C-60fps-2x', case: 'synthesia-C', capture: { viewport, seconds: 20, size: x2 } },
    { name: 'capture-synthesia-C-60fps-1x', case: 'synthesia-C', capture: { viewport, seconds: 20 } },
    { name: 'capture-bili-A-to-the-end', case: 'bili-A', capture: { viewport, seconds: 45, untilEnd: { from: 30 } } },
    { name: 'file-bili-A', case: 'bili-A' },
  ];
}

export function scoreNotes(caseName: string, est: CollectedNote[], analysedSeconds: number): NoteScore | null {
  const ref = loadVideoTruth(path.join(CORPUS, `${caseName}.truth.json`)).notes;
  if (est.length < 10) return null;
  const al = alignNotes(ref, est, { maxLag: 60 });
  const moved = applyAlignment(est, al);
  const lo = Math.min(...moved.map((n) => n.onset)) - 0.5;
  const hi = Math.max(...moved.map((n) => n.onset)) + 0.5;
  const ev = evaluateNotes(
    ref.filter((n) => n.onset >= lo && n.onset <= hi),
    moved.filter((n) => n.onset >= lo && n.onset <= hi),
    { onsetTol: 0.05 },
  );
  const m = ev.metrics;
  return {
    ref: m.ref,
    est: m.est,
    matched: m.matched,
    precision: m.precision,
    recall: m.recall,
    f1: m.f1,
    onsetErrMedianMs: m.onsetErrMedianMs,
    onsetErrP95Ms: m.onsetErrP95Ms,
    onsetBiasMs: m.onsetBiasMs,
    alignment: { a: al.a, b: al.b, pairs: al.pairs, residualMedianMs: al.residualMs.median },
    window: [lo, hi],
    lostAtStart: ref.filter((n) => n.onset >= al.b && n.onset < lo).length,
    lostAtEnd: ref.filter((n) => n.onset > hi && n.onset <= al.b + al.a * analysedSeconds).length,
  };
}

const AREA_FRACTIONS: Box[] = [
  { x: 0.079, y: 0.949, w: 0.235, h: 0.032 },
  { x: 0.501, y: 0.843, w: 0.313, h: 0.071 },
  { x: 0.026, y: 0.557, w: 0.938, h: 0.21 },
  { x: 0.401, y: 0.818, w: 0.06, h: 0.01 },
];

export function probesFor(width: number, height: number): ProbeSet {
  const odd = (v: number) => Math.round(v) | 1;
  const areas = AREA_FRACTIONS.map((p) => ({ x: odd(p.x * width), y: odd(p.y * height), w: odd(p.w * width), h: Math.max(3, odd(p.h * height)) }));
  const cx = odd(0.3 * width);
  const cy = Math.round(0.949 * height);
  const cols = Array.from({ length: 48 }, (_, k) => ({ x: cx + k, y: cy, w: 1, h: Math.round(0.032 * height) }));
  const ry = odd(0.79 * height);
  const rows = Array.from({ length: 48 }, (_, k) => ({ x: Math.round(0.026 * width), y: ry + k, w: Math.round(0.938 * width), h: 1 }));
  return { areas, cols, rows };
}

export const BAND: Box = { x: 0, y: 0.3, w: 1, h: 0.7 };

export function defaultScenarios(): { capture: CaptureScenario[]; files: FileScenario[] } {
  const bili = probe(path.join(CORPUS, 'bili-A.mp4'));
  const probes = probesFor(bili.width, bili.height);
  return {
    capture: [
      {
        name: '60fps-resize',
        video: 'synthesia-C.mp4',
        viewport: { width: 1280, height: 720 },
        seconds: 6,
        resizeTo: { width: 960, height: 540 },
        via: 'message',
        plan: { calibrateAt: 30, band: { x: 0.05, y: 0.5, w: 0.9, h: 0.45 }, skipEvery: 5, probes: [], probeEvery: 0 },
      },
      {
        name: '30fps-track-end',
        video: 'bili-A.mp4',
        viewport: { width: 1280, height: 720 },
        seconds: 4,
        via: 'track',
        plan: { calibrateAt: 20, band: BAND, skipEvery: 0, probes: [], probeEvery: 0 },
        audio: true,
      },
    ],
    files: [
      { name: 'bili-A', video: 'corpus/bili-A.mp4', plan: { calibrateAt: 10, band: BAND, skipEvery: 0, probes: flatProbes(probes), probeEvery: 150 }, probes },
      { name: 'bili-A-hardware', video: 'corpus/bili-A.mp4', plan: { calibrateAt: 10, band: BAND, skipEvery: 0, probes: [], probeEvery: 0, hardwareAcceleration: 'prefer-hardware' }, maxSeconds: 10 },
      { name: 'synthesia-C-whole', video: 'corpus/synthesia-C.mp4', plan: { calibrateAt: 0, band: null, skipEvery: 0, probes: [], probeEvery: 0 } },
    ],
  };
}

interface CaptureRun {
  name: string;
  video: string;
  viewport: { width: number; height: number };
  seconds: number;
  resizeTo?: { width: number; height: number };
  via: 'message' | 'track' | 'auto';
  plan?: FakePlan;
  sessionPlan?: SessionPlan;
  audio?: boolean;
  size?: { width: number; height: number };
  from?: number;
  loop?: boolean;
}

async function runCapture(ctx: BrowserContext, origin: string, page0: string, s: CaptureRun, log: (m: string) => void) {
  const player = await ctx.newPage();
  await player.setViewportSize(s.viewport);
  const q = new URLSearchParams({ src: `/media/corpus/${s.video}`, ...(s.from ? { t: String(s.from) } : {}), ...(s.loop === false ? { loop: '0' } : {}) });
  await player.goto(`${origin}/static/player.html?${q}`);
  await player.waitForFunction((t0) => (document.querySelector('video')?.currentTime ?? 0) > t0 + 0.3, s.from ?? 0, { timeout: 20000 });
  const page = await ctx.newPage();
  await page.goto(`${origin}${page0}`);
  await page.waitForFunction(() => 'keyfall' in window);
  const start = await page.evaluate((a) => (window as unknown as { keyfall: KeyfallE2E }).keyfall.startCapture(a), { plan: s.plan, sessionPlan: s.sessionPlan, audio: s.audio, size: s.size });
  log(`capture ${s.name}: ${start.surface} "${start.label}" ${start.settings.width}x${start.settings.height}@${start.settings.frameRate}`);
  if (s.via !== 'auto') {
    if (s.resizeTo) {
      await page.waitForTimeout((s.seconds * 1000) / 2);
      await player.setViewportSize(s.resizeTo);
      await page.waitForTimeout((s.seconds * 1000) / 2);
    } else {
      await page.waitForTimeout(s.seconds * 1000);
    }
  }
  const timeoutMs = s.via === 'auto' ? s.seconds * 1000 : 20000;
  const result = await page.evaluate((a) => (window as unknown as { keyfall: KeyfallE2E }).keyfall.stopCapture(a), { via: s.via, timeoutMs });
  await page.close();
  await player.close();
  return { scenario: s.name, start, result };
}

export function flatProbes(p: ProbeSet): Box[] {
  return [...p.areas, ...p.cols, ...p.rows];
}

async function colorCheck(video: string, probes: ProbeSet, samples: { t: number; rgb: number[][] }[], fps: number, mine: Matrix, theirs: Matrix): Promise<ProbeCheck[]> {
  const out: ProbeCheck[] = [];
  const na = probes.areas.length;
  const nc = probes.cols.length;
  for (const s of samples) {
    const index = Math.round(s.t * fps);
    const frame = await readFrameAt(video, Math.max(0, (index - 0.25) / fps));
    const view = rgbaView(frame);
    const at = (p: Box, dx: number, dy: number) => {
      const o = [0, 0, 0];
      meanRgb(view, p.x + dx, p.y + dy, p.x + dx + p.w, p.y + dy + p.h, o);
      return o;
    };
    const got = s.rgb;
    const ref = probes.areas.map((p) => at(p, 0, 0));
    const maxDiff = Math.max(...ref.flatMap((r, i) => r.map((v, c) => Math.abs(v - (got[i]?.[c] ?? NaN)))));
    const maxYuvDiff = Math.max(
      ...ref.flatMap((r, i) => {
        const a = toYuv(r, theirs);
        const b = toYuv(got[i] ?? [NaN, NaN, NaN], mine);
        return a.map((v, c) => Math.abs(v - b[c]));
      }),
    );
    // ffmpeg interpolates chroma differently, only luma compares exactly
    const luma = (rgb: number[] | undefined, m: Matrix) => toYuv(rgb ?? [NaN, NaN, NaN], m)[0];
    const sad = (boxes: Box[], offset: number, dir: 'x' | 'y') =>
      [-2, -1, 0, 1, 2].map((d) => boxes.reduce((sum, b, k) => sum + Math.abs(luma(got[offset + k], mine) - luma(at(b, dir === 'x' ? d : 0, dir === 'y' ? d : 0), theirs)), 0));
    out.push({ t: s.t, index, maxDiff, maxYuvDiff, colSad: sad(probes.cols, na, 'x'), rowSad: sad(probes.rows, na + nc, 'y'), got: got.slice(0, na), ref });
  }
  return out;
}

async function runFile(ctx: BrowserContext, origin: string, page0: string, s: { video: string; plan?: FakePlan; maxSeconds?: number }) {
  const page = await ctx.newPage();
  await page.goto(`${origin}${page0}`);
  await page.waitForFunction(() => 'keyfall' in window);
  const result = await page.evaluate(
    (a) => (window as unknown as { keyfall: KeyfallE2E }).keyfall.runFile({ url: a.url, name: a.name, plan: a.plan, maxSeconds: a.maxSeconds, timeoutMs: 300000 }),
    { url: `/media/${s.video}`, name: path.basename(s.video), plan: s.plan, maxSeconds: s.maxSeconds },
  );
  await page.close();
  return result;
}

async function runSession(ctx: BrowserContext, origin: string, s: SessionScenario, log: (m: string) => void): Promise<SessionRun> {
  const page = '/app-real/session.html';
  const video = `${s.case}.mp4`;
  if (s.capture) {
    const c = s.capture;
    const sessionPlan = c.ignoreFirst || c.skipBlackStart ? { ignoreFirst: c.ignoreFirst ?? 0, skipBlackStart: c.skipBlackStart } : undefined;
    const end = c.untilEnd ? { via: 'auto' as const, from: c.untilEnd.from, loop: false } : { via: 'message' as const };
    const { start, result } = await runCapture(ctx, origin, page, { name: s.name, video, viewport: c.viewport, seconds: c.seconds, size: c.size, sessionPlan, ...end }, log);
    const score = result.vision ? scoreNotes(s.case, result.vision.notes, result.vision.seconds) : null;
    log(`session ${s.name}: ${result.vision?.notes.length ?? 0} notes, F1 ${score ? score.f1.toFixed(3) : '-'}`);
    return { scenario: s.name, case: s.case, kind: 'capture', start, result, score };
  }
  const result = await runFile(ctx, origin, page, { video: `corpus/${video}`, maxSeconds: s.maxSeconds });
  const score = result.vision ? scoreNotes(s.case, result.vision.notes, result.vision.seconds) : null;
  log(`session ${s.name}: ${result.vision?.notes.length ?? 0} notes, F1 ${score ? score.f1.toFixed(3) : '-'}`);
  return { scenario: s.name, case: s.case, kind: 'file', start: null, result, score };
}

export async function runE2E(opts: E2EOptions = {}): Promise<E2EReport> {
  const log = opts.log ?? (() => {});
  const scenarios = opts.capture && opts.files ? { capture: [], files: [] } : defaultScenarios();
  const fake = await buildHarness('fake');
  log(`built fake harness in ${fake.ms.toFixed(0)} ms`);
  const wantReal = !!opts.realWorker || !!opts.session?.length;
  let realDir: string | null = null;
  let real: E2EReport['real'] = null;
  let realBuildMs = 0;
  if (wantReal) {
    try {
      const b = await buildHarness('real');
      realDir = b.dir;
      realBuildMs = b.ms;
    } catch (e) {
      real = { error: `build failed: ${(e as Error).message.replace(/\u001b\[[0-9;]*m/g, '')}` };
    }
  }
  const routes: Record<string, string> = { '/app/': fake.dir, '/media/': path.join(repo, 'tests', 'media'), '/static/': here };
  if (realDir) routes['/app-real/'] = realDir;
  const server = await serve(routes);
  const browserServer = await chromium.launchServer({
    channel: 'chrome',
    headless: true,
    args: [`--auto-select-tab-capture-source-by-title=${PLAYER_TITLE}`, '--autoplay-policy=no-user-gesture-required'],
  });
  const pid = browserServer.process().pid ?? null;
  log(`chrome pid ${pid}`);
  try {
    const browser = await chromium.connect(browserServer.wsEndpoint());
    const report: E2EReport = { chrome: browser.version(), pid, buildMs: fake.ms, capture: [], files: [], real, session: [] };
    const ctx = await browser.newContext();
    for (const s of opts.capture ?? scenarios.capture) report.capture.push(await runCapture(ctx, server.origin, '/app/fake.html', s, log));
    for (const s of opts.files ?? scenarios.files) {
      const video = path.join(repo, 'tests', 'media', s.video);
      const info = probe(video);
      const result = await runFile(ctx, server.origin, '/app/fake.html', s);
      const host = result.report?.host;
      const fps = host && host.wallMs > 0 ? host.frames / (host.wallMs / 1000) : 0;
      log(`file ${s.name}: ${host?.frames ?? 0}/${info.frames} frames, ${fps.toFixed(0)} fps`);
      const flog = result.report?.log;
      const used = Object.keys(flog?.matrices ?? {})[0]?.startsWith('bt601') ? 'bt601' : 'bt709';
      // the corpus is untagged and ffmpeg takes that for bt601
      const colors = s.probes && process.env.KEYFALL_FFMPEG && flog ? await colorCheck(video, s.probes, flog.probes, info.fps, used, 'bt601') : null;
      report.files.push({ scenario: s.name, video: s.video, frames: info.frames, fps, result, colors });
    }
    if (realDir) {
      if (opts.realWorker) {
        const result = await runFile(ctx, server.origin, '/app-real/real.html', { video: opts.realWorker.video, maxSeconds: opts.realWorker.maxSeconds });
        report.real = { buildMs: realBuildMs, result };
      }
      for (const s of opts.session ?? []) report.session.push(await runSession(ctx, server.origin, s, log));
    }
    await ctx.close();
    await browser.close();
    return report;
  } finally {
    await browserServer.close();
    if (pid !== null && alive(pid)) process.kill(pid);
    await server.close();
  }
}

function median(xs: number[]): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[s.length >> 1];
}

function intervals(times: number[]): number[] {
  return times.slice(1).map((t, i) => (t - times[i]) * 1000);
}

export function summarize(r: E2EReport) {
  const round = (x: number, d = 2) => (Number.isFinite(x) ? Number(x.toFixed(d)) : x);
  return {
    chrome: r.chrome,
    buildMs: round(r.buildMs, 0),
    capture: r.capture.map(({ scenario, start, result }) => {
      const h = result.report?.host;
      const log = result.report?.log;
      const span = h ? h.lastT - h.firstT : 0;
      const live = result.live;
      const liveSpan = live.length > 1 ? (live[live.length - 1].at - live[0].at) / 1000 : 0;
      return {
        scenario,
        surface: start.surface,
        label: start.label,
        box: start.box,
        screen: start.screen,
        settings: start.settings,
        audio: start.audio,
        pickMs: round(start.pickMs, 0),
        firstFrameMs: h ? round(h.firstFrameMs, 0) : null,
        formats: h?.formats,
        colorSpaces: h?.colorSpaces,
        sizes: h?.sizes,
        framesRead: h?.frames,
        pushed: h?.pushed,
        skipped: h?.skipped,
        readFps: h && span > 0 ? round((h.frames - 1) / span, 1) : null,
        pushedIntervalMs: log ? { p50: round(median(intervals(log.times))), max: round(Math.max(...intervals(log.times))) } : null,
        copyMs: h?.copyMs,
        pushMs: h?.pushMs,
        maxOpen: h?.maxOpen,
        refreshes: h?.refreshes,
        sizeChanges: h?.sizeChanges,
        liveMessages: live.length,
        livePerSecond: liveSpan > 0 ? round((live.length - 1) / liveSpan, 1) : null,
        calibrations: result.calibrations.map((c) => ({ frame: `${c.frameWidth}x${c.frameHeight}`, preview: c.preview && `${c.preview.width}x${c.preview.height}` })),
        views: log && { whole: log.whole, cropped: log.cropped, misaligned: log.misaligned, uncovered: log.uncovered, overgrown: log.overgrown, outOfFrame: log.outOfFrame, badPlanes: log.badPlanes },
        trackStats: result.captureStats,
        phases: result.phases.map((p) => p.phase),
        warnings: result.vision?.warnings,
        errors: result.errors,
      };
    }),
    files: r.files.map(({ scenario, video, frames, fps, result, colors }) => {
      const h = result.report?.host;
      const log = result.report?.log;
      const times = log?.times ?? [];
      return {
        scenario,
        video,
        framesInFile: frames,
        delivered: log?.pushes,
        monotonic: times.every((t, i) => i === 0 || t > times[i - 1]),
        firstT: times[0],
        lastT: times[times.length - 1],
        medianIntervalMs: round(median(intervals(times)), 3),
        codec: h?.codec,
        decoder: h?.decoder,
        decodeFps: round(fps, 0),
        wallMs: h ? round(h.wallMs, 0) : null,
        firstFrameMs: h ? round(h.firstFrameMs, 0) : null,
        formats: h?.formats,
        colorSpaces: h?.colorSpaces,
        matrices: log?.matrices,
        sizes: h?.sizes,
        copyMs: h?.copyMs,
        maxOpen: h?.maxOpen,
        progress: { n: result.progress.n, last: result.progress.last, monotonic: result.progress.monotonic },
        views: log && { whole: log.whole, cropped: log.cropped, misaligned: log.misaligned, uncovered: log.uncovered, overgrown: log.overgrown, badPlanes: log.badPlanes },
        colorMaxDiff: colors ? round(Math.max(...colors.map((c) => c.maxDiff))) : null,
        colorMaxYuvDiff: colors ? round(Math.max(...colors.map((c) => c.maxYuvDiff))) : null,
        registration: colors && {
          colSad: colors.map((c) => c.colSad.map((v) => round(v, 0))),
          rowSad: colors.map((c) => c.rowSad.map((v) => round(v, 0))),
        },
        phases: result.phases.map((p) => p.phase),
        errors: result.errors,
      };
    }),
    real:
      r.real && 'error' in r.real
        ? r.real
        : r.real && {
            buildMs: round(r.real.buildMs, 0),
            counts: r.real.result.counts,
            phases: r.real.result.phases.map((p) => p.phase),
            vision: visionSummary(r.real.result.vision),
            errors: r.real.result.errors.map((e) => e.message),
            wallMs: round(r.real.result.wallMs, 0),
          },
    session: r.session.map(({ scenario, kind, start, result, score }) => {
      const h = result.report?.host;
      const span = h ? h.lastT - h.firstT : 0;
      const live = result.live;
      const liveSpan = live.length > 1 ? (live[live.length - 1].at - live[0].at) / 1000 : 0;
      return {
        scenario,
        kind,
        box: start ? `${start.box.width}x${start.box.height}` : null,
        framesRead: h?.frames,
        pushed: h?.pushed,
        skipped: h?.skipped,
        readFps: h && span > 0 ? round((h.frames - 1) / span, 1) : null,
        wallFps: h && h.wallMs > 0 ? round(h.frames / (h.wallMs / 1000), 0) : null,
        sizes: h?.sizes,
        copyMs: h?.copyMs,
        pushMs: h?.pushMs,
        maxOpen: h?.maxOpen,
        refreshes: h?.refreshes,
        autoTimedOut: result.autoTimedOut ?? false,
        trackStats: 'captureStats' in result ? result.captureStats : null,
        livePerSecond: liveSpan > 0 ? round((live.length - 1) / liveSpan, 1) : null,
        calibrations: result.calibrations.map((c) => ({ frame: `${c.frameWidth}x${c.frameHeight}`, keys: c.keys, lowest: c.lowest, at: round(c.at, 0) })),
        phases: result.phases.map((p) => p.phase),
        vision: visionSummary(result.vision),
        score: score && {
          ...score,
          precision: round(score.precision, 3),
          recall: round(score.recall, 3),
          f1: round(score.f1, 3),
          onsetErrMedianMs: round(score.onsetErrMedianMs, 1),
          onsetErrP95Ms: round(score.onsetErrP95Ms, 1),
          onsetBiasMs: round(score.onsetBiasMs, 1),
          alignment: { ...score.alignment, a: round(score.alignment.a, 5), b: round(score.alignment.b, 3), residualMedianMs: round(score.alignment.residualMedianMs, 1) },
          window: score.window.map((x) => round(x, 2)),
        },
        errors: result.errors.map((e) => e.message),
        wallMs: round(result.wallMs, 0),
      };
    }),
  };
}

function visionSummary(v: Collected['vision']) {
  return v && { ...v, notes: v.notes.length };
}
