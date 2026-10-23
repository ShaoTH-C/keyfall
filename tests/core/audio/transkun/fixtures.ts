// arrays and tables from https://huggingface.co/TuesdayCrowd/transkun-onnx (MIT)

import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { parseTables, type TranskunTables } from '../../../../src/core/audio/transkun/tables.ts';

export const FIXTURES = fileURLToPath(new URL('../../../fixtures/transkun/', import.meta.url));
export const VENDOR = fileURLToPath(new URL('../../../../public/vendor/transkun/', import.meta.url));

const buf = (b: Buffer) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

export function f32(name: string): Float32Array {
  return new Float32Array(buf(readFileSync(FIXTURES + name)));
}

export function json<T>(name: string): T {
  return JSON.parse(readFileSync(FIXTURES + name, 'utf8')) as T;
}

export function fixtureTables(): TranskunTables {
  return parseTables(json('params.json'), buf(gunzipSync(readFileSync(FIXTURES + 'freq2mels.f32.gz'))), buf(readFileSync(FIXTURES + 'windows.f32')), buf(readFileSync(FIXTURES + 'symbols.i32')));
}

export const modelFetched = () => existsSync(VENDOR + 'transkun.onnx') && existsSync(VENDOR + 'transkun-heads.onnx');
