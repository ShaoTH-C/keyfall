import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { meanRgb } from '../../src/core/frame.ts';
import { decodeFrames, decodeRate, ffmpegAvailable, ffmpegBin, i420Size, probe, type DecodedFrame } from '../../tools/eval/ffmpeg.ts';
import { frameView } from '../../tools/eval/frames.ts';

const have = ffmpegAvailable();

describe('decodeRate', () => {
  it('takes r_frame_rate like ffmpeg, the average when r_frame_rate is a timebase', () => {
    expect(decodeRate('30000/1001', '9996000/333533')).toBe('30000/1001');
    expect(decodeRate('30/1', '89/4')).toBe('30/1');
    expect(decodeRate('90000/1', '30/1')).toBe('30/1');
    expect(decodeRate('240/1', '240/1')).toBe('240/1');
    expect(decodeRate('25/1', '0/0')).toBe('25/1');
    expect(decodeRate('0/0', '24/1')).toBe('24/1');
    expect(() => decodeRate('0/0', '0/0')).toThrow();
  });
});

describe.skipIf(!have)('ffmpeg decoding (needs ffmpeg: KEYFALL_FFMPEG or PATH)', () => {
  let dir = '';
  let video = '';
  const make = (name: string, args: string[]) => {
    const out = path.join(dir, name);
    const r = spawnSync(ffmpegBin(), ['-v', 'error', '-y', ...args, out], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`ffmpeg could not make ${name}: ${r.stderr}`);
    return out;
  };
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keyfall-ff-'));
    video = make('src.mp4', ['-f', 'lavfi', '-i', 'testsrc2=size=98x64:rate=10', '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p']);
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  const collect = async (it: AsyncIterable<DecodedFrame>) => {
    const out: DecodedFrame[] = [];
    for await (const f of it) out.push(f);
    return out;
  };

  it('probes size, rate and colour tags', () => {
    const info = probe(video);
    expect([info.width, info.height, info.frames]).toEqual([98, 64, 10]);
    expect(info.fps).toBeCloseTo(10, 6);
    expect(info.rate).toBe('10/1');
    expect(info.rotation).toBe(0);
    expect(info.matrix).toBe('bt601');
    expect(info.codec).toBe('h264');
  });

  it('timestamps a variable-rate file by content time', async () => {
    const vfr = make('vfr.mp4', ['-f', 'lavfi', '-i', "nullsrc=size=32x32:rate=30,geq=lum='2*N':cb=128:cr=128", '-t', '4', '-vf', "select='not(between(t,1,2))'", '-fps_mode', 'vfr', '-c:v', 'libx264', '-qp', '0', '-pix_fmt', 'yuv420p']);
    const info = probe(vfr);
    expect(info.frames).toBe(89);
    expect(info.rate).toBe('30/1');
    const frames = await collect(decodeFrames(vfr, { format: 'i420', info }));
    expect(Math.abs(frames.length - 4 * info.fps)).toBeLessThanOrEqual(3);
    const late = frames.filter((f) => f.t > 2.05);
    expect(late.length).toBeGreaterThan(50);
    for (const f of late) expect(Math.abs(f.data[0] / 2 - f.t * 30)).toBeLessThanOrEqual(0.5);
  });

  it('decodes rotated files upright with matching sizes', async () => {
    const rot = make('rot.mp4', ['-display_rotation:v:0', '90', '-i', video, '-c', 'copy']);
    const info = probe(rot);
    expect(Math.abs(info.rotation)).toBe(90);
    expect([info.width, info.height]).toEqual([64, 98]);
    const [up] = await collect(decodeFrames(rot, { info }));
    const [flat] = await collect(decodeFrames(video));
    expect([up.width, up.height]).toEqual([64, 98]);
    const px = (f: DecodedFrame, x: number, y: number) => f.data[(y * f.width + x) * 4];
    const err = (map: (x: number, y: number) => [number, number]) => {
      let e = 0;
      for (let y = 0; y < 98; y += 7) for (let x = 0; x < 64; x += 5) e += Math.abs(px(up, x, y) - px(flat, ...map(x, y)));
      return e / (14 * 13);
    };
    expect(Math.min(err((x, y) => [y, 63 - x]), err((x, y) => [97 - y, x]))).toBeLessThan(4);
  });

  it('gives I420 frames that read like the RGBA decode with the probed matrix', async () => {
    const rgba = await collect(decodeFrames(video));
    const yuv = await collect(decodeFrames(video, { format: 'i420' }));
    expect(rgba.length).toBe(10);
    expect(yuv.length).toBe(10);
    expect(yuv[3].data.byteLength).toBe(i420Size(98, 64));
    expect(Buffer.isBuffer(yuv[3].data)).toBe(false);
    expect(yuv[3].t).toBeCloseTo(0.3, 9);
    const info = probe(video);
    const errors = (matrix: 'bt601' | 'bt709') => {
      const a = [0, 0, 0];
      const b = [0, 0, 0];
      const out: number[] = [];
      for (const k of [0, 5, 9]) {
        const va = frameView(rgba[k], info);
        const vb = frameView(yuv[k], { matrix, fullRange: false });
        for (let y = 0; y < 64; y += 8) {
          for (let x = 0; x < 96; x += 8) {
            meanRgb(va, x, y, x + 8, y + 8, a);
            meanRgb(vb, x, y, x + 8, y + 8, b);
            out.push(Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2])));
          }
        }
      }
      return out.sort((p, q) => p - q)[out.length >> 1];
    };
    // ffmpeg interpolates chroma, sharp edges differ more
    expect(errors(info.matrix)).toBeLessThan(3);
    expect(errors('bt709')).toBeGreaterThan(errors(info.matrix));
  });

  it('keeps every n-th frame with source timestamps and stops cleanly when the consumer breaks', async () => {
    const some = await collect(decodeFrames(video, { every: 3, format: 'i420' }));
    expect(some.map((f) => f.index)).toEqual([0, 3, 6, 9]);
    let n = 0;
    for await (const f of decodeFrames(video)) {
      n++;
      if (f.index === 1) break;
    }
    expect(n).toBe(2);
  });
});
