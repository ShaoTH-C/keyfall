import { DEFAULT_VISION_CONFIG } from '../../core/contracts.ts';
import type { AnalysisSession, ArrangeOptions, Calibration, DetectedNote, LiveState, Loudness, PrepareScore, RenderDraft, ScoreDraft, ScoreOptions, ScoreSource, VisionConfig, VisionResult } from '../../core/contracts.ts';
import type { FrameView } from '../../core/frame.ts';
import { setLang } from '../../core/lang.ts';
import type { HandPrior } from '../../core/notation/pitch/ml/hands.ts';
import type { FromAnalysis, HandsModelUrls, ToAnalysis } from '../protocol.ts';
import { Scratch, frameViewOf, isWholeFrame, planCopy, planCovers, previewOf, visibleRect } from './frames.ts';
import type { CopyPlan, FrameLike, FrameSource, Preview, Yuv } from './frames.ts';
import { LoudnessBuilder, VideoClock, playing } from './loudness.ts';
import type { AudioLike, AudioSource } from './loudness.ts';

export interface HostDeps {
  post(msg: FromAnalysis, transfer?: Transferable[]): void;
  createSession(config: Partial<VisionConfig>): AnalysisSession;
  prepareScore: PrepareScore;
  renderDraft: RenderDraft;
  openFile(file: File): Promise<FrameSource>;
  openAudio?(file: File): Promise<AudioSource | null>;
  now?(): number;
  every?(fn: () => void, ms: number): () => void;
  bitmap?(frame: FrameLike, width: number): Promise<ImageBitmap>;
  handPrior?(urls: HandsModelUrls): Promise<HandPrior>;
}

const HANDS_CHORD_TOLERANCE = 0.03;

export interface TimingSummary {
  n: number;
  p50: number;
  p95: number;
  max: number;
}

export interface AudioStats {
  chunks: number;
  failed: number;
  seconds: number;
  bins: number;
  covered: number;
  skewMs: number;
}

export interface RunStats {
  kind: 'capture' | 'file';
  codec: string | null;
  decoder: string | null;
  frames: number;
  pushed: number;
  skipped: number;
  nonMonotonic: number;
  failed: number;
  sizeChanges: number;
  maxOpen: number;
  refreshes: number;
  formats: Record<string, number>;
  colorSpaces: Record<string, number>;
  sizes: Record<string, number>;
  copyMs: TimingSummary;
  pushMs: TimingSummary;
  frameIntervalMs: TimingSummary;
  live: number;
  calibrations: number;
  progress: number;
  previewFrames: number;
  previewFailed: number;
  previewMs: TimingSummary;
  firstT: number;
  lastT: number;
  firstFrameMs: number;
  wallMs: number;
  audio: AudioStats | null;
}

export interface AnalysisHost {
  handle(msg: ToAnalysis): Promise<void>;
  stats(): RunStats | null;
  loudness(): Loudness | null;
}

const LIVE_INTERVAL_MS = 100;
const NOTES_INTERVAL_MS = 500;
const PROGRESS_INTERVAL_MS = 100;
const FRAME_INTERVAL_MS = 120;
const PREVIEW_WIDTH = 640;
const MAX_CONSECUTIVE_FAILURES = 30;
// motion can still bring back an 'ended' session
const CAPTURE_ENDED_S = 5;
// a static tab sends no frames at all, so the last copy is pushed again
const REFRESH_MS = 1000;
const REFRESH_TICK_MS = 250;
// keeps the next real frame newer, 50 ms lost 2-3 frames per run
const REFRESH_LAG_S = 0.25;
const CAPTURE_YUV: Yuv = { matrix: 'bt709', fullRange: false };

class Timings {
  private buf = new Float32Array(4096);
  private n = 0;

  add(ms: number): void {
    this.buf[this.n++ % this.buf.length] = ms;
  }

  summary(): TimingSummary {
    const k = Math.min(this.n, this.buf.length);
    if (!k) return { n: 0, p50: 0, p95: 0, max: 0 };
    const s = this.buf.slice(0, k).sort();
    return { n: this.n, p50: s[k >> 1], p95: s[Math.min(k - 1, Math.floor(k * 0.95))], max: s[k - 1] };
  }
}

