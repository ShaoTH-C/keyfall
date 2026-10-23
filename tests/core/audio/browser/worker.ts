import type { AudioPcm } from '../../../../src/core/contracts.ts';
import { resample } from '../../../../src/core/audio/resample.ts';
import { MelFrontEnd } from '../../../../src/core/audio/transkun/frontend.ts';
import { ortSessions, parseTables, TABLE_FILES, type TranskunParams } from '../../../../src/core/audio/transkun/index.ts';
import { segmentAudio, segments } from '../../../../src/core/audio/transkun/stitch.ts';
import { decodeIntervals } from '../../../../src/core/audio/transkun/viterbi.ts';
import type { TranskunModelUrls } from '../../../../src/web/protocol.ts';
import { monoPcm } from '../../../../src/web/audio/pcm.ts';
import { openTranskun, transkunAvailable } from '../../../../src/web/audio/transkun.ts';
import { openAudioFile } from '../../../../src/web/decode/file.ts';

export type Command =
  | { type: 'probe' }
  | { type: 'transcribe'; media: string; force?: 'webgpu' | 'wasm' }
  | { type: 'parity'; media: string; segment: number }
  | { type: 'overlap' };

export type Reply = Record<string, unknown> & { error?: string };

const base = new URL('/', self.location.href).href;
const urls: TranskunModelUrls = {
  modelUrl: `${base}vendor/transkun/transkun.onnx`,
  headsUrl: `${base}vendor/transkun/transkun-heads.onnx`,
  buffersBase: `${base}vendor/transkun/`,
  wasmBase: `${base}vendor/onnxruntime/`,
};

const post = (msg: unknown) => (self as unknown as Worker).postMessage(msg);
const bytes = async (url: string) => new Uint8Array(await (await fetch(url)).arrayBuffer());

async function decodePcm(media: string): Promise<AudioPcm> {
  const src = await openAudioFile(await (await fetch(media)).blob());
  if (!src) throw new Error(`${media}: no audio track`);
  try {
    const pcm = await monoPcm(src.chunks({}));
    if (!pcm) throw new Error(`${media}: no audio decoded`);
    return pcm;
  } finally {
    src.close();
  }
}

// the adapter can only be set before the first WebGPU session
async function gpuOrt() {
  const ort = await import('onnxruntime-web');
  ort.env.wasm.wasmPaths = urls.wasmBase;
  ort.env.wasm.numThreads = crossOriginIsolated ? Math.min(8, navigator.hardwareConcurrency) : 1;
  ort.env.logLevel = 'error';
  if (!ort.env.webgpu.adapter) {
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('no WebGPU adapter');
    ort.env.webgpu.adapter = adapter;
  }
  return ort;
}

async function probe(): Promise<Reply> {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
  return {
    workerIsolated: crossOriginIsolated,
    hardwareConcurrency: navigator.hardwareConcurrency,
    adapter: adapter ? { vendor: adapter.info.vendor, architecture: adapter.info.architecture, maxBuffer: adapter.limits.maxBufferSize, maxBinding: adapter.limits.maxStorageBufferBindingSize } : null,
    available: await transkunAvailable(urls),
    missing: await transkunAvailable({ ...urls, modelUrl: `${base}vendor/transkun/nope.onnx` }),
  };
}

async function transcribe(cmd: Extract<Command, { type: 'transcribe' }>): Promise<Reply> {
  const t0 = performance.now();
  const pcm = await decodePcm(cmd.media);
  const t1 = performance.now();
  let loaded = 0;
  const tk = await openTranskun(urls, { force: cmd.force, onDownload: (n) => (loaded = n) });
  const t2 = performance.now();
  const r = await tk.transcribe(pcm, { onProgress: (done, total) => post({ progress: `segment ${done}/${total}` }) });
  const t3 = performance.now();
  await tk.release();
  return {
    backend: r.backend,
    isolated: crossOriginIsolated,
    sampleRate: pcm.sampleRate,
    start: pcm.start,
    seconds: pcm.samples.length / pcm.sampleRate,
    downloaded: loaded,
    decodeMs: t1 - t0,
    openMs: t2 - t1,
    transcribeMs: t3 - t2,
    segments: r.segments,
    stages: { ...tk.times },
    notes: r.notes.map((n) => ({ pitch: n.pitch, onset: n.onset, offset: n.offset, velocity: n.velocity })),
    pedal: r.pedal,
    soft: r.soft,
  };
}

