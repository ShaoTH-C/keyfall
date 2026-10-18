import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { VisionResult } from '../../src/core/contracts.ts';
import type { VideoInfo } from './ffmpeg.ts';
import { acceptance, type Report, type VideoMeta } from './report.ts';
import { repoPath } from './truth.ts';

// below normal on the upper half of the cores, ffmpeg children inherit both
export function throttleSelf(): string {
  const done: string[] = [];
  try {
    os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL);
    done.push('priority below normal');
  } catch (e) {
    done.push(`priority unchanged (${(e as Error).message})`);
  }
  if (process.platform === 'win32') {
    const n = Math.min(62, os.availableParallelism());
    const half = Math.floor(n / 2);
    const mask = (1n << BigInt(n)) - (1n << BigInt(half));
    const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${process.pid}).ProcessorAffinity = [IntPtr]${mask}`], { encoding: 'utf8' });
    done.push(r.status === 0 ? `cpus ${half}-${n - 1}` : `affinity unchanged (${(r.stderr || '').trim().split('\n')[0]})`);
  }
  return done.join(', ');
}

export const log = (msg: string): void => {
  process.stderr.write(msg + '\n');
};

export function videoMeta(info: VideoInfo): VideoMeta {
  return { width: info.width, height: info.height, fps: info.fps, frames: info.frames, duration: info.duration, codec: info.codec, matrix: `${info.matrix}${info.fullRange ? ' full' : ''}` };
}

export const cacheDir = (...p: string[]): string => repoPath('tests', 'eval', '.cache', ...p);

interface CachedVision {
  video: string;
  size: number;
  commit: string;
  code?: string;
  savedAt: string;
  result: VisionResult;
}

export function saveVision(kind: string, name: string, video: string, run: { commit: string; code: string }, result: VisionResult): void {
  const dir = cacheDir('vision', kind);
  fs.mkdirSync(dir, { recursive: true });
  const c: CachedVision = { video: path.basename(video), size: fs.statSync(video).size, commit: run.commit, code: run.code, savedAt: new Date().toISOString(), result };
  fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify(c));
}

export function loadVision(kind: string, name: string, video: string): CachedVision | null {
  const file = cacheDir('vision', kind, `${name}.json`);
  if (!fs.existsSync(file)) return null;
  const c = JSON.parse(fs.readFileSync(file, 'utf8')) as CachedVision;
  return c.size === fs.statSync(video).size ? c : null;
}

export function logAcceptance(r: Report): void {
  for (const a of acceptance(r)) log(`${a.pass === undefined ? 'n/a ' : a.pass ? 'PASS' : 'FAIL'}  ${a.criterion}: ${a.measured} (target ${a.target})`);
}

export function splitList(v: string | undefined): string[] | null {
  return v ? v.split(',').map((s) => s.trim()).filter(Boolean) : null;
}
