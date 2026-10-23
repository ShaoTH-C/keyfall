// node tools/eval/audio.ts [--corpus corpus,corpus-v2,corpus-v3] [--variants fluid,hall] [--real] [--only a,b]
//                          [--engine auto|py|ts] [--threads 4] [--model-dir dir] [--force] [--parity] [--no-throttle]
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import type * as Transkun from '../../src/core/audio/transkun/index.ts';
import type { FuseWithAudio, TranscribeAudio, TranscribedAudio } from '../../src/core/contracts.ts';
import { scoreAudio, transcriptionParity } from './audio-score.ts';
import { cacheDir, loadVision, log, splitList, throttleSelf } from './cli.ts';
import { decodeAudio, ffmpegBin } from './ffmpeg.ts';
import { gitCommit } from './report.ts';
import { loadCorpus, loadVideoTruth, repoPath, resolveCorpusDir } from './truth.ts';

export type Engine = 'py' | 'ts';
export const ENGINES: Engine[] = ['ts', 'py'];
export const SAMPLE_RATE = 44100;
export const MODEL_FILES = ['transkun.onnx', 'transkun-heads.onnx', 'params.json', 'freq2mels.f32', 'windows.f32', 'symbols.i32'];

export interface EngineRun {
  savedAt: string;
  commit: string;
  model: string;
  pcm: string;
  threads: number;
  result: TranscribedAudio;
}

export interface CachedTranscription {
  audio: { file: string; sha256: string };
  engines: Partial<Record<Engine, EngineRun>>;
}

export interface AudioSource {
  set: string;
  name: string;
  variant: string;
  file: string;
  truth?: string;
  video?: string;
}

export const transcriptionFile = (set: string, name: string, variant: string): string => cacheDir('audio', set, `${name}.${variant}.tk.json`);

// real.ts hashes the same 160 MB file several times per run
const hashes = new Map<string, { stamp: string; sha256: string }>();

export function fileSha256(file: string): string {
  const st = fs.statSync(file);
  const stamp = `${st.size}:${st.mtimeMs}`;
  const known = hashes.get(file);
  if (known?.stamp === stamp) return known.sha256;
  const sha256 = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  hashes.set(file, { stamp, sha256 });
  return sha256;
}

export function readTranscription(set: string, name: string, variant: string): CachedTranscription | null {
  const f = transcriptionFile(set, name, variant);
  return fs.existsSync(f) ? (JSON.parse(fs.readFileSync(f, 'utf8')) as CachedTranscription) : null;
}

export const MODEL_DIR = repoPath('public', 'vendor', 'transkun');

const models = new Map<string, string | null>();

export function currentModel(dir = MODEL_DIR): string | null {
  if (!models.has(dir)) models.set(dir, modelHash(dir));
  return models.get(dir) ?? null;
}

export function loadTranscription(set: string, name: string, variant: string, file: string, engine?: Engine, model = currentModel()): { engine: Engine; run: EngineRun } | null {
  const c = readTranscription(set, name, variant);
  if (!c || c.audio.sha256 !== fileSha256(file)) return null;
  for (const e of engine ? [engine] : ENGINES) {
    const run = c.engines[e];
    if (run && (!model || run.model === model)) return { engine: e, run };
  }
  return null;
}

function saveRun(src: AudioSource, sha256: string, engine: Engine, run: EngineRun): void {
  const f = transcriptionFile(src.set, src.name, src.variant);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const old = readTranscription(src.set, src.name, src.variant);
  const c: CachedTranscription = old && old.audio.sha256 === sha256 ? old : { audio: { file: path.basename(src.file), sha256 }, engines: {} };
  c.engines[engine] = run;
  fs.writeFileSync(f, JSON.stringify(c));
}

export const realDir = (): string => repoPath('tests', 'media', 'real');

export function realUploads(): string[] {
  if (!fs.existsSync(realDir())) return [];
  return fs.readdirSync(realDir()).filter((f) => /\.(mp4|webm|mkv)$/i.test(f) && !/\.f\d+\./.test(f));
}

