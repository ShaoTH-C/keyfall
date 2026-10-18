import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import type { RollImage } from '../../src/core/vision/types.ts';
import { BIN_SEC, OUT_STRIDE, buildFromSegments, decodeSegments, keyEdges, loadModel, predictRoll, resampleRoll, rollStats, seamCheck } from '../../src/core/vision/ml/index.ts';
import { readDump } from './eval.ts';

const { values } = parseArgs({
  options: {
    model: { type: 'string', default: 'public/vendor/keyfall-ml/roll-seg-v1.onnx' },
    dump: { type: 'string' },
    seconds: { type: 'string', default: '300' },
    threads: { type: 'string', default: '1' },
    chunk: { type: 'string', default: '2048' },
  },
});

function tile(img: RollImage, seconds: number): RollImage {
  const bins = Math.round(seconds / img.dt);
  const K = img.nKeys;
  const out: RollImage = { ...img, bins, lab: new Float32Array(bins * K * 3), observed: new Float32Array(bins * K), keyLab: new Float32Array(bins * K * 3) };
  for (let u = 0; u < bins; u++) {
    const s = u % img.bins;
    out.lab.set(img.lab.subarray(s * K * 3, (s + 1) * K * 3), u * K * 3);
    out.keyLab.set(img.keyLab.subarray(s * K * 3, (s + 1) * K * 3), u * K * 3);
    out.observed.set(img.observed.subarray(s * K, (s + 1) * K), u * K);
  }
  return out;
}

const dist = dirname(createRequire(import.meta.url).resolve('onnxruntime-web/wasm'));
const model = await loadModel({ modelUrl: '', wasmBase: pathToFileURL(join(dist, '/')).href, modelBytes: readFileSync(values.model as string), threads: Number(values.threads) });
const d = readDump(values.dump as string);
const img0 = tile(d.image, Number(values.seconds));
const t: Record<string, number> = {};
let now = performance.now();
const lap = (name: string) => {
  const x = performance.now();
  t[name] = Math.round(x - now);
  now = x;
};
const img = resampleRoll(img0, BIN_SEC);
lap('resample');
const stats = rollStats(img);
lap('stats');
const black = d.calibration.keys.map((k) => (k.black ? 1 : 0));
const { prob, n } = await predictRoll(model, img, stats, black, Number(values.chunk));
lap('model');
const segs = decodeSegments(prob, n, img.nKeys, keyEdges(img, n, OUT_STRIDE), seamCheck(img, OUT_STRIDE));
lap('decode');
const out = buildFromSegments(segs, prob, n, img, stats, d.calibration, BIN_SEC * OUT_STRIDE);
lap('notes');
const total = Object.values(t).reduce((a, b) => a + b, 0);
console.log(JSON.stringify({ seconds: Number(values.seconds), bins: img.bins, keys: img.nKeys, threads: Number(values.threads), notes: out.notes.length, ms: t, total }));
