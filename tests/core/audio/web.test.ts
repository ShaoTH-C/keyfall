import { afterEach, describe, expect, it, vi } from 'vitest';
import { monoPcm } from '../../../src/web/audio/pcm.ts';
import { openTranskun, transkunAvailable } from '../../../src/web/audio/transkun.ts';
import type { AudioLike } from '../../../src/web/worker/loudness.ts';

const urls = { modelUrl: 'http://x/m.onnx', headsUrl: 'http://x/h.onnx', buffersBase: 'http://x/t/', wasmBase: 'http://x/o/' };

function chunk(timestamp: number, planes: number[][], sampleRate = 48000): AudioLike & { closed: boolean } {
  const c = {
    numberOfFrames: planes[0].length,
    numberOfChannels: planes.length,
    sampleRate,
    format: 'f32-planar' as AudioSampleFormat,
    timestamp,
    closed: false,
    copyTo(dst: AllowSharedBufferSource, o: { planeIndex: number }) {
      (dst as Float32Array).set(planes[o.planeIndex]);
    },
    close() {
      c.closed = true;
    },
  };
  return c;
}

async function* each<T>(xs: T[]) {
  yield* xs;
}

describe('monoPcm', () => {
  it('averages the channels and lays chunks end to end through timestamp jitter', async () => {
    const a = chunk(1_000_000, [[1, 1, 1], [0, 0, 0]], 1000);
    const b = chunk(1_003_001, [[3, 3], [1, 1]], 1000);
    const pcm = await monoPcm(each([a, b]));
    expect(pcm).not.toBeNull();
    expect(Array.from(pcm!.samples)).toEqual([0.5, 0.5, 0.5, 2, 2]);
    expect(pcm!.sampleRate).toBe(1000);
    expect(pcm!.start).toBe(1);
    expect(a.closed && b.closed).toBe(true);
  });

  it('keeps a real gap silent', async () => {
    const pcm = await monoPcm(each([chunk(0, [[1, 1]], 1000), chunk(10_000, [[1]], 1000)]));
    expect(Array.from(pcm!.samples)).toEqual([1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
  });

  it('gives null without audio', async () => {
    expect(await monoPcm(each([]))).toBeNull();
  });
});

describe('transkunAvailable', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('asks for the model, the heads, the four tables and the JSEP runtime', async () => {
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      asked.push(`${init.method} ${url}`);
      return new Response(null, { status: 200, headers: { 'content-type': 'application/octet-stream' } });
    });
    expect(await transkunAvailable(urls)).toBe(true);
    expect(asked).toHaveLength(8);
    expect(asked).toContain('HEAD http://x/o/ort-wasm-simd-threaded.jsep.wasm');
    expect(asked).toContain('HEAD http://x/t/windows.f32');
  });

  it('says no for a missing file or an HTML fallback page', async () => {
    vi.stubGlobal('fetch', async (url: string) => new Response(null, { status: url.endsWith('h.onnx') ? 404 : 200 }));
    expect(await transkunAvailable(urls)).toBe(false);
    vi.stubGlobal('fetch', async () => new Response(null, { status: 200, headers: { 'content-type': 'text/html' } }));
    expect(await transkunAvailable(urls)).toBe(false);
  });
});

describe('openTranskun', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('says the model is missing when the server answers with the app page instead', async () => {
    vi.stubGlobal('crossOriginIsolated', false);
    vi.stubGlobal('fetch', async () => new Response('<!doctype html>', { status: 200, headers: { 'content-type': 'text/html' } }));
    await expect(openTranskun(urls, { force: 'wasm' })).rejects.toThrow(/^the transcription model is missing: http:\/\/x\/\S+ answered 200 text\/html$/);
  });
});
