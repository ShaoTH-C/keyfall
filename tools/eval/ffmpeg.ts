import { spawn, spawnSync } from 'node:child_process';

export type DecodeFormat = 'rgba' | 'i420';

export interface DecodedFrame {
  index: number;
  t: number; // seconds
  width: number;
  height: number;
  format?: DecodeFormat;
  data: Uint8Array;
}

export interface VideoInfo {
  width: number;
  height: number;
  fps: number;
  rate: string;
  duration: number;
  frames: number;
  codec: string;
  matrix: 'bt601' | 'bt709';
  fullRange: boolean;
  // degrees
  rotation: number;
}

export const ffmpegBin = (): string => process.env.KEYFALL_FFMPEG ?? 'ffmpeg';
const ffprobeBin = () => ffmpegBin().replace(/ffmpeg(\.exe)?$/i, (_m, exe) => `ffprobe${exe ?? ''}`);

export function ffmpegAvailable(): boolean {
  const r = spawnSync(ffmpegBin(), ['-version'], { encoding: 'utf8' });
  return r.status === 0;
}

function rational(s: unknown): [number, number] | null {
  const [a, b = 1] = String(s ?? '').split('/').map(Number);
  return a > 0 && b > 0 ? [a, b] : null;
}

// same rule as av_guess_frame_rate, the average rate lags on variable-rate clips
export function decodeRate(rFrameRate: unknown, avgFrameRate: unknown): string {
  const avg = rational(avgFrameRate);
  const r = rational(rFrameRate);
  const pick = r && (r[0] / r[1] <= 210 || !avg || avg[0] / avg[1] >= 70) ? r : (avg ?? r);
  if (!pick) throw new Error(`no frame rate (r_frame_rate ${rFrameRate}, avg_frame_rate ${avgFrameRate})`);
  return `${pick[0]}/${pick[1]}`;
}

