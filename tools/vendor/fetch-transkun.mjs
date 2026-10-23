// The piano transcription model is not in git: this fetches the Transkun V2 ONNX export and its front-end
// tables from Hugging Face at a pinned revision into public/vendor/transkun/ (sha256-checked, a file whose
// hash already matches is kept), writes the NOTICE there, and copies onnxruntime-web's JSEP (WebGPU) runtime
// from node_modules into public/vendor/onnxruntime/.
//   node tools/vendor/fetch-transkun.mjs        (npm run vendor; HF_ENDPOINT picks a mirror)
import { createHash } from 'node:crypto';
import { copyFileSync, createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const REPO = 'TuesdayCrowd/transkun-onnx';
const REVISION = 'b44598166715a50d863973a8ecbbdbbb392f08d6';
const FILES = {
  'transkun.onnx': '6d6960ecbce5c3d51051ebc1ebdeec4d3018ea6cfd360fb1ae96359aa7a075a3',
  'transkun-heads.onnx': 'f609f53fbb4df0a2165f941aff1d5a1c1063ba40aaa699365448dca5d9f3544d',
  'freq2mels.f32': '449f2a5269cde41f6705cfde7157240ce7c8930f20b50909d57e633395bbf0f4',
  'windows.f32': 'b059ebf1e5550a8186b120ddf3f068dd9075e72338051bcd0349c1f436ddb14f',
  'symbols.i32': 'cd2920adac71c7495a8fbf9586d04c2737a9440d280fdc4a619f636837b98fee',
  'params.json': '4d52da9e78782329be6119a68fe4f0a2f98561d2874782e2bb17426620aed065',
  LICENSE: '7662b6b4acfb7090612b946c1f427d8c7b591cda7d7a16139aed4eb66d20b066',
};
const RUNTIME = ['ort-wasm-simd-threaded.jsep.mjs', 'ort-wasm-simd-threaded.jsep.wasm'];

const root = fileURLToPath(new URL('../../', import.meta.url));
const modelDir = `${root}public/vendor/transkun/`;
const ortDir = `${root}public/vendor/onnxruntime/`;
const ortDist = `${root}node_modules/onnxruntime-web/dist/`;
const endpoint = (process.env.HF_ENDPOINT ?? 'https://huggingface.co').replace(/\/$/, '');

const NOTICE = `Transkun V2 piano transcription, fetched by tools/vendor/fetch-transkun.mjs for src/core/audio/transkun.

- Model and weights: Transkun by Yujia Yan, Frank Cwitkowitz and Zhiyao Duan, MIT License,
  Copyright (c) 2021 Yujia Yan (LICENSE). https://github.com/Yujia-Yan/Transkun, checkpoint 2.0.pt ("V2 No Ext").
- ONNX export and front-end tables (transkun.onnx, transkun-heads.onnx, freq2mels.f32, windows.f32,
  symbols.i32, params.json): TuesdayCrowd, MIT License. https://huggingface.co/${REPO}, revision ${REVISION}.
- keyfall's TypeScript decoder is ported from audio-claudio by TuesdayCrowd, Unlicense.
  https://github.com/TuesdayCrowd/audio-claudio
- The weights were trained on MAESTRO v3, which is CC BY-NC-SA 4.0. Fine for keyfall as a free tool; check the
  dataset licence before any paid use.
`;

async function sha256(path) {
  const h = createHash('sha256');
  await pipeline(createReadStream(path), h);
  return h.digest('hex');
}

const mb = (n) => `${(n / 1e6).toFixed(1)} MB`;

async function fetchFile(name, want) {
  const dst = modelDir + name;
  if (existsSync(dst) && (await sha256(dst)) === want) return `${name}: up to date`;
  const url = `${endpoint}/${REPO}/resolve/${REVISION}/${name}`;
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`${url}: HTTP ${res.status}`);
  const part = `${dst}.part`;
  const h = createHash('sha256');
  let bytes = 0;
  await pipeline(
    Readable.fromWeb(res.body),
    async function* (chunks) {
      for await (const chunk of chunks) {
        h.update(chunk);
        bytes += chunk.length;
        yield chunk;
      }
    },
    createWriteStream(part),
  );
  const got = h.digest('hex');
  if (got !== want) {
    rmSync(part, { force: true });
    throw new Error(`${name}: sha256 ${got}, expected ${want}`);
  }
  renameSync(part, dst);
  return `${name}: ${mb(bytes)} fetched`;
}

async function copyRuntime(name) {
  const src = ortDist + name;
  const dst = ortDir + name;
  if (!existsSync(src)) throw new Error(`${src} is missing: run npm install first`);
  if (existsSync(dst) && (await sha256(dst)) === (await sha256(src))) return `${name}: up to date`;
  copyFileSync(src, dst);
  return `${name}: copied from onnxruntime-web ${JSON.parse(readFileSync(`${root}node_modules/onnxruntime-web/package.json`, 'utf8')).version}`;
}

mkdirSync(modelDir, { recursive: true });
let failed = 0;
for (const job of [...Object.entries(FILES).map(([n, h]) => () => fetchFile(n, h)), ...RUNTIME.map((n) => () => copyRuntime(n))]) {
  try {
    console.log(await job());
  } catch (e) {
    failed++;
    console.error(String(e instanceof Error ? e.message : e));
  }
}
writeFileSync(modelDir + 'NOTICE.txt', NOTICE);
if (failed) {
  console.error(`${failed} file(s) missing: the app runs, but cannot transcribe audio until this succeeds`);
  process.exit(1);
}