export function corpusSources(dirs: string[], variants: string[]): { sources: AudioSource[]; missing: string[] } {
  const sources: AudioSource[] = [];
  const missing: string[] = [];
  for (const dir of dirs) {
    for (const c of loadCorpus(dir) ?? []) {
      for (const v of variants) {
        const file = c.audio?.[v];
        if (file && fs.existsSync(file)) sources.push({ set: c.set, name: c.name, variant: v, file, truth: c.truth });
        else missing.push(`${c.set}/${c.name} ${v}`);
      }
    }
  }
  return { sources, missing };
}

export function realSources(): AudioSource[] {
  return realUploads().map((f) => ({ set: 'real', name: f.replace(/\.[^.]+$/, ''), variant: 'own', file: path.join(realDir(), f), video: path.join(realDir(), f) }));
}

export function modelHash(dir: string): string | null {
  if (!MODEL_FILES.every((f) => fs.existsSync(path.join(dir, f)))) return null;
  const h = createHash('sha256');
  for (const f of MODEL_FILES.slice(0, 2)) h.update(fs.readFileSync(path.join(dir, f)));
  return h.digest('hex').slice(0, 16);
}

const pcmHash = (x: Float32Array) => createHash('sha256').update(new Uint8Array(x.buffer, x.byteOffset, x.byteLength)).digest('hex');

interface PyOut {
  seconds: number;
  pcmSha256: string;
  threads: number;
  totalS: number;
  timing: { segments: number };
  notes: { pitch: number; onset: number; offset: number; velocity: number }[];
  pedal: { on: number; off: number }[];
  soft: { on: number; off: number }[];
}

async function runPy(jobs: { src: AudioSource; sha256: string }[], o: { python: string; modelDir: string; threads: number; model: string; commit: string }): Promise<string[]> {
  const dir = cacheDir('audio', 'tmp');
  fs.mkdirSync(dir, { recursive: true });
  const outs = jobs.map((_, i) => path.join(dir, `${process.pid}-${i}.json`));
  const list = path.join(dir, `${process.pid}-jobs.json`);
  fs.writeFileSync(list, JSON.stringify(jobs.map((j, i) => ({ audio: j.src.file, out: outs[i] }))));
  const failed: string[] = [];
  try {
    const code = await new Promise<number | null>((res, rej) => {
      const p = spawn(o.python, ['-I', repoPath('tools', 'eval', 'transkun_ref.py'), 'transcribe', o.modelDir, list, '--threads', String(o.threads), '--ffmpeg', ffmpegBin()], { stdio: ['ignore', 'pipe', 'inherit'] });
      p.stdout.on('data', (d: Buffer) => {
        for (const l of d.toString().split(/\r?\n/)) if (l) log(`  py ${l}`);
      });
      p.on('error', rej);
      p.on('close', res);
    });
    if (code !== 0) log(`transkun_ref.py exited ${code}`);
    jobs.forEach((j, i) => {
      if (!fs.existsSync(outs[i])) {
        failed.push(`${j.src.set}/${j.src.name} ${j.src.variant}`);
        return;
      }
      const r = JSON.parse(fs.readFileSync(outs[i], 'utf8')) as PyOut;
      const result: TranscribedAudio = { notes: r.notes.map((n) => ({ ...n, hand: null })), pedal: r.pedal, soft: r.soft, backend: 'native', ms: r.totalS * 1000, segments: r.timing.segments };
      saveRun(j.src, j.sha256, 'py', { savedAt: new Date().toISOString(), commit: o.commit, model: o.model, pcm: r.pcmSha256, threads: r.threads, result });
    });
  } finally {
    for (const f of [list, ...outs]) fs.rmSync(f, { force: true });
  }
  return failed;
}

