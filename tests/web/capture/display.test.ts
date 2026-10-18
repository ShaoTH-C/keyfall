import { afterEach, describe, expect, it, vi } from 'vitest';
import { displayMediaOptions, screenBox, startCapture } from '../../../src/web/capture/display.ts';
import type { DisplayMediaOptions } from '../../../src/web/capture/display.ts';

class FakeTrack extends EventTarget {
  readonly kind: string;
  readonly label: string;
  readonly stats?: { deliveredFrames: number; discardedFrames: number; totalFrames: number };
  private readonly settings: MediaTrackSettings;
  stopped = false;

  constructor(kind: string, label: string, settings: MediaTrackSettings, stats?: FakeTrack['stats']) {
    super();
    this.kind = kind;
    this.label = label;
    this.settings = settings;
    this.stats = stats;
  }

  getSettings(): MediaTrackSettings {
    return this.settings;
  }
  stop(): void {
    this.stopped = true;
  }
}

function install(surface: string, opts: { audio?: boolean; noProcessor?: boolean } = {}) {
  const calls: string[] = [];
  const video = new FakeTrack('video', 'KEYFALL-PLAYER', { displaySurface: surface, width: 1280, height: 720, frameRate: 60 }, { deliveredFrames: 10, discardedFrames: 1, totalFrames: 11 });
  const audio = opts.audio ? new FakeTrack('audio', 'tab audio', {}) : null;
  const stream = {
    getVideoTracks: () => [video],
    getAudioTracks: () => (audio ? [audio] : []),
    getTracks: () => (audio ? [video, audio] : [video]),
  };
  let options: DisplayMediaOptions | undefined;
  const processors: { track: unknown; maxBufferSize?: number }[] = [];
  vi.stubGlobal('navigator', {
    mediaDevices: {
      getDisplayMedia: async (o: DisplayMediaOptions) => {
        calls.push('getDisplayMedia');
        options = o;
        return stream;
      },
    },
  });
  vi.stubGlobal(
    'CaptureController',
    class {
      setFocusBehavior(b: string) {
        calls.push(`focus:${b}`);
      }
    },
  );
  if (!opts.noProcessor) {
    vi.stubGlobal(
      'MediaStreamTrackProcessor',
      class {
        readonly readable = new ReadableStream();
        constructor(init: { track: unknown; maxBufferSize?: number }) {
          processors.push(init);
          calls.push('processor');
        }
      },
    );
  } else {
    vi.stubGlobal('MediaStreamTrackProcessor', undefined);
  }
  return { calls, video, audio, processors, options: () => options };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('screenBox', () => {
  it('is the screen in device pixels, capped at 4K', () => {
    expect(screenBox({ width: 1536, height: 864 }, 1.25)).toEqual({ width: 1920, height: 1080 });
    expect(screenBox({ width: 1707, height: 1067 }, 1.5)).toEqual({ width: 2561, height: 1601 });
    expect(screenBox({ width: 3840, height: 2160 }, 2)).toEqual({ width: 3840, height: 2160 });
    expect(screenBox({ width: 1366, height: 768 }, undefined)).toEqual({ width: 1366, height: 768 });
  });

  it('falls back to 1080p without a usable screen', () => {
    expect(screenBox(undefined, 1)).toEqual({ width: 1920, height: 1080 });
    expect(screenBox({ width: 0, height: 0 }, 1)).toEqual({ width: 1920, height: 1080 });
  });
});

describe('displayMediaOptions', () => {
  it('asks for a 60 fps browser tab, never min/exact, and no self capture', () => {
    const o = displayMediaOptions({ audio: false });
    expect(o.video).toEqual({
      displaySurface: 'browser',
      frameRate: { ideal: 60, max: 60 },
      width: { ideal: 1920, max: 3840 },
      height: { ideal: 1080, max: 2160 },
    });
    expect(o).toMatchObject({ audio: false, preferCurrentTab: false, selfBrowserSurface: 'exclude', surfaceSwitching: 'include', monitorTypeSurfaces: 'exclude', systemAudio: 'exclude' });
    expect(o).not.toHaveProperty('windowAudio');
    expect(o).not.toHaveProperty('controller');
    // getDisplayMedia throws a TypeError on these
    expect(JSON.stringify(o)).not.toMatch(/"(min|exact|advanced)"/);
  });

  it('requests unprocessed audio when asked', () => {
    const o = displayMediaOptions({ audio: true });
    expect(o.audio).toEqual({ echoCancellation: false, noiseSuppression: false, autoGainControl: false, suppressLocalAudioPlayback: false });
    expect(o).toMatchObject({ windowAudio: 'window', audioSelection: 'preferred' });
    expect(o).not.toHaveProperty('restrictOwnAudio');
  });

  it('takes a different capture size', () => {
    const o = displayMediaOptions({ audio: false, size: { width: 2560, height: 1440 } });
    expect(o.video).toMatchObject({ width: { ideal: 2560, max: 3840 }, height: { ideal: 1440, max: 2160 } });
  });
});

describe('startCapture', () => {
  it('sets the focus behaviour before the picker and builds the processor on this thread', async () => {
    const env = install('browser');
    const cap = await startCapture();
    expect(env.calls).toEqual(['focus:focus-captured-surface', 'getDisplayMedia', 'processor']);
    expect(env.options()?.controller).toBeDefined();
    expect(env.processors[0]).toEqual({ track: env.video, maxBufferSize: 4 });
    expect(cap.surface).toBe('browser');
    expect(cap.label).toBe('KEYFALL-PLAYER');
    expect(cap.readable).toBeInstanceOf(ReadableStream);
    expect(cap.audio).toBeNull();
    expect(cap.stats()).toEqual({ delivered: 10, discarded: 1, total: 11 });
  });

  it('asks for the screen-sized box unless given one', async () => {
    const env = install('browser');
    vi.stubGlobal('screen', { width: 1536, height: 864 });
    vi.stubGlobal('devicePixelRatio', 1.25);
    const cap = await startCapture();
    expect(cap.box).toEqual({ width: 1920, height: 1080 });
    expect(env.options()?.video).toMatchObject({ width: { ideal: 1920 }, height: { ideal: 1080 } });
    expect((await startCapture({ size: { width: 2560, height: 1440 } })).box).toEqual({ width: 2560, height: 1440 });
  });

  it('keeps fewer frames queued for window capture', async () => {
    const env = install('window');
    const cap = await startCapture({ focus: 'no-focus-change' });
    expect(env.calls[0]).toBe('focus:no-focus-change');
    expect(env.processors[0].maxBufferSize).toBe(2);
    expect(cap.surface).toBe('window');
  });

  it('maps unknown surfaces', async () => {
    install('something-new');
    expect((await startCapture()).surface).toBe('unknown');
  });

  it('builds a processor for the audio track too, with a deeper queue', async () => {
    const env = install('browser', { audio: true });
    const cap = await startCapture({ audio: true });
    expect(env.calls).toEqual(['focus:focus-captured-surface', 'getDisplayMedia', 'processor', 'processor']);
    expect(env.processors).toEqual([
      { track: env.video, maxBufferSize: 4 },
      { track: env.audio, maxBufferSize: 256 },
    ]);
    expect(cap.audio).toBe(env.audio);
    expect(cap.audioReadable).toBeInstanceOf(ReadableStream);
    expect(cap.audioReadable).not.toBe(cap.readable);
  });

  it('has no audio readable when the browser gave no audio track', async () => {
    const env = install('browser');
    const cap = await startCapture({ audio: true });
    expect(env.processors).toHaveLength(1);
    expect(cap.audio).toBeNull();
    expect(cap.audioReadable).toBeNull();
  });

  it('notifies once when the source ends by itself and stops the other tracks', async () => {
    const env = install('browser', { audio: true });
    const onEnded = vi.fn();
    const cap = await startCapture({ audio: true, onEnded });
    expect(cap.audio).toBe(env.audio);
    env.video.dispatchEvent(new Event('ended'));
    env.video.dispatchEvent(new Event('ended'));
    expect(onEnded).toHaveBeenCalledTimes(1);
    expect(env.audio?.stopped).toBe(true);
  });

  it('stop() stops every track without calling onEnded', async () => {
    const env = install('browser', { audio: true });
    const onEnded = vi.fn();
    const cap = await startCapture({ audio: true, onEnded });
    cap.stop();
    env.video.dispatchEvent(new Event('ended'));
    expect(env.video.stopped && env.audio?.stopped).toBe(true);
    expect(onEnded).not.toHaveBeenCalled();
  });

  it('fails before the picker when frames cannot be read', async () => {
    const env = install('browser', { noProcessor: true });
    await expect(startCapture()).rejects.toThrow(/MediaStreamTrackProcessor/);
    expect(env.calls).toEqual([]);
  });
});