interface Run {
  kind: 'capture' | 'file';
  codec: string | null;
  decoder: string | null;
  config: Partial<VisionConfig>;
  session: AnalysisSession;
  yuv: Yuv;
  scratch: Scratch;
  end: () => void;
  stopping: boolean;
  cancelled: boolean;
  fatal: { message: string; detail?: string } | null;
  done: Promise<void>;
  startedAt: number;
  firstFrameAt: number;
  lastT: number;
  prevPushT: number;
  firstT: number;
  phase: LiveState['phase'] | null;
  phaseAt: number;
  calRef: Calibration | null;
  calKey: string;
  liveAt: number;
  notesAt: number;
  width: number;
  height: number;
  open: number;
  maxOpen: number;
  busy: boolean;
  lastView: FrameView | null;
  lastPlan: CopyPlan | null;
  arrivedAt: number;
  realT: number;
  waitingSince: number;
  refreshedAt: number;
  refreshes: number;
  frames: number;
  pushed: number;
  skipped: number;
  nonMonotonic: number;
  failed: number;
  consecutiveFailures: number;
  firstFailure: unknown;
  sizeChanges: number;
  formats: Record<string, number>;
  colorSpaces: Record<string, number>;
  sizes: Record<string, number>;
  copyMs: Timings;
  pushMs: Timings;
  intervalMs: Timings;
  live: number;
  calibrations: number;
  progress: number;
  frameAt: number;
  framePending: boolean;
  previewFrames: number;
  previewFailed: number;
  previewMs: Timings;
  warnings: string[];
  t0Us: number;
  skewMs: number;
  clock: VideoClock;
  audio: LoudnessBuilder | null;
  audioDone: Promise<void>;
  loudness: Loudness | null;
}