export async function tsEngine(modelDir: string, threads: number): Promise<{ transcribe: TranscribeAudio; release(): Promise<void> }> {
  const tk = (await import(pathToFileURL(repoPath('src', 'core', 'audio', 'transkun', 'index.ts')).href)) as typeof Transkun;
  const ortName = 'onnxruntime-node';
  const ort = (await import(ortName)) as Transkun.OrtLike;
  const read = (f: string) => fs.readFileSync(path.join(modelDir, f));
  const ab = (b: Buffer) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
  const sessions = await tk.ortSessions(ort, read('transkun.onnx'), read('transkun-heads.onnx'), 'native', { executionProviders: ['cpu'], intraOpNumThreads: threads, interOpNumThreads: 1 });
  const tables = tk.parseTables(JSON.parse(read('params.json').toString('utf8')), ab(read('freq2mels.f32')), ab(read('windows.f32')), ab(read('symbols.i32')));
  return { transcribe: tk.createTranscriber(sessions, tables), release: () => sessions.release() };
}

export async function loadFuse(): Promise<{ fuse: FuseWithAudio | null; note: string }> {
  const file = repoPath('src', 'core', 'audio', 'fuse.ts');
  if (!fs.existsSync(file)) return { fuse: null, note: 'src/core/audio/fuse.ts does not exist yet: audio alone, nothing fused' };
  try {
    const m = (await import(pathToFileURL(file).href)) as { fuseWithAudio?: FuseWithAudio };
    if (typeof m.fuseWithAudio === 'function') return { fuse: m.fuseWithAudio, note: 'fused with src/core/audio/fuse.ts' };
    return { fuse: null, note: 'src/core/audio/fuse.ts exports no fuseWithAudio: audio alone, nothing fused' };
  } catch (e) {
    return { fuse: null, note: `src/core/audio/fuse.ts failed to load (${(e as Error).message.split('\n')[0]}): audio alone, nothing fused` };
  }
}

const pct = (x: number | null) => (x === null || !Number.isFinite(x) ? '-' : x.toFixed(3));

export function realReference(src: AudioSource): { kind: string; notes: { pitch: number; onset: number; offset: number }[] } | null {
  for (const kind of ['real-learned', 'real']) {
    const v = src.video ? loadVision(kind, src.name, src.video) : null;
    if (v) return { kind, notes: v.result.notes };
  }
  return null;
}

function summary(src: AudioSource, engine: Engine, run: EngineRun): string {
  const notes = run.result.notes;
  const head = `${src.set}/${src.name} ${src.variant} [${engine}]: ${notes.length} notes, ${(run.result.ms / 1000).toFixed(1)} s`;
  if (src.truth) {
    const s = scoreAudio(loadVideoTruth(src.truth).notes, notes, 0);
    return `${head}; vs truth F1 ${pct(s.f1)} P ${pct(s.precision)} R ${pct(s.recall)}, repeats ${s.repeated.matched}/${s.repeated.count}, onset med ${s.onsetMedMs.toFixed(1)} ms, estimated offset ${s.estimatedOffsetMs.toFixed(1)} ms`;
  }
  const ref = realReference(src);
  if (!ref) return `${head}; no cached vision notes to compare with`;
  const s = scoreAudio(ref.notes, notes);
  return `${head}; A/V offset ${s.estimatedOffsetMs.toFixed(1)} ms; vs ${ref.kind} vision F1 ${pct(s.f1)} P ${pct(s.precision)} R ${pct(s.recall)}, onset med ${s.onsetMedMs.toFixed(1)} ms`;
}