export function probe(path: string): VideoInfo {
  const r = spawnSync(ffprobeBin(), [
    '-v', 'error', '-select_streams', 'v:0', '-count_packets',
    '-show_entries', 'stream=codec_name,width,height,r_frame_rate,avg_frame_rate,nb_read_packets,color_space,color_range:stream_side_data=rotation:stream_tags=rotate:format=duration',
    '-of', 'json', path,
  ], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ffprobe failed on ${path}: ${r.stderr || r.error?.message}`);
  const j = JSON.parse(r.stdout);
  const s = j.streams[0];
  const rate = decodeRate(s.r_frame_rate, s.avg_frame_rate);
  const [a, b] = rational(rate) as [number, number];
  const rotation = Number(s.side_data_list?.find((d: { rotation?: number }) => d.rotation !== undefined)?.rotation ?? s.tags?.rotate ?? 0);
  const turned = Math.abs(rotation) % 180 === 90;
  return {
    width: turned ? s.height : s.width,
    height: turned ? s.width : s.height,
    fps: a / b,
    rate,
    duration: Number(j.format.duration),
    frames: Number(s.nb_read_packets),
    codec: String(s.codec_name),
    matrix: s.color_space === 'bt709' ? 'bt709' : 'bt601',
    fullRange: s.color_range === 'pc',
    rotation,
  };
}

// not a Buffer, Buffer.slice shares memory
function alloc(n: number): Uint8Array {
  const b = Buffer.allocUnsafeSlow(n);
  return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
}

export function i420Size(w: number, h: number): number {
  return w * h + 2 * ((w + 1) >> 1) * ((h + 1) >> 1);
}

export interface DecodeOptions {
  width?: number;
  height?: number;
  crop?: { x: number; y: number; w: number; h: number };
  start?: number; // seconds
  duration?: number;
  every?: number;
  format?: DecodeFormat;
  threads?: number;
  info?: VideoInfo;
}

export async function* decodeFrames(path: string, opts: DecodeOptions = {}): AsyncGenerator<DecodedFrame> {
  const info = opts.info ?? probe(path);
  const format = opts.format ?? 'rgba';
  let w = info.width;
  let h = info.height;
  const filters: string[] = [];
  if (opts.crop) {
    const c = opts.crop;
    if (format === 'i420' && (c.x % 2 || c.y % 2 || c.w % 2 || c.h % 2)) throw new Error('i420 crop must be even');
    filters.push(`crop=${c.w}:${c.h}:${c.x}:${c.y}`);
    w = c.w;
    h = c.h;
  }
  if (opts.width || opts.height) {
    const ow = opts.width ?? Math.round((w * (opts.height as number)) / h / 2) * 2;
    const oh = opts.height ?? Math.round((h * ow) / w / 2) * 2;
    filters.push(`scale=${ow}:${oh}:flags=area`);
    w = ow;
    h = oh;
  }
  const args = ['-v', 'error', '-nostdin'];
  if (opts.threads) args.push('-threads', String(opts.threads));
  if (opts.start) args.push('-ss', String(opts.start));
  args.push('-i', path);
  if (opts.duration) args.push('-t', String(opts.duration));
  if (filters.length) args.push('-vf', filters.join(','));
  args.push('-r', info.rate, '-f', 'rawvideo', '-pix_fmt', format === 'rgba' ? 'rgba' : 'yuv420p', '-');
  const proc = spawn(ffmpegBin(), args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let err = '';
  proc.stderr.on('data', (d) => (err += d));
  const closed: Promise<number | null> = new Promise((res) => proc.on('close', (code) => res(code)));
  const size = format === 'rgba' ? w * h * 4 : i420Size(w, h);
  const every = opts.every ?? 1;
  const t0 = opts.start ?? 0;
  let index = 0;
  let frame = alloc(size);
  let fill = 0;
  let done = false;
  try {
    for await (const chunk of proc.stdout as AsyncIterable<Buffer>) {
      let off = 0;
      while (off < chunk.length) {
        const n = Math.min(size - fill, chunk.length - off);
        frame.set(chunk.subarray(off, off + n), fill);
        fill += n;
        off += n;
        if (fill < size) continue;
        fill = 0;
        if (index % every === 0) {
          yield { index, t: t0 + index / info.fps, width: w, height: h, format, data: frame };
          frame = alloc(size);
        }
        index++;
      }
    }
    done = true;
  } finally {
    if (!done && proc.exitCode === null) {
      proc.kill();
      await closed;
    }
  }
  const code = await closed;
  if (code !== 0) throw new Error(`ffmpeg exited ${code}: ${err}`);
}

export async function readFrameAt(path: string, t: number, opts: Omit<DecodeOptions, 'start' | 'duration' | 'every'> = {}): Promise<DecodedFrame> {
  for await (const f of decodeFrames(path, { ...opts, start: t, duration: 0.5 })) return f;
  throw new Error(`no frame at ${t}s`);
}

export interface AudioInfo {
  codec: string;
  sampleRate: number;
  channels: number;
  duration: number;
}

export function probeAudio(path: string): AudioInfo | null {
  const r = spawnSync(ffprobeBin(), ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_name,sample_rate,channels,duration:format=duration', '-of', 'json', path], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ffprobe failed on ${path}: ${r.stderr || r.error?.message}`);
  const j = JSON.parse(r.stdout);
  const s = j.streams?.[0];
  if (!s) return null;
  return { codec: String(s.codec_name), sampleRate: Number(s.sample_rate), channels: Number(s.channels), duration: Number(s.duration ?? j.format?.duration) };
}

export function decodeAudio(path: string, sampleRate = 44100): Float32Array {
  const r = spawnSync(ffmpegBin(), ['-v', 'error', '-nostdin', '-i', path, '-map', '0:a:0', '-ac', '1', '-ar', String(sampleRate), '-f', 'f32le', '-'], { maxBuffer: 2 ** 31 });
  if (r.status !== 0) throw new Error(`ffmpeg audio decode failed on ${path}: ${r.stderr?.toString() || r.error?.message}`);
  const b = r.stdout;
  return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
}