async function parity(cmd: Extract<Command, { type: 'parity' }>): Promise<Reply> {
  const [params, freq2mels, windows, symbols] = await Promise.all([
    fetch(urls.buffersBase + TABLE_FILES.params).then((r) => r.json() as Promise<TranskunParams>),
    ...[TABLE_FILES.freq2mels, TABLE_FILES.windows, TABLE_FILES.symbols].map((f) => fetch(urls.buffersBase + f).then((r) => r.arrayBuffer())),
  ]);
  const tables = parseTables(params, freq2mels as ArrayBuffer, windows as ArrayBuffer, symbols as ArrayBuffer);
  const pcm = await decodePcm(cmd.media);
  const audio = resample(pcm.samples, pcm.sampleRate, tables.params.fs);
  const seg = segments(tables.params);
  const fe = new MelFrontEnd(tables);
  const T = fe.frames(seg.segSamples);
  const features = fe.compute(segmentAudio(audio, cmd.segment, seg));
  const ort = await gpuOrt();
  const [model, heads] = await Promise.all([bytes(urls.modelUrl), bytes(urls.headsUrl)]);
  const out: Record<string, { S: Float32Array; ms: number[] }> = {};
  for (const ep of ['webgpu', 'wasm'] as const) {
    const s = await ortSessions(ort, model, heads, ep, { executionProviders: [ep], graphOptimizationLevel: 'all', logSeverityLevel: 3 });
    const ms: number[] = [];
    let S = new Float32Array(0);
    for (let r = 0; r < (ep === 'webgpu' ? 3 : 1); r++) {
      const t = performance.now();
      const o = await s.model(features, [T, tables.params.nMels, tables.params.nWindows]);
      ms.push(Math.round(performance.now() - t));
      S = o.S.slice();
      o.release();
    }
    await s.release();
    out[ep] = { S, ms };
    post({ progress: `${ep}: ${ms.join(' / ')} ms` });
  }
  const a = out.webgpu.S;
  const b = out.wasm.S;
  let max = 0;
  let sum = 0;
  let sa = 0;
  let sb = 0;
  let saa = 0;
  let sbb = 0;
  let sab = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i] - b[i]);
    if (d > max) max = d;
    sum += d;
    sa += a[i];
    sb += b[i];
    saa += a[i] * a[i];
    sbb += b[i] * b[i];
    sab += a[i] * b[i];
  }
  const n = a.length;
  const corr = (sab - (sa * sb) / n) / Math.sqrt((saa - (sa * sa) / n) * (sbb - (sb * sb) / n));
  const ia = decodeIntervals(a, T, tables.params.nSymbols);
  const ib = decodeIntervals(b, T, tables.params.nSymbols);
  const same = ia.filter((iv, k) => JSON.stringify(iv) === JSON.stringify(ib[k])).length;
  return { segment: cmd.segment, T, values: n, corr, maxAbsDiff: max, meanAbsDiff: sum / n, webgpuMs: out.webgpu.ms, wasmMs: out.wasm.ms, intervals: [ia.flat().length, ib.flat().length], tracksIdentical: same };
}

async function overlap(): Promise<Reply> {
  const ort = await gpuOrt();
  const s = await ortSessions(ort, await bytes(urls.modelUrl), await bytes(urls.headsUrl), 'webgpu', { executionProviders: ['webgpu'], graphOptimizationLevel: 'all', logSeverityLevel: 3 });
  const T = 691;
  const x = Float32Array.from({ length: T * 229 * 6 }, (_, i) => Math.sin(i * 0.001));
  const busy = (ms: number) => {
    const end = performance.now() + ms;
    let k = 0;
    while (performance.now() < end) k++;
    return k;
  };
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const res: Record<string, number[]> = { alone: [], blockAfterTick: [], chunked: [], blockNoTick: [] };
  for (let r = 0; r < 4; r++) {
    let t = performance.now();
    (await s.model(x, [T, 229, 6])).release();
    res.alone.push(Math.round(performance.now() - t));
    t = performance.now();
    let p = s.model(x, [T, 229, 6]);
    await tick();
    busy(400);
    (await p).release();
    res.blockAfterTick.push(Math.round(performance.now() - t));
    t = performance.now();
    p = s.model(x, [T, 229, 6]);
    for (let c = 0; c < 40; c++) {
      await tick();
      busy(10);
    }
    (await p).release();
    res.chunked.push(Math.round(performance.now() - t));
    t = performance.now();
    p = s.model(x, [T, 229, 6]);
    busy(400);
    (await p).release();
    res.blockNoTick.push(Math.round(performance.now() - t));
  }
  await s.release();
  return res;
}

self.onmessage = async (e: MessageEvent<{ id: number; cmd: Command }>) => {
  const { id, cmd } = e.data;
  let reply: Reply;
  try {
    reply = cmd.type === 'probe' ? await probe() : cmd.type === 'transcribe' ? await transcribe(cmd) : cmd.type === 'overlap' ? await overlap() : await parity(cmd);
  } catch (err) {
    reply = { error: String(err instanceof Error ? (err.stack ?? err.message) : err) };
  }
  post({ id, reply });
};
