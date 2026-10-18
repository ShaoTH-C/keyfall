// Chrome has MediaStreamTrackProcessor on Window only, so the streams are made here

export type Surface = 'browser' | 'window' | 'monitor' | 'unknown';
export type FocusBehavior = 'focus-captured-surface' | 'focus-capturing-application' | 'no-focus-change';

interface TrackProcessor<T> {
  readonly readable: ReadableStream<T>;
}
type TrackProcessorCtor = new <T>(init: { track: MediaStreamTrack; maxBufferSize?: number }) => TrackProcessor<T>;

interface FocusController {
  setFocusBehavior(behavior: FocusBehavior): void;
}

interface VideoTrackStats {
  readonly deliveredFrames: number;
  readonly discardedFrames: number;
  readonly totalFrames: number;
}

export interface DisplayMediaOptions extends DisplayMediaStreamOptions {
  audio?: boolean | (MediaTrackConstraints & { suppressLocalAudioPlayback?: boolean });
  controller?: FocusController;
  preferCurrentTab?: boolean;
  selfBrowserSurface?: 'include' | 'exclude';
  surfaceSwitching?: 'include' | 'exclude';
  monitorTypeSurfaces?: 'include' | 'exclude';
  systemAudio?: 'include' | 'exclude';
  windowAudio?: 'system' | 'window' | 'exclude';
  audioSelection?: 'preferred';
}

export interface CaptureOptions {
  audio?: boolean;
  focus?: FocusBehavior;
  size?: { width: number; height: number };
  onEnded?: () => void;
}

export interface CaptureStats {
  delivered: number | null;
  discarded: number | null;
  total: number | null;
}

export interface CaptureHandle {
  stream: MediaStream;
  track: MediaStreamTrack;
  audio: MediaStreamTrack | null;
  readable: ReadableStream<VideoFrame>;
  audioReadable: ReadableStream<AudioData> | null;
  label: string;
  surface: Surface;
  settings: MediaTrackSettings;
  box: { width: number; height: number };
  stats(): CaptureStats;
  stop(): void;
}

export const FALLBACK_SIZE = { width: 1920, height: 1080 };

// a bigger box makes Chrome render the tab at up to 2x and drop frames
export function screenBox(scr: { width: number; height: number } | undefined, dpr: number | undefined): { width: number; height: number } {
  const k = dpr && dpr > 0 ? dpr : 1;
  if (!scr || !(scr.width > 0) || !(scr.height > 0)) return FALLBACK_SIZE;
  return { width: Math.min(3840, Math.round(scr.width * k)), height: Math.min(2160, Math.round(scr.height * k)) };
}

export function displayMediaOptions(opts: { audio: boolean; controller?: FocusController; size?: { width: number; height: number } }): DisplayMediaOptions {
  const { audio, controller, size = FALLBACK_SIZE } = opts;
  return {
    video: {
      displaySurface: 'browser',
      // Chrome gives 30 unless asked, and only takes ideal and max
      frameRate: { ideal: 60, max: 60 },
      width: { ideal: size.width, max: Math.max(size.width, 3840) },
      height: { ideal: size.height, max: Math.max(size.height, 2160) },
    },
    audio: audio ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false, suppressLocalAudioPlayback: false } : false,
    ...(controller ? { controller } : {}),
    preferCurrentTab: false,
    selfBrowserSurface: 'exclude',
    surfaceSwitching: 'include',
    monitorTypeSurfaces: 'exclude',
    systemAudio: 'exclude',
    ...(audio ? { windowAudio: 'window' as const, audioSelection: 'preferred' as const } : {}),
  };
}

function surfaceOf(s: string | undefined): Surface {
  return s === 'browser' || s === 'window' || s === 'monitor' ? s : 'unknown';
}

function stopAll(stream: MediaStream): void {
  for (const t of stream.getTracks()) t.stop();
}

export async function startCapture(opts: CaptureOptions = {}): Promise<CaptureHandle> {
  const g = globalThis as { MediaStreamTrackProcessor?: TrackProcessorCtor; CaptureController?: new () => FocusController };
  const Processor = g.MediaStreamTrackProcessor;
  if (!Processor) throw new Error('this browser cannot read captured frames (no MediaStreamTrackProcessor); use Chrome or Edge');
  const controller = g.CaptureController ? new g.CaptureController() : undefined;
  controller?.setFocusBehavior(opts.focus ?? 'focus-captured-surface');
  const size = opts.size ?? screenBox(globalThis.screen, globalThis.devicePixelRatio);
  const stream = await navigator.mediaDevices.getDisplayMedia(displayMediaOptions({ audio: !!opts.audio, controller, size }));
  const track = stream.getVideoTracks()[0];
  if (!track) {
    stopAll(stream);
    throw new Error('the capture has no video track');
  }
  const settings = track.getSettings();
  const surface = surfaceOf(settings.displaySurface);
  const audio = stream.getAudioTracks()[0] ?? null;
  let readable: ReadableStream<VideoFrame>;
  let audioReadable: ReadableStream<AudioData> | null = null;
  try {
    // window capture allows 2 open frames, a tab 10
    readable = new Processor<VideoFrame>({ track, maxBufferSize: surface === 'browser' ? 4 : 2 }).readable;
    // 2048 samples a chunk, so about 10 s
    if (audio) audioReadable = new Processor<AudioData>({ track: audio, maxBufferSize: 256 }).readable;
  } catch (e) {
    stopAll(stream);
    throw e;
  }
  let stopped = false;
  track.addEventListener(
    'ended',
    () => {
      if (stopped) return;
      stopped = true;
      stopAll(stream);
      opts.onEnded?.();
    },
    { once: true },
  );
  return {
    stream,
    track,
    audio,
    readable,
    audioReadable,
    label: track.label,
    surface,
    settings,
    box: size,
    stats() {
      const s = (track as MediaStreamTrack & { stats?: VideoTrackStats }).stats;
      return s ? { delivered: s.deliveredFrames, discarded: s.discardedFrames, total: s.totalFrames } : { delivered: null, discarded: null, total: null };
    },
    stop() {
      stopped = true;
      stopAll(stream);
    },
  };
}