function describe(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function failure(e: unknown, prefix = ''): { message: string; detail?: string } {
  return { message: prefix + describe(e), detail: e instanceof Error ? e.stack : undefined };
}

function calibrationKey(c: Calibration): string {
  const k = c.keyboard;
  return [c.source, c.frameWidth, c.frameHeight, c.lowest, c.highest, c.keys.length, k.x, k.y, k.w, k.h, c.hitY, c.whiteWidth]
    .map((v) => (typeof v === 'number' ? v.toFixed(2) : v))
    .join('|');
}

function draftOptions(o: ScoreOptions): Partial<ScoreOptions> {
  const { tempoScale, timeSignature, downbeatShift, pickupQuarters, grid, triplets, handSplit, swapHands, tempoBpm } = o;
  return { tempoScale, timeSignature, downbeatShift, pickupQuarters, grid, triplets, handSplit, swapHands, tempoBpm };
}

function shifted(notes: DetectedNote[], semis: number): DetectedNote[] {
  const out: DetectedNote[] = [];
  for (const n of notes) {
    const pitch = n.pitch + semis;
    if (pitch >= 0 && pitch <= 127) out.push({ ...n, pitch });
  }
  return out;
}

export function createAnalysisHost(deps: HostDeps): AnalysisHost {
  const now = deps.now ?? (() => performance.now());
  const every =
    deps.every ??
    ((fn: () => void, ms: number) => {
      const id = setInterval(fn, ms);
      return () => clearInterval(id);
    });
  const bitmap =
    deps.bitmap ??
    (typeof createImageBitmap === 'function'
      ? (f: FrameLike, width: number) => createImageBitmap(f as unknown as VideoFrame, { resizeWidth: width, resizeQuality: 'medium' })
      : null);
  let run: Run | null = null;
  let last: Run | null = null;
  let lastResult: VisionResult | null = null;
  let lastSource: ScoreSource | null = null;
  let draft: { key: string; source: ScoreSource; draft: ScoreDraft } | null = null;
  let lastFile: { file: File; config: Partial<VisionConfig> } | null = null;
  let hands: { url: string; prior: Promise<HandPrior | null>; error: string | null } | null = null;
  let priorCache: { src: ScoreSource; shift: number; url: string; value: { p?: Float32Array; warning?: string } } | null = null;

  const post = deps.post;

  function postError(e: unknown, prefix = ''): void {
    post({ type: 'error', ...failure(e, prefix) });
  }

  function newRun(kind: Run['kind'], config: Partial<VisionConfig>, session: AnalysisSession, yuv: Yuv): Run {
    const r: Run = {
      kind,
      codec: null,
      decoder: null,
      config,
      session,
      yuv,
      scratch: new Scratch(),
      end: () => {},
      stopping: false,
      cancelled: false,
      fatal: null,
      done: Promise.resolve(),
      startedAt: now(),
      firstFrameAt: NaN,
      lastT: -Infinity,
      prevPushT: NaN,
      firstT: NaN,
      phase: null,
      phaseAt: NaN,
      calRef: null,
      calKey: '',
      liveAt: -Infinity,
      notesAt: -Infinity,
      width: 0,
      height: 0,
      open: 0,
      maxOpen: 0,
      busy: false,
      lastView: null,
      lastPlan: null,
      arrivedAt: NaN,
      realT: NaN,
      waitingSince: NaN,
      refreshedAt: -Infinity,
      refreshes: 0,
      frames: 0,
      pushed: 0,
      skipped: 0,
      nonMonotonic: 0,
      failed: 0,
      consecutiveFailures: 0,
      firstFailure: undefined,
      sizeChanges: 0,
      formats: {},
      colorSpaces: {},
      sizes: {},
      copyMs: new Timings(),
      pushMs: new Timings(),
      intervalMs: new Timings(),
      live: 0,
      calibrations: 0,
      progress: 0,
      frameAt: -Infinity,
      framePending: false,
      previewFrames: 0,
      previewFailed: 0,
      previewMs: new Timings(),
      warnings: [],
      t0Us: NaN,
      skewMs: -Infinity,
      clock: new VideoClock(),
      audio: null,
      audioDone: Promise.resolve(),
      loudness: null,
    };
    run = r;
    last = r;
    lastResult = null;
    lastSource = null;
    draft = null;
    return r;
  }

  async function preview(r: Run, frame: FrameLike | null, plan: CopyPlan, view: FrameView): Promise<Preview | null> {
    try {
      if (isWholeFrame(plan)) return previewOf(view, PREVIEW_WIDTH);
      if (!frame) return null;
      const full = planCopy(frame, null, r.yuv);
      const data = new Uint8Array(frame.allocationSize(full.options));
      return previewOf(frameViewOf(full, data, await frame.copyTo(data, full.options)), PREVIEW_WIDTH);
    } catch (e) {
      r.warnings.push(`calibration preview failed: ${describe(e)}`);
      return null;
    }
  }

  async function report(r: Run, state: LiveState, t: number, frame: FrameLike | null, plan: CopyPlan, view: FrameView): Promise<void> {
    let force = false;
    if (state.phase !== r.phase) {
      r.phase = state.phase;
      r.phaseAt = t;
      force = true;
      if (r.kind === 'capture') post({ type: 'phase', phase: state.phase });
    }
    const cal = state.calibration;
    if (cal && cal !== r.calRef) {
      r.calRef = cal;
      const key = calibrationKey(cal);
      if (key !== r.calKey) {
        r.calKey = key;
        const p = await preview(r, frame, plan, view);
        r.calibrations++;
        post({ type: 'calibration', calibration: cal, preview: p }, p ? [p.data.buffer as ArrayBuffer] : []);
      }
    }
    const wall = now();
    if (force || wall - r.liveAt >= LIVE_INTERVAL_MS) {
      r.liveAt = wall;
      r.live++;
      post({ type: 'live', state });
    }
    if (state.phase === 'tracking' && wall - r.notesAt >= NOTES_INTERVAL_MS && r.session.liveNotes) {
      r.notesAt = wall;
      const notes = r.session.liveNotes();
      if (notes) post({ type: 'live-notes', notes, t: state.videoTime });
    }
  }

  function offerFrame(r: Run, frame: FrameLike, t: number, live: boolean): void {
    if (!bitmap || r.framePending || r.stopping || r.cancelled || r.fatal) return;
    const wall = now();
    if (wall - r.frameAt < FRAME_INTERVAL_MS || (!live && wall - r.liveAt < FRAME_INTERVAL_MS)) return;
    r.frameAt = wall;
    r.framePending = true;
    const settle = () => {
      r.framePending = false;
      r.previewMs.add(now() - wall);
    };
    let made: Promise<ImageBitmap>;
    try {
      made = bitmap(frame, Math.min(PREVIEW_WIDTH, visibleRect(frame).width));
    } catch {
      settle();
      r.previewFailed++;
      return;
    }
    made.then(
      (b) => {
        settle();
        if (r.stopping || r.cancelled || r.fatal || run !== r) {
          b.close();
          return;
        }
        r.previewFrames++;
        post({ type: 'frame', bitmap: b, t }, [b]);
      },
      () => {
        settle();
        r.previewFailed++;
      },
    );
  }

  function noteFailure(r: Run, e: unknown): void {
    if (!r.failed) r.firstFailure = e;
    r.failed++;
    r.consecutiveFailures++;
    if (r.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) r.fatal ??= failure(r.firstFailure, `${r.consecutiveFailures} frames in a row failed; first: `);
  }

  async function processFrame(r: Run, frame: FrameLike, t: number): Promise<void> {
    r.open++;
    if (r.open > r.maxOpen) r.maxOpen = r.open;
    if (!r.frames++) r.firstFrameAt = now();
    r.arrivedAt = now();
    // AudioData is stamped in performance.now(), VideoFrame in TimeTicks
    if (r.kind === 'capture') r.skewMs = Math.max(r.skewMs, frame.timestamp / 1000 - r.arrivedAt);
    r.busy = true;
    const lives = r.live;
    let fresh = false;
    try {
      if (!(t > r.lastT)) {
        r.nonMonotonic++;
        return;
      }
      fresh = true;
      r.lastT = t;
      r.realT = t;
      if (Number.isNaN(r.firstT)) r.firstT = t;
      const session = r.session;
      if (!session.wants(t)) {
        r.skipped++;
        return;
      }
      const vr = visibleRect(frame);
      if (vr.width !== r.width || vr.height !== r.height) {
        if (r.width) r.sizeChanges++;
        r.width = vr.width;
        r.height = vr.height;
      }
      const sizeKey = `${vr.width}x${vr.height}`;
      r.sizes[sizeKey] = (r.sizes[sizeKey] ?? 0) + 1;
      const fmt = String(frame.format);
      r.formats[fmt] = (r.formats[fmt] ?? 0) + 1;
      const cs = `${frame.colorSpace.matrix}/${frame.colorSpace.fullRange}`;
      r.colorSpaces[cs] = (r.colorSpaces[cs] ?? 0) + 1;
      const plan = planCopy(frame, session.wantedRect(vr.width, vr.height), r.yuv);
      const data = r.scratch.take(frame.allocationSize(plan.options));
      r.lastView = null;
      const c0 = now();
      const layout = await frame.copyTo(data, plan.options);
      const c1 = now();
      if (r.cancelled || session !== r.session) return;
      const view = frameViewOf(plan, data, layout);
      const state = session.push(view, t);
      const c2 = now();
      r.clock.push(t, state.videoTime, playing(state.phase));
      if (r.kind === 'capture') {
        r.lastView = view;
        r.lastPlan = plan;
      }
      r.copyMs.add(c1 - c0);
      r.pushMs.add(c2 - c1);
      if (!Number.isNaN(r.prevPushT)) r.intervalMs.add((t - r.prevPushT) * 1000);
      r.prevPushT = t;
      r.pushed++;
      r.consecutiveFailures = 0;
      await report(r, state, t, frame, plan, view);
    } catch (e) {
      noteFailure(r, e);
    } finally {
      if (fresh && r.kind === 'file') offerFrame(r, frame, t, r.live !== lives);
      frame.close();
      r.open--;
      r.busy = false;
    }
  }

  function videoOver(r: Run): boolean {
    return r.kind === 'capture' && r.phase === 'ended' && r.lastT - r.phaseAt >= CAPTURE_ENDED_S - 1e-6;
  }

  // idle counts from when the loop started waiting, queued frames must not be overtaken
  function refresh(r: Run): void {
    const view = r.lastView;
    const plan = r.lastPlan;
    if (!view || !plan || r.busy || r.stopping || r.cancelled || r.fatal) return;
    const wall = now();
    if (!(wall - r.waitingSince >= REFRESH_MS) || wall - r.refreshedAt < REFRESH_MS) return;
    const t = r.realT + (wall - r.arrivedAt) / 1000 - REFRESH_LAG_S;
    if (!(t > r.lastT)) return;
    r.refreshedAt = wall;
    const session = r.session;
    try {
      if (!session.wants(t) || !planCovers(plan, session.wantedRect(plan.frameWidth, plan.frameHeight))) return;
      r.lastT = t;
      const state = session.push(view, t);
      r.clock.push(t, state.videoTime, playing(state.phase));
      r.refreshes++;
      r.consecutiveFailures = 0;
      report(r, state, t, null, plan, view).catch((e: unknown) => noteFailure(r, e));
    } catch (e) {
      noteFailure(r, e);
    }
    if (r.fatal || videoOver(r)) {
      r.stopping = true;
      r.end();
    }
  }

  function runWarnings(r: Run): string[] {
    const w = [...r.warnings];
    if (r.failed) w.push(`${r.failed} frames failed in analysis (first: ${describe(r.firstFailure)})`);
    if (r.nonMonotonic) w.push(`${r.nonMonotonic} frames dropped: timestamps not increasing`);
    if (r.sizeChanges) w.push(`frame size changed ${r.sizeChanges} times (last ${r.width}x${r.height})`);
    const work = r.copyMs.summary().p95 + r.pushMs.summary().p95;
    const interval = r.intervalMs.summary().p50;
    if (r.kind === 'capture' && interval > 0 && work > 0.8 * interval) {
      w.push(`frame processing p95 ${work.toFixed(1)} ms is close to the ${interval.toFixed(1)} ms frame interval; capture may drop frames`);
    }
    return w;
  }

  function buildLoudness(r: Run): Loudness | null {
    const audio = r.audio;
    if (!audio) return null;
    if (!audio.chunks) {
      r.warnings.push(audio.failed ? `audio: none of ${audio.failed} chunks could be read` : 'audio: no sound arrived');
      return null;
    }
    const offset = r.kind === 'capture' ? (r.skewMs * 1000 - r.t0Us) / 1e6 : 0;
    const l = audio.build((ta) => r.clock.toVideo(ta + offset));
    if (!l) r.warnings.push('audio: none of it fell on the video timeline');
    if (audio.failed) r.warnings.push(`audio: ${audio.failed} chunks could not be read`);
    return l;
  }

  async function finishRun(r: Run): Promise<void> {
    if (run === r) run = null;
    if (r.cancelled) return;
    if (r.fatal) post({ type: 'error', ...r.fatal });
    if (!r.pushed) {
      if (!r.fatal) post({ type: 'error', message: 'no frames were analysed' });
      return;
    }
    post({ type: 'phase', phase: 'analyzing' });
    let result: VisionResult;
    try {
      result = await r.session.finishAsync();
    } catch (e) {
      postError(e, 'vision finish failed: ');
      return;
    }
    const loudness = buildLoudness(r);
    r.loudness = loudness;
    lastResult = { ...result, warnings: [...result.warnings, ...runWarnings(r)] };
    lastSource = loudness ? { notes: lastResult.notes, loudness } : { notes: lastResult.notes };
    post(loudness ? { type: 'vision', result: lastResult, loudness } : { type: 'vision', result: lastResult });
    post({ type: 'phase', phase: 'done' });
  }

  async function audioLoop(r: Run, reader: ReadableStreamDefaultReader<AudioLike>): Promise<void> {
    const audio = r.audio as LoudnessBuilder;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        try {
          if (!r.cancelled) audio.add(value);
        } finally {
          value.close();
        }
      }
    } catch (e) {
      if (!r.cancelled) r.warnings.push(`audio stream failed: ${describe(e)}`);
    } finally {
      reader.releaseLock();
    }
  }

  async function captureLoop(r: Run, reader: ReadableStreamDefaultReader<FrameLike>, audioReader: ReadableStreamDefaultReader<AudioLike> | null): Promise<void> {
    let sourceEnded = false;
    const stopRefresh = every(() => refresh(r), REFRESH_TICK_MS);
    try {
      while (!r.stopping && !r.cancelled) {
        r.waitingSince = now();
        const { value, done } = await reader.read();
        r.waitingSince = NaN;
        if (done) {
          sourceEnded = !r.stopping && !r.cancelled;
          break;
        }
        if (Number.isNaN(r.t0Us)) r.t0Us = value.timestamp;
        await processFrame(r, value, (value.timestamp - r.t0Us) / 1e6);
        if (r.fatal || videoOver(r)) {
          r.stopping = true;
          await reader.cancel(r.fatal ? r.fatal.message : 'the video ended');
          break;
        }
      }
    } catch (e) {
      if (!r.cancelled) r.fatal ??= failure(e, 'capture stream failed: ');
    } finally {
      stopRefresh();
      reader.releaseLock();
    }
    if (audioReader) {
      await audioReader.cancel().catch(() => {});
      await r.audioDone;
    }
    if (sourceEnded) post({ type: 'phase', phase: 'ended' });
    await finishRun(r);
  }

  function startCapture(msg: Extract<ToAnalysis, { type: 'start-capture' }>): void {
    lastFile = null;
    let session: AnalysisSession;
    try {
      session = deps.createSession(msg.config);
    } catch (e) {
      postError(e, 'could not start the analysis: ');
      msg.readable.cancel().catch((err: unknown) => postError(err, 'could not release the capture stream: '));
      msg.audio?.cancel().catch((err: unknown) => postError(err, 'could not release the audio stream: '));
      return;
    }
    const reader = (msg.readable as ReadableStream<FrameLike>).getReader();
    const audioReader = msg.audio ? (msg.audio as ReadableStream<AudioLike>).getReader() : null;
    const r = newRun('capture', msg.config, session, CAPTURE_YUV);
    if (audioReader) {
      r.audio = new LoudnessBuilder();
      r.audioDone = audioLoop(r, audioReader);
    }
    r.end = () => {
      reader.cancel().catch((e: unknown) => r.warnings.push(`stream cancel failed: ${describe(e)}`));
      audioReader?.cancel().catch(() => {});
    };
    post({ type: 'source', info: { kind: 'capture', label: msg.label, surface: msg.surface, audio: audioReader !== null } });
    r.done = captureLoop(r, reader, audioReader);
  }

  async function openAudio(r: Run, file: File): Promise<AudioSource | null> {
    if (!deps.openAudio) return null;
    try {
      const src = await deps.openAudio(file);
      if (!src) r.warnings.push('audio: the file has no audio track; the score gets no dynamics');
      return src;
    } catch (e) {
      r.warnings.push(`audio: track not decoded (${describe(e)}); the score gets no dynamics`);
      return null;
    }
  }

  async function fileAudioLoop(r: Run, src: AudioSource, end: number, signal: AbortSignal): Promise<void> {
    const audio = r.audio as LoudnessBuilder;
    try {
      for await (const chunk of src.chunks({ end, signal })) {
        try {
          if (!r.fatal && !r.cancelled) audio.add(chunk);
        } finally {
          chunk.close();
        }
        if (r.fatal || r.cancelled) break;
      }
    } catch (e) {
      if (!r.cancelled) r.warnings.push(`audio: decoding failed (${describe(e)})`);
    } finally {
      src.close();
    }
  }

  async function fileLoop(r: Run, file: File, signal: AbortSignal): Promise<void> {
    let src: FrameSource | null = null;
    try {
      src = await deps.openFile(file);
      const info = src.info;
      r.yuv = info.yuv;
      r.codec = info.codec;
      r.decoder = info.decoder;
      const audio = r.cancelled || r.stopping ? null : await openAudio(r, file);
      post({ type: 'source', info: { kind: 'file', name: file.name, size: file.size, duration: info.duration, audio: audio !== null } });
      post({ type: 'phase', phase: 'decoding' });
      if (info.rotation) r.warnings.push(`video carries ${info.rotation} degree rotation metadata; analysed unrotated`);
      const end = info.start + (r.config.maxSeconds ?? DEFAULT_VISION_CONFIG.maxSeconds);
      const total = info.duration === null ? 0 : Math.min(info.duration, end) - info.start;
      if (audio) {
        r.audio = new LoudnessBuilder();
        r.audioDone = fileAudioLoop(r, audio, end, signal);
      }
      let at = -Infinity;
      for await (const { frame, t } of src.frames({ end, signal })) {
        await processFrame(r, frame, t);
        if (r.fatal || r.stopping || r.cancelled) break;
        if (now() - at >= PROGRESS_INTERVAL_MS) {
          at = now();
          r.progress++;
          post({ type: 'progress', done: t - info.start, total });
        }
      }
      if (!r.cancelled && !r.fatal) {
        r.progress++;
        const done = !r.stopping ? total : Number.isFinite(r.lastT) ? r.lastT - info.start : 0;
        post({ type: 'progress', done, total });
      }
    } catch (e) {
      if (!r.cancelled) r.fatal ??= failure(e, 'decoding failed: ');
    } finally {
      src?.close();
    }
    await r.audioDone;
    await finishRun(r);
  }

  function startFile(file: File, config: Partial<VisionConfig>): void {
    lastFile = { file, config };
    // container PTS are already video time
    const cfg: Partial<VisionConfig> = { ...config, playbackRate: 1, source: 'file' };
    let session: AnalysisSession;
    try {
      session = deps.createSession(cfg);
    } catch (e) {
      postError(e, 'could not start the analysis: ');
      return;
    }
    const abort = new AbortController();
    const r = newRun('file', cfg, session, { matrix: 'bt601', fullRange: false });
    r.end = () => abort.abort();
    r.done = fileLoop(r, file, abort.signal);
  }

  async function endRun(cancel: boolean): Promise<void> {
    const r = run;
    if (!r) return;
    if (cancel) r.cancelled = true;
    if (!r.stopping) {
      r.stopping = true;
      r.end();
    }
    await r.done;
  }

  async function setCalibration(cal: Calibration): Promise<void> {
    const r = run;
    if (r?.kind === 'capture' && r.stopping) return;
    if (r?.kind === 'capture' && !r.stopping) {
      const config = { ...r.config, calibration: cal };
      r.session = deps.createSession(config);
      r.config = config;
      r.phase = null;
      r.clock = new VideoClock();
      r.calRef = null;
      r.calKey = calibrationKey(cal);
      r.warnings.push(`calibration replaced at ${Math.max(0, r.lastT).toFixed(2)} s; frames before it were discarded`);
      post({ type: 'calibration', calibration: cal, preview: null });
      return;
    }
    if (lastFile) {
      const { file, config } = lastFile;
      await endRun(true);
      startFile(file, { ...config, calibration: cal });
      return;
    }
    post({ type: 'error', message: 'set-calibration: no capture or file to apply it to; pass config.calibration when starting' });
  }

  async function handPriorFor(source: ScoreSource, urls?: HandsModelUrls): Promise<{ p?: Float32Array; warning?: string }> {
    if (!urls || !deps.handPrior || !source.notes.length) return {};
    if (source.rhythm && source.rhythm.notes.length && source.rhythm.notes.every((n) => n.hand)) return {};
    if (!hands || hands.url !== urls.modelUrl) {
      const h: NonNullable<typeof hands> = { url: urls.modelUrl, prior: Promise.resolve(null), error: null };
      h.prior = deps.handPrior(urls).catch((e: unknown) => {
        h.error = e instanceof Error ? e.message : String(e);
        return null;
      });
      hands = h;
    }
    const h = hands;
    const prior = await h.prior;
    if (!prior) return { warning: `learned hand model unavailable (${h.error ?? 'not loaded'}): staves split by the rules` };
    try {
      return { p: await prior(source.notes, { chordTolerance: HANDS_CHORD_TOLERANCE }) };
    } catch (e) {
      return { warning: `learned hand model failed (${e instanceof Error ? e.message : String(e)}): staves split by the rules` };
    }
  }

  async function score(options: ScoreOptions, pitchShift: number, arrange?: ArrangeOptions, urls?: HandsModelUrls): Promise<void> {
    const src = lastSource;
    if (!src) {
      post({ type: 'error', message: 'score: no vision result yet' });
      return;
    }
    post({ type: 'phase', phase: 'scoring' });
    const key = JSON.stringify([draftOptions(options), pitchShift, urls?.modelUrl ?? null]);
    if (!draft || draft.source !== src || draft.key !== key) {
      let source: ScoreSource;
      if (pitchShift && src.rhythm) {
        // grid ids index the source notes, so only the grid may drop unplayable pitches
        const notes = src.notes.map((n) => ({ ...n, pitch: n.pitch + pitchShift }));
        const grid = src.rhythm.notes.filter((n) => n.pitch + pitchShift >= 0 && n.pitch + pitchShift <= 127).map((n) => ({ ...n, pitch: n.pitch + pitchShift }));
        source = { notes, rhythm: { ...src.rhythm, notes: grid }, loudness: src.loudness, pedal: src.pedal };
      } else {
        source = { notes: pitchShift ? shifted(src.notes as DetectedNote[], pitchShift) : src.notes, rhythm: src.rhythm, loudness: src.loudness, pedal: src.pedal };
      }
      // the model reads absolute pitch, so after the shift
      const url = urls?.modelUrl ?? '';
      const c = priorCache;
      const prior = c && c.src === src && c.shift === pitchShift && c.url === url ? c.value : await handPriorFor(source, urls);
      priorCache = { src, shift: pitchShift, url, value: prior };
      if (prior.p) source.handPrior = prior.p;
      const prepared = deps.prepareScore(source, options);
      if (prior.warning) prepared.warnings.push(prior.warning);
      draft = { key, source: src, draft: prepared };
    }
    post({ type: 'score', result: deps.renderDraft({ ...draft.draft, opts: options }, arrange) });
    post({ type: 'phase', phase: 'done' });
  }

  function startNotes(msg: Extract<ToAnalysis, { type: 'start-notes' }>): void {
    lastFile = null;
    lastResult = null;
    draft = null;
    lastSource = { notes: msg.notes, rhythm: msg.rhythm, ...(msg.pedal ? { pedal: msg.pedal } : {}) };
    post({ type: 'source', info: msg.info });
    post({ type: 'notes', notes: msg.notes, hints: msg.hints });
    post({ type: 'phase', phase: 'done' });
  }

  async function dispatch(msg: ToAnalysis): Promise<void> {
    try {
      switch (msg.type) {
        case 'start-capture':
          await endRun(true);
          startCapture(msg);
          break;
        case 'start-file':
          await endRun(true);
          startFile(msg.file, msg.config);
          break;
        case 'start-notes':
          await endRun(true);
          startNotes(msg);
          break;
        case 'set-calibration':
          await setCalibration(msg.calibration);
          break;
        case 'stop':
          await endRun(false);
          break;
        case 'cancel':
          if (run) {
            await endRun(true);
            post({ type: 'phase', phase: 'ended', message: 'cancelled' });
          }
          break;
        case 'score':
          if (msg.lang) setLang(msg.lang);
          await score(msg.options, msg.pitchShift ?? 0, msg.arrange, msg.hands);
          break;
      }
    } catch (e) {
      postError(e, `${msg.type}: `);
    }
  }

  let pending: Promise<void> | null = null;

  // one at a time, a 'score' right after 'stop' has to wait for the result
  function handle(msg: ToAnalysis): Promise<void> {
    const p = pending ? pending.then(() => dispatch(msg)) : dispatch(msg);
    const settled = p.then(() => {
      if (pending === settled) pending = null;
    });
    pending = settled;
    return p;
  }

  function audioStats(r: Run): AudioStats | null {
    const a = r.audio;
    if (!a) return null;
    const l = r.loudness;
    let finite = 0;
    if (l) for (let i = 0; i < l.db.length; i++) if (l.db[i] === l.db[i]) finite++;
    return { chunks: a.chunks, failed: a.failed, seconds: a.seconds, bins: l ? l.db.length : 0, covered: l && l.db.length ? finite / l.db.length : 0, skewMs: r.skewMs };
  }

  function stats(): RunStats | null {
    const r = last;
    if (!r) return null;
    return {
      kind: r.kind,
      codec: r.codec,
      decoder: r.decoder,
      frames: r.frames,
      pushed: r.pushed,
      skipped: r.skipped,
      nonMonotonic: r.nonMonotonic,
      failed: r.failed,
      sizeChanges: r.sizeChanges,
      maxOpen: r.maxOpen,
      refreshes: r.refreshes,
      formats: { ...r.formats },
      colorSpaces: { ...r.colorSpaces },
      sizes: { ...r.sizes },
      copyMs: r.copyMs.summary(),
      pushMs: r.pushMs.summary(),
      frameIntervalMs: r.intervalMs.summary(),
      live: r.live,
      calibrations: r.calibrations,
      progress: r.progress,
      previewFrames: r.previewFrames,
      previewFailed: r.previewFailed,
      previewMs: r.previewMs.summary(),
      firstT: r.firstT,
      lastT: r.lastT,
      firstFrameMs: r.firstFrameAt - r.startedAt,
      wallMs: now() - r.startedAt,
      audio: audioStats(r),
    };
  }

  return { handle, stats, loudness: () => last?.loudness ?? null };
}
