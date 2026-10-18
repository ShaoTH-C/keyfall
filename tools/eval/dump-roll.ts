import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import type { VisionConfig } from '../../src/core/contracts.ts';
import { createVisionSession, type VisionSession } from '../../src/core/vision/session.ts';
import type { RollImage } from '../../src/core/vision/types.ts';
import { log, throttleSelf } from './cli.ts';
import { decodeFrames, probe } from './ffmpeg.ts';
import { runSession } from './session-run.ts';

export const ROLL_MAGIC = 'KFRI';

interface ArrayEntry {
  name: string;
  dtype: 'float32' | 'uint8';
  shape: number[];
  offset: number;
  bytes: number;
}

// magic, u32 LE header length, JSON header, zeros up to 16, then the arrays
export function encodeRollImage(img: RollImage, meta: Record<string, unknown>): Uint8Array {
  const parts: { name: string; dtype: ArrayEntry['dtype']; shape: number[]; data: Uint8Array }[] = [
    { name: 'lab', dtype: 'float32', shape: [img.bins, img.nKeys, 3], data: bytesOf(img.lab) },
    { name: 'observed', dtype: 'float32', shape: [img.bins, img.nKeys], data: bytesOf(img.observed) },
    { name: 'keyLab', dtype: 'float32', shape: [img.bins, img.nKeys, 3], data: bytesOf(img.keyLab) },
    { name: 'laneOccluded', dtype: 'uint8', shape: [img.nKeys], data: bytesOf(img.laneOccluded) },
  ];
  const head = (arrays: ArrayEntry[]) =>
    new TextEncoder().encode(JSON.stringify({ format: 'keyfall-roll-image', version: 1, nKeys: img.nKeys, bins: img.bins, t0: img.t0, dt: img.dt, ...meta, arrays }));
  const layout = (start: number) => {
    let off = start;
    return parts.map((p) => {
      const e: ArrayEntry = { name: p.name, dtype: p.dtype, shape: p.shape, offset: off, bytes: p.data.byteLength };
      off = pad16(off + p.data.byteLength);
      return e;
    });
  };
  let start = pad16(8 + head(layout(0)).byteLength);
  let entries = layout(start);
  for (let i = 0; i < 4; i++) {
    const s = pad16(8 + head(entries).byteLength);
    if (s === start) break;
    start = s;
    entries = layout(start);
  }
  const h = head(entries);
  const last = entries[entries.length - 1];
  const out = new Uint8Array(pad16(last.offset + last.bytes));
  out.set(new TextEncoder().encode(ROLL_MAGIC), 0);
  new DataView(out.buffer).setUint32(4, h.byteLength, true);
  out.set(h, 8);
  parts.forEach((p, i) => out.set(p.data, entries[i].offset));
  return out;
}

const pad16 = (n: number) => Math.ceil(n / 16) * 16;
const bytesOf = (a: ArrayBufferView) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength);

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      source: { type: 'string', default: 'file' },
      'max-seconds': { type: 'string' },
      'no-throttle': { type: 'boolean', default: false },
    },
  });
  const [video, out] = positionals;
  if (!video || !out) {
    log('usage: node tools/eval/dump-roll.ts <video> <out.bin> [--source file|capture] [--max-seconds 60]');
    process.exitCode = 2;
    return;
  }
  if (!values['no-throttle']) log(`throttle: ${throttleSelf()}`);
  const info = probe(video);
  let session: VisionSession | null = null;
  const config: Partial<VisionConfig> = { source: values.source === 'capture' ? 'capture' : 'file' };
  const create = (cfg?: Partial<VisionConfig>) => (session = createVisionSession({ ...cfg, ...config }, { rollImage: true }));
  const maxSeconds = values['max-seconds'] ? Number(values['max-seconds']) : undefined;
  const run = await runSession(decodeFrames(video, { format: 'i420', info, duration: maxSeconds }), info, { create });
  if (run.error) throw new Error(`${run.error.stage}: ${run.error.message}`);
  const s = session as VisionSession | null;
  const img = s?.rollImage();
  const res = run.result;
  if (!s || !img || !res) {
    log('no roll image (no keyboard or no waterfall motion)');
    process.exitCode = 1;
    return;
  }
  const roll = s.roll();
  const cal = res.calibration;
  const meta = {
    video: path.basename(video),
    fps: info.fps,
    width: info.width,
    height: info.height,
    midi: cal.keys.map((k) => k.midi),
    black: cal.keys.map((k) => (k.black ? 1 : 0)),
    calibration: { lowest: cal.lowest, highest: cal.highest, hitY: cal.hitY, whiteWidth: cal.whiteWidth, keyboard: cal.keyboard, waterfall: cal.waterfall },
    speed: res.speed,
    direction: res.direction,
    guardBand: roll?.guardBand ?? 0,
    cleanZone: roll?.cleanZone ?? null,
    timeline: res.timeline,
    colorScheme: res.colorScheme,
    bars: (roll?.bars ?? []).map((b) => ({ ...b, midi: cal.keys[b.key].midi })),
    notes: res.notes,
    warnings: res.warnings,
  };
  const bytes = encodeRollImage(img, meta);
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(out, bytes);
  log(`${out}: ${img.bins} bins x ${img.nKeys} keys, dt ${img.dt.toFixed(5)} s, ${(bytes.byteLength / 1e6).toFixed(1)} MB; ${res.notes.length} classical notes, push p95 ${run.stats.pushMs.p95.toFixed(2)} ms`);
}

if (import.meta.main) await main();
