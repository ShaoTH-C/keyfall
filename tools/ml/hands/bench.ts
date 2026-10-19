import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { handFeatures, loadHandsModel, predictHands, type HandNote } from '../../../src/core/notation/pitch/ml/hands.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const arg = (name: string, def: string) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : def;
};
const want = Number(arg('--notes', '3000'));
const modelPath = join(root, arg('--model', 'public/vendor/keyfall-ml/hands-v1.onnx'));

interface Piece {
  notes: { pitch: number; beat: string; dur: string }[];
}
const frac = (s: string) => {
  const [a, b] = s.split('/');
  return b ? Number(a) / Number(b) : Number(a);
};
const piece = JSON.parse(readFileSync(join(root, 'tests/media/corpus/piece-C.json'), 'utf8')) as Piece;
const base: HandNote[] = piece.notes.map((n) => ({ pitch: n.pitch, onset: Math.round(frac(n.beat) * 960), offset: Math.round((frac(n.beat) + frac(n.dur)) * 960) }));
const span = Math.max(...base.map((n) => n.offset)) + 960;
const notes: HandNote[] = [];
for (let r = 0; notes.length < want; r++) for (const n of base) notes.push({ pitch: n.pitch, onset: n.onset + r * span, offset: n.offset + r * span });
notes.length = want;

const dist = dirname(createRequire(import.meta.url).resolve('onnxruntime-web/wasm'));
const t0 = performance.now();
const model = await loadHandsModel({ modelUrl: '', wasmBase: pathToFileURL(join(dist, '/')).href, modelBytes: readFileSync(modelPath), threads: 1 });
const tLoad = performance.now() - t0;
const t1 = performance.now();
handFeatures(notes);
const tFeat = performance.now() - t1;
await predictHands(model, notes);
const runs: number[] = [];
for (let i = 0; i < 5; i++) {
  const t = performance.now();
  await predictHands(model, notes);
  runs.push(performance.now() - t);
}
runs.sort((a, b) => a - b);
console.log(JSON.stringify({ notes: want, model: modelPath.replace(root, '.'), loadMs: Math.round(tLoad), featuresMs: Math.round(tFeat), totalMsMedian: Math.round(runs[2]), totalMsMin: Math.round(runs[0]) }));
