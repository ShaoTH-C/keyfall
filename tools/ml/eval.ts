import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import type { Calibration, DetectedNote } from '../../src/core/contracts.ts';
import type { RollImage } from '../../src/core/vision/types.ts';
import { BIN_SEC, DECODE, OUT_STRIDE, buildFromSegments, decodeSegments, keyEdges, loadModel, predictRoll, resampleRoll, rollStats, seamCheck, segmentRoll, type RollModel } from '../../src/core/vision/ml/index.ts';
import type { RollStats } from '../../src/core/vision/ml/features.ts';
import { evaluateNotes, matchNotes, repeatedRecall, type EvalNote, type NoteMetrics } from '../eval/metrics.ts';

interface Dump {
  name: string;
  image: RollImage;
  calibration: Calibration;
  classical: DetectedNote[] | null;
  truth: EvalNote[] | null;
  seconds: number;
}

export function readDump(path: string): Dump {
  const b = readFileSync(path);
  if (b.subarray(0, 4).toString('latin1') !== 'KFRI') throw new Error(`${path}: not a roll dump`);
  const hl = b.readUInt32LE(4);
  const h = JSON.parse(b.subarray(8, 8 + hl).toString('utf8'));
  const arr = (name: string) => {
    const e = h.arrays.find((x: { name: string }) => x.name === name);
    const bytes = b.buffer.slice(b.byteOffset + e.offset, b.byteOffset + e.offset + e.bytes);
    return e.dtype === 'uint8' ? new Uint8Array(bytes) : new Float32Array(bytes);
  };
  const image: RollImage = {
    nKeys: h.nKeys,
    bins: h.bins,
    t0: h.t0,
    dt: h.dt,
    lab: arr('lab') as Float32Array,
    observed: arr('observed') as Float32Array,
    keyLab: arr('keyLab') as Float32Array,
    laneOccluded: arr('laneOccluded') as Uint8Array,
  };
  const keys = (h.midi as number[]).map((midi, i) => ({ midi, black: !!h.black[i] }));
  const calibration = { keys, lowest: keys[0].midi, highest: keys[keys.length - 1].midi } as unknown as Calibration;
  const truth = Array.isArray(h.truth) ? (h.truth as number[][]).map(([pitch, onset, offset]) => ({ pitch, onset, offset })) : null;
  return { name: basename(path).replace(/\.bin$/, ''), image, calibration, classical: h.notes ?? null, truth, seconds: h.bins * h.dt };
}

function truthFor(name: string, corpora: string[]): EvalNote[] | null {
  for (const c of corpora) {
    const p = join(c, `${name}.truth.json`);
    if (existsSync(p)) return (JSON.parse(readFileSync(p, 'utf8')).notes as EvalNote[]).map((n) => ({ pitch: n.pitch, onset: n.onset, offset: n.offset, hand: n.hand ?? null }));
  }
  return null;
}

interface Row {
  name: string;
  seconds: number;
  ref: number;
  classical: NoteMetrics | null;
  ml: NoteMetrics;
  mlRepeat: number | null;
  classicalRepeat: number | null;
  ms: number;
  scheme: string;
}

const f = (x: number | null | undefined, d = 3) => (x === null || x === undefined || Number.isNaN(x) ? '-' : x.toFixed(d));

