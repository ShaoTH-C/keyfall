import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { cacheDir, log, splitList, throttleSelf } from './cli.ts';
import { ffmpegBin } from './ffmpeg.ts';
import { ladderSet } from './report.ts';
import { defaultCorpusDir, loadCorpus, resolveCorpusDir } from './truth.ts';

export interface Rung {
  size: [number, number] | null;
  vf?: string;
  args: string[];
}

// platform bitrates scaled from 1080p to 720p by pixel count
export const LADDER: Record<string, Rung> = {
  'avc-bili': { size: null, args: ['-c:v', 'libx264', '-preset', 'medium', '-b:v', '1000k', '-maxrate', '1500k', '-bufsize', '2000k', '-g', '60', '-pix_fmt', 'yuv420p'] },
  'av1-bili': { size: null, args: ['-c:v', 'libsvtav1', '-preset', '8', '-b:v', '400k', '-pix_fmt', 'yuv420p10le'] },
  'avc-480p': { size: [852, 480], args: ['-c:v', 'libx264', '-preset', 'medium', '-b:v', '450k', '-maxrate', '700k', '-bufsize', '900k', '-pix_fmt', 'yuv420p'] },
  'avc-360p': { size: [640, 360], args: ['-c:v', 'libx264', '-preset', 'medium', '-b:v', '300k', '-maxrate', '450k', '-bufsize', '600k', '-pix_fmt', 'yuv420p'] },
  'page-840': { size: [840, 472], args: ['-c:v', 'libx264', '-crf', '18', '-pix_fmt', 'yuv420p'] },
  'flat-300k': { size: null, args: ['-c:v', 'libx264', '-preset', 'medium', '-b:v', '300k', '-maxrate', '450k', '-bufsize', '600k', '-pix_fmt', 'yuv420p'] },
  'ntsc-30': { size: null, vf: 'fps=30000/1001', args: ['-c:v', 'libx264', '-crf', '20', '-pix_fmt', 'yuv420p'] },
};

interface TruthJson {
  style: Record<string, unknown> & { width: number; height: number; speed: number; fps: number };
  geometry: { width: number; height: number; hit_y: number; keyboard_height: number; black_height: number; white_width: number; keys: Record<string, [number, number]> };
  [k: string]: unknown;
}

export function scaleTruth(t: TruthJson, size: [number, number] | null, fps: number | null): TruthJson {
  const sx = size ? size[0] / t.geometry.width : 1;
  const sy = size ? size[1] / t.geometry.height : 1;
  const g = t.geometry;
  return {
    ...t,
    style: { ...t.style, width: size ? size[0] : t.style.width, height: size ? size[1] : t.style.height, speed: t.style.speed * sy, fps: fps ?? t.style.fps },
    geometry: {
      ...g,
      width: size ? size[0] : g.width,
      height: size ? size[1] : g.height,
      hit_y: g.hit_y * sy,
      keyboard_height: g.keyboard_height * sy,
      black_height: g.black_height * sy,
      white_width: g.white_width * sx,
      keys: Object.fromEntries(Object.entries(g.keys).map(([k, [a, b]]) => [k, [a * sx, b * sx]])),
    },
  };
}

function encode(src: string, dst: string, r: Rung): void {
  const vf = [r.vf, r.size ? `scale=${r.size[0]}:${r.size[1]}:flags=bilinear` : undefined].filter(Boolean).join(',');
  const args = ['-v', 'error', '-nostdin', '-y', '-i', src, ...(vf ? ['-vf', vf] : []), ...r.args, '-an', dst];
  const p = spawnSync(ffmpegBin(), args, { encoding: 'utf8' });
  if (p.status !== 0) throw new Error(`ffmpeg ${path.basename(dst)}: ${(p.stderr || p.error?.message || '').trim()}`);
}

async function main() {
  const { values } = parseArgs({
    options: {
      rungs: { type: 'string' },
      only: { type: 'string' },
      corpus: { type: 'string' },
      force: { type: 'boolean', default: false },
      'no-throttle': { type: 'boolean', default: false },
    },
  });
  if (!values['no-throttle']) log(`throttle: ${throttleSelf()}`);
  const dir = values.corpus ? resolveCorpusDir(values.corpus) : defaultCorpusDir();
  const cases = loadCorpus(dir);
  if (!cases) {
    log(`no corpus.json in ${dir}`);
    process.exitCode = 2;
    return;
  }
  const rungs = splitList(values.rungs) ?? Object.keys(LADDER);
  const unknown = rungs.filter((r) => !LADDER[r]);
  if (unknown.length) throw new Error(`unknown rungs ${unknown.join(', ')}; known: ${Object.keys(LADDER).join(', ')}`);
  const only = splitList(values.only);
  const todo = only ? cases.filter((c) => only.includes(c.name)) : cases;
  const source = cases[0].set;
  for (const rung of rungs) {
    const r = LADDER[rung];
    const out = cacheDir('ladder', ladderSet(rung, source));
    fs.mkdirSync(out, { recursive: true });
    const manifest = [];
    for (const c of todo) {
      const video = path.join(out, `${c.name}.mp4`);
      const t0 = performance.now();
      if (values.force || !fs.existsSync(video)) encode(c.video, video, r);
      const truth = JSON.parse(fs.readFileSync(c.truth, 'utf8')) as TruthJson;
      fs.writeFileSync(path.join(out, `${c.name}.truth.json`), JSON.stringify(scaleTruth(truth, r.size, r.vf?.startsWith('fps=') ? 30000 / 1001 : null)));
      for (const f of [c.score, c.musicxml]) fs.copyFileSync(f, path.join(out, path.basename(f)));
      manifest.push({ name: c.name, piece: c.piece, style: c.style, video: path.basename(video), truth: `${c.name}.truth.json`, score: path.basename(c.score), musicxml: path.basename(c.musicxml) });
      log(`${rung}/${c.name}: ${(fs.statSync(video).size / 1e6).toFixed(2)} MB, ${((performance.now() - t0) / 1000).toFixed(1)} s`);
    }
    fs.writeFileSync(path.join(out, 'corpus.json'), JSON.stringify(manifest, null, 1));
  }
  log(`score a rung: node tools/eval/corpus.ts --corpus ${path.relative(process.cwd(), cacheDir('ladder', ladderSet(rungs[0], source)))}`);
}

if (import.meta.main) await main();
