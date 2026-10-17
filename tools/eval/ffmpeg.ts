import { spawn, spawnSync } from 'node:child_process';

export interface DecodedFrame {
  index: number;
  t: number; // seconds
  width: number;
  height: number;
  data: Uint8Array;
}

export interface VideoInfo {
  width: number;
  height: number;
  fps: number;
  duration: number;
  frames: number;
}

const ffmpegBin = () => process.env.KEYFALL_FFMPEG ?? 'ffmpeg';
const ffprobeBin = () => {
  const ff = ffmpegBin();
  return ff.replace(/ffmpeg(\.exe)?$/i, (_m, exe) => `ffprobe${exe ?? ''}`);
};

export function probe(path: string): VideoInfo {
  const r = spawnSync(ffprobeBin(), [
    '-v', 'error', '-select_streams', 'v:0', '-count_packets',
    '-show_entries', 'stream=width,height,avg_frame_rate,nb_read_packets:format=duration',
    '-of', 'json', path,
  ], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ffprobe failed: ${r.stderr}`);
  const j = JSON.parse(r.stdout);
  const s = j.streams[0];
  const [a, b] = String(s.avg_frame_rate).split('/').map(Number);
  return {
    width: s.width,
    height: s.height,
    fps: b ? a / b : a,
    duration: Number(j.format.duration),
    frames: Number(s.nb_read_packets),
  };
}

export interface DecodeOptions {
  width?: number;
  height?: number;
  crop?: { x: number; y: number; w: number; h: number };
  start?: number; // seconds
  duration?: number;
  every?: number;
}

export async function* decodeFrames(path: string, opts: DecodeOptions = {}): AsyncGenerator<DecodedFrame> {
  const info = probe(path);
  let w = info.width;
  let h = info.height;
  const filters: string[] = [];
  if (opts.crop) {
    filters.push(`crop=${opts.crop.w}:${opts.crop.h}:${opts.crop.x}:${opts.crop.y}`);
    w = opts.crop.w;
    h = opts.crop.h;
  }
  if (opts.width || opts.height) {
    const ow = opts.width ?? Math.round((w * (opts.height as number)) / h / 2) * 2;
    const oh = opts.height ?? Math.round((h * ow) / w / 2) * 2;
    filters.push(`scale=${ow}:${oh}:flags=area`);
    w = ow;
    h = oh;
  }
  const args = ['-v', 'error'];
  if (opts.start) args.push('-ss', String(opts.start));
  args.push('-i', path);
  if (opts.duration) args.push('-t', String(opts.duration));
  if (filters.length) args.push('-vf', filters.join(','));
  args.push('-f', 'rawvideo', '-pix_fmt', 'rgba', '-');
  const proc = spawn(ffmpegBin(), args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let err = '';
  proc.stderr.on('data', (d) => (err += d));
  const size = w * h * 4;
  let buf: Buffer = Buffer.alloc(0);
  let index = 0;
  const every = opts.every ?? 1;
  const t0 = opts.start ?? 0;
  for await (const chunk of proc.stdout) {
    buf = buf.length ? Buffer.concat([buf, chunk as Buffer]) : (chunk as Buffer);
    while (buf.length >= size) {
      const frame = new Uint8Array(buf.subarray(0, size));
      buf = buf.subarray(size);
      if (index % every === 0) yield { index, t: t0 + index / info.fps, width: w, height: h, data: frame };
      index++;
    }
  }
  const code: number = await new Promise((res) => (proc.exitCode !== null ? res(proc.exitCode) : proc.on('close', res)));
  if (code !== 0) throw new Error(`ffmpeg exited ${code}: ${err}`);
}

export async function readFrameAt(path: string, t: number, opts: Omit<DecodeOptions, 'start' | 'duration' | 'every'> = {}): Promise<DecodedFrame> {
  for await (const f of decodeFrames(path, { ...opts, start: t, duration: 0.5 })) return f;
  throw new Error(`no frame at ${t}s`);
}