async function main() {
  const { values } = parseArgs({
    options: {
      model: { type: 'string', default: 'public/vendor/keyfall-ml/roll-seg-v1.onnx' },
      dumps: { type: 'string', multiple: true },
      corpus: { type: 'string', default: 'tests/media/corpus,tests/media/corpus-v2,tests/media/corpus-v3' },
      out: { type: 'string' },
      threads: { type: 'string', default: '1' },
      detail: { type: 'boolean', default: false },
      sweep: { type: 'boolean', default: false },
    },
  });
  const dist = dirname(createRequire(import.meta.url).resolve('onnxruntime-web/wasm'));
  const model = await loadModel({ modelUrl: '', wasmBase: pathToFileURL(join(dist, '/')).href, modelBytes: readFileSync(values.model as string), threads: Number(values.threads) });
  const corpora = (values.corpus as string).split(',');
  const files = (values.dumps ?? []).flatMap((d) => (d.endsWith('.bin') ? [d] : readdirSync(d).filter((x) => x.endsWith('.bin')).map((x) => join(d, x))));
  if (values.sweep) {
    await sweep(model, files, corpora);
    return;
  }
  const rows: Row[] = [];
  for (const file of files.sort()) {
    const d = readDump(file);
    const truth = d.truth ?? truthFor(d.name, corpora);
    if (!truth) {
      console.error(`${d.name}: no truth, skipped`);
      continue;
    }
    const t0 = performance.now();
    const out = await segmentRoll(model, d.image, d.calibration);
    const ms = performance.now() - t0;
    const ml = evaluateNotes(truth, out.notes);
    const cl = d.classical ? evaluateNotes(truth, d.classical) : null;
    rows.push({
      name: d.name,
      seconds: d.seconds,
      ref: truth.length,
      classical: cl ? cl.metrics : null,
      ml: ml.metrics,
      mlRepeat: repeatedRecall(truth, ml.pairs).recall,
      classicalRepeat: cl ? repeatedRecall(truth, cl.pairs).recall : null,
      ms,
      scheme: out.colorScheme,
    });
    const r = rows[rows.length - 1];
    console.error(`${d.name}: ml F1 ${f(r.ml.f1)} (P ${f(r.ml.precision)} R ${f(r.ml.recall)}), classical ${f(r.classical?.f1)}, ${ms.toFixed(0)} ms for ${d.seconds.toFixed(1)} s`);
    if (values.detail) {
      const hitE = new Set(ml.pairs.map((p) => p[1]));
      const hitR = new Set(ml.pairs.map((p) => p[0]));
      const black = (p: number) => [1, 3, 6, 8, 10].includes(p % 12);
      const near = (p: number, t: number) => truth.filter((x) => x.pitch === p && x.onset - 0.3 < t && t < x.offset + 0.3).map((x) => `${x.onset.toFixed(3)}-${x.offset.toFixed(3)}`);
      out.notes.forEach((e, j) => {
        if (!hitE.has(j)) console.error(`  FP ${e.pitch}${black(e.pitch) ? 'b' : ''} ${e.onset.toFixed(3)}-${e.offset.toFixed(3)} conf ${e.confidence.toFixed(2)} [${e.flags.join(',')}] truth: ${near(e.pitch, e.onset).join(' ')}`);
      });
      truth.forEach((t, i) => {
        if (!hitR.has(i)) console.error(`  FN ${t.pitch}${black(t.pitch) ? 'b' : ''} ${t.onset.toFixed(3)}-${t.offset.toFixed(3)} est: ${out.notes.filter((e) => e.pitch === t.pitch && Math.abs(e.onset - t.onset) < 0.5).map((e) => e.onset.toFixed(3)).join(' ')}`);
      });
    }
  }
  const pool = (pick: (r: Row) => NoteMetrics | null) => {
    let m = 0, e = 0, ref = 0;
    for (const r of rows) {
      const x = pick(r);
      if (!x) return null;
      m += x.matched;
      e += x.est;
      ref += x.ref;
    }
    const p = e ? m / e : 0;
    const rc = ref ? m / ref : 0;
    return { f1: p + rc ? (2 * p * rc) / (p + rc) : 0, p, r: rc };
  };
  const lines = [
    '| case | s | ref | classical F1 | ML F1 | ML P | ML R | onset bias ms classical / ML | ML F1+offset | repeats classical / ML | hands classical / ML | ML scheme | ms |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|---|',
    ...rows.map((r) => `| ${r.name} | ${r.seconds.toFixed(1)} | ${r.ref} | ${f(r.classical?.f1)} | ${f(r.ml.f1)} | ${f(r.ml.precision)} | ${f(r.ml.recall)} | ${f(r.classical?.onsetBiasMs, 1)} / ${f(r.ml.onsetBiasMs, 1)} | ${f(r.ml.f1WithOffset)} | ${f(r.classicalRepeat)} / ${f(r.mlRepeat)} | ${f(r.classical?.handAgreement)} / ${f(r.ml.handAgreement)} | ${r.scheme} | ${r.ms.toFixed(0)} |`),
  ];
  const pc = pool((r) => r.classical);
  const pm = pool((r) => r.ml);
  lines.push(`| pooled | | ${rows.reduce((s, r) => s + r.ref, 0)} | ${f(pc?.f1)} | ${f(pm?.f1)} | ${f(pm?.p)} | ${f(pm?.r)} | | | | | | ${rows.reduce((s, r) => s + r.ms, 0).toFixed(0)} |`);
  console.log(lines.join('\n'));
  if (values.out) writeFileSync(values.out as string, JSON.stringify({ rows, pooled: { classical: pc, ml: pm } }, null, 1));
}

async function sweep(model: RollModel, files: string[], corpora: string[]) {
  const cases: { truth: EvalNote[]; img: RollImage; stats: RollStats; prob: Float32Array; n: number; cal: Calibration }[] = [];
  for (const file of files) {
    const d = readDump(file);
    const truth = d.truth ?? truthFor(d.name, corpora);
    if (!truth) continue;
    const img = resampleRoll(d.image, BIN_SEC);
    const stats = rollStats(img);
    const { prob, n } = await predictRoll(model, img, stats, d.calibration.keys.map((k) => (k.black ? 1 : 0)));
    cases.push({ truth, img, stats, prob, n, cal: d.calibration });
  }
  const base = { ...DECODE };
  const out: string[] = [];
  for (const onPeak of [0.3, 0.35, 0.45])
    for (const splitPeak of [0.5, 0.6, 0.7, 0.8])
      for (const contGap of [15, 30]) {
        Object.assign(DECODE, base, { onPeak, splitPeak, contGap });
        let m = 0, e = 0, r = 0;
        for (const c of cases) {
          const segs = decodeSegments(c.prob, c.n, c.img.nKeys, keyEdges(c.img, c.n, OUT_STRIDE), seamCheck(c.img, OUT_STRIDE));
          const res = buildFromSegments(segs, c.prob, c.n, c.img, c.stats, c.cal, BIN_SEC * OUT_STRIDE);
          const x = matchNotes(c.truth, res.notes);
          m += x.matched;
          e += x.est;
          r += x.ref;
        }
        const p = e ? m / e : 0;
        const rc = r ? m / r : 0;
        out.push(JSON.stringify({ onPeak, splitPeak, contGap, f1: +((2 * p * rc) / (p + rc || 1)).toFixed(4), p: +p.toFixed(4), r: +rc.toFixed(4) }));
      }
  Object.assign(DECODE, base);
  out.sort((a, b) => JSON.parse(b).f1 - JSON.parse(a).f1);
  console.log(out.join('\n'));
}

if (import.meta.main) await main();