async function main() {
  const { values } = parseArgs({
    options: {
      corpus: { type: 'string' },
      variants: { type: 'string', default: 'fluid,hall' },
      real: { type: 'boolean', default: false },
      only: { type: 'string' },
      engine: { type: 'string', default: 'auto' },
      threads: { type: 'string', default: '4' },
      'model-dir': { type: 'string', default: MODEL_DIR },
      python: { type: 'string', default: process.env.KEYFALL_TRANSKUN_PYTHON },
      force: { type: 'boolean', default: false },
      parity: { type: 'boolean', default: false },
      'no-throttle': { type: 'boolean', default: false },
    },
  });
  if (!['auto', 'py', 'ts'].includes(values.engine)) throw new Error(`--engine ${values.engine}: auto, py or ts`);
  if (!values['no-throttle']) log(`throttle: ${throttleSelf()}`);
  const only = splitList(values.only);
  const dirs = (splitList(values.corpus) ?? (values.real ? [] : ['corpus', 'corpus-v2', 'corpus-v3'])).map(resolveCorpusDir);
  const { sources: corpus, missing } = corpusSources(dirs, splitList(values.variants) ?? []);
  if (missing.length) log(`no rendered sound for ${missing.length} case variants (tools/synth/make_corpus.py --audio): ${missing.slice(0, 6).join(', ')}${missing.length > 6 ? ' ...' : ''}`);
  const sources = [...corpus, ...(values.real ? realSources() : [])].filter((s) => !only || only.includes(s.name));
  const threads = Math.max(1, Number(values.threads));
  const modelDir = path.resolve(values['model-dir']);
  const model = currentModel(modelDir);
  const commit = gitCommit();
  const named = values.engine === 'auto' ? null : (values.engine as Engine);
  const todo: { src: AudioSource; sha256: string }[] = [];
  for (const src of sources) {
    const has = (e: Engine) => !!loadTranscription(src.set, src.name, src.variant, src.file, e, model);
    if (values.force || !(named ? has(named) : ENGINES.some(has))) todo.push({ src, sha256: fileSha256(src.file) });
  }
  log(`${sources.length} sources, ${todo.length} to transcribe${todo.length ? ` (model ${model ?? 'missing'} in ${modelDir})` : ''}`);
  if (todo.length && !model) throw new Error(`no Transkun model files (${MODEL_FILES.join(', ')}) in ${modelDir}: fetch them (tools/vendor) or pass --model-dir`);
  let engine = named;
  let ts: Awaited<ReturnType<typeof tsEngine>> | null = null;
  if (todo.length && engine !== 'py') {
    try {
      ts = await tsEngine(modelDir, threads);
      engine = 'ts';
    } catch (e) {
      if (engine === 'ts') throw e;
      log(`ts engine unavailable (${(e as Error).message.split('\n')[0]}); using py`);
      engine = 'py';
    }
  }
  const failed: string[] = [];
  if (todo.length && engine === 'py') {
    if (!values.python) throw new Error('the py engine needs KEYFALL_TRANSKUN_PYTHON (or --python): a Python with numpy and onnxruntime, see tools/eval/README.md');
    failed.push(...(await runPy(todo, { python: values.python, modelDir, threads, model: model as string, commit })));
  }
  if (ts) {
    try {
      for (const { src, sha256 } of todo) {
        const samples = decodeAudio(src.file, SAMPLE_RATE);
        const result = await ts.transcribe({ samples, sampleRate: SAMPLE_RATE, start: 0 });
        saveRun(src, sha256, 'ts', { savedAt: new Date().toISOString(), commit, model: model as string, pcm: pcmHash(samples), threads, result });
        log(`  ts ${src.set}/${src.name} ${src.variant}: ${(samples.length / SAMPLE_RATE).toFixed(1)} s audio, ${(result.ms / 1000).toFixed(1)} s, ${result.notes.length} notes`);
      }
    } finally {
      await ts.release();
    }
  }
  if (failed.length) {
    log(`not transcribed: ${failed.join(', ')}`);
    process.exitCode = 1;
  }
  for (const src of sources) {
    const t = loadTranscription(src.set, src.name, src.variant, src.file, named ?? undefined, model);
    log(t ? summary(src, t.engine, t.run) : `${src.set}/${src.name} ${src.variant}: no transcription`);
  }
  if (values.parity) {
    for (const src of sources) {
      const c = readTranscription(src.set, src.name, src.variant);
      const py = c?.engines.py;
      const tsRun = c?.engines.ts;
      if (!py || !tsRun) continue;
      const p = transcriptionParity(py.result.notes, tsRun.result.notes);
      log(`parity ${src.set}/${src.name} ${src.variant}: same samples ${py.pcm === tsRun.pcm ? 'yes' : 'NO'}; py ${p.a} / ts ${p.b} notes, F1 ${p.f1.toFixed(4)}, onset max ${p.onsetMaxMs.toFixed(2)} ms p95 ${p.onsetP95Ms.toFixed(2)} ms, velocity equal ${pct(p.velocityEqual)}; pedal ${py.result.pedal.length}/${tsRun.result.pedal.length}`);
    }
  }
}

if (import.meta.main) await main();
