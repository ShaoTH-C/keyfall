// don't switch to onnxruntime-web/webgpu, its native EP gives wrong numbers on this graph

import { createTranscriber, ortSessions, parseTables, TABLE_FILES, type StageTimes, type TranskunParams, type TranskunSessions } from '../../core/audio/transkun/index.ts';
import type { TranscribeAudio, TranscribedAudio } from '../../core/contracts.ts';
import type { TranskunModelUrls } from '../protocol.ts';

export interface Transkun {
  transcribe: TranscribeAudio;
  readonly backend: TranscribedAudio['backend'];
  readonly times: StageTimes;
  release(): Promise<void>;
}

const RUNTIME = ['ort-wasm-simd-threaded.jsep.mjs', 'ort-wasm-simd-threaded.jsep.wasm'];
// S of a 16 s segment, float32, has to fit one GPU buffer
const S_BYTES = 691 * 691 * 90 * 4;

// vite preview answers a missing file with index.html
const served = (r: Response) => r.ok && !r.headers.get('content-type')?.startsWith('text/html');

export async function transkunAvailable(urls: TranskunModelUrls): Promise<boolean> {
  const files = [urls.modelUrl, urls.headsUrl, ...Object.values(TABLE_FILES).map((f) => urls.buffersBase + f), ...RUNTIME.map((f) => urls.wasmBase + f)];
  const ok = await Promise.all(files.map((url) => fetch(url, { method: 'HEAD' }).then(served, () => false)));
  return ok.every(Boolean);
}

export async function openTranskun(urls: TranskunModelUrls, opts: { onDownload?: (loaded: number, total: number) => void; force?: 'webgpu' | 'wasm' } = {}): Promise<Transkun> {
  const ort = await import('onnxruntime-web');
  ort.env.wasm.wasmPaths = urls.wasmBase;
  ort.env.wasm.numThreads = crossOriginIsolated ? Math.min(8, navigator.hardwareConcurrency || 1) : 1;
  ort.env.logLevel = 'error';
  const size = [0, 0];
  const got = [0, 0];
  const progress = (i: number) => (total: number, loaded: number) => {
    size[i] = total;
    got[i] = loaded;
    opts.onDownload?.(got[0] + got[1], size[0] + size[1]);
  };
  const [tables, model, heads, adapter] = await Promise.all([
    loadTables(urls.buffersBase),
    download(urls.modelUrl, progress(0)),
    download(urls.headsUrl, progress(1)),
    opts.force === 'wasm' ? null : gpuAdapter(),
  ]);
  const times: StageTimes = { resample: 0, frontend: 0, model: 0, decode: 0, heads: 0 };
  const options = { graphOptimizationLevel: 'all', logSeverityLevel: 3 };
  const wasm = () => ortSessions(ort, model, heads, 'wasm', { ...options, executionProviders: ['wasm'] });
  // fixed once the first WebGPU session exists
  if (adapter && !ort.env.webgpu.adapter) ort.env.webgpu.adapter = adapter;
  const gpu = adapter ? await ortSessions(ort, model, heads, 'webgpu', { ...options, executionProviders: ['webgpu'] }).catch(() => null) : null;
  if (!gpu && opts.force === 'webgpu') throw new Error('WebGPU could not open the transcription model');
  let sessions: TranskunSessions = gpu ?? (await wasm());
  let run = createTranscriber(sessions, tables, times);
  return {
    get backend() {
      return sessions.backend;
    },
    times,
    async transcribe(pcm, o) {
      try {
        return await run(pcm, o);
      } catch (e) {
        if (sessions.backend !== 'webgpu' || o?.signal?.aborted || opts.force) throw e;
        await sessions.release().catch(() => undefined);
        sessions = await wasm();
        run = createTranscriber(sessions, tables, times);
        return run(pcm, o);
      }
    },
    release: () => sessions.release(),
  };
}

async function gpuAdapter(): Promise<GPUAdapter | null> {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' }).catch(() => null);
  return adapter && adapter.limits.maxStorageBufferBindingSize >= S_BYTES && adapter.limits.maxBufferSize >= S_BYTES ? adapter : null;
}

async function loadTables(base: string) {
  const [params, freq2mels, windows, symbols] = await Promise.all([
    fetchOk(base + TABLE_FILES.params).then((r) => r.json() as Promise<TranskunParams>),
    fetchOk(base + TABLE_FILES.freq2mels).then((r) => r.arrayBuffer()),
    fetchOk(base + TABLE_FILES.windows).then((r) => r.arrayBuffer()),
    fetchOk(base + TABLE_FILES.symbols).then((r) => r.arrayBuffer()),
  ]);
  return parseTables(params, freq2mels, windows, symbols);
}

async function fetchOk(url: string): Promise<Response> {
  const r = await fetch(url);
  if (!served(r) || !r.body) throw new Error(`the transcription model is missing: ${url} answered ${r.status} ${r.headers.get('content-type') ?? ''}`.trim());
  return r;
}

async function download(url: string, onBytes: (total: number, loaded: number) => void): Promise<Uint8Array> {
  const r = await fetchOk(url);
  const total = Number(r.headers.get('content-length')) || 0;
  const parts: Uint8Array[] = [];
  let loaded = 0;
  for (const reader = r.body!.getReader(); ; ) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    loaded += value.length;
    onBytes(total, loaded);
  }
  const out = new Uint8Array(loaded);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
