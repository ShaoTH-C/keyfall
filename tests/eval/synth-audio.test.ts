import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { decodeAudio, ffmpegAvailable, ffmpegBin, probeAudio } from '../../tools/eval/ffmpeg.ts';
import { repoPath } from '../../tools/eval/truth.ts';

const python = process.env.KEYFALL_PYTHON;

describe.skipIf(!python || !ffmpegAvailable())('tools/synth/audio.py', () => {
  it('renders both sounds byte for byte again, as long as the video and on its clock', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keyfall-synth-audio-'));
    try {
      const notes = [
        { pitch: 60, onset: 1.0, offset: 1.5, velocity: 90 },
        { pitch: 64, onset: 1.5, offset: 2.0, velocity: 70 },
        { pitch: 60, onset: 2.0, offset: 2.4, velocity: 80 },
      ];
      fs.writeFileSync(path.join(dir, 't.truth.json'), JSON.stringify({ notes, style: { fps: 30, tail: 2.0 }, frames: 132 }));
      const render = (...extra: string[]) => {
        const r = spawnSync(python as string, ['-I', repoPath('tools', 'synth', 'audio.py'), path.join(dir, 't.truth.json'), '--variants', 'fluid,hall', ...extra], { encoding: 'utf8', env: { ...process.env, KEYFALL_FFMPEG: ffmpegBin() } });
        expect(r.status, r.stderr).toBe(0);
        return { out: r.stdout, side: JSON.parse(fs.readFileSync(path.join(dir, 't.audio.json'), 'utf8')) };
      };
      const first = render();
      expect(first.out).toContain('fluid rendered, hall rendered');
      expect(render().out).toContain('fluid kept, hall kept');
      expect(render('--force').side.files).toEqual(first.side.files);
      for (const f of ['t.audio-fluid.flac', 't.audio-hall.m4a']) {
        const file = path.join(dir, f);
        expect(probeAudio(file)?.duration).toBeCloseTo(132 / 30, 1);
        const x = decodeAudio(file);
        const peak = x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
        expect(x.findIndex((v) => Math.abs(v) > 0.01 * peak) / 44100).toBeCloseTo(1.0, 2);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60000);

  it('muxes the av.mp4 again when the video changes under the same truth, and drops it without --mux', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keyfall-synth-av-'));
    const video = (colour: string) => {
      const r = spawnSync(ffmpegBin(), ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=${colour}:s=64x48:r=30:d=2`, '-c:v', 'mpeg4', path.join(dir, 't.mp4')], { encoding: 'utf8' });
      expect(r.status, r.stderr).toBe(0);
    };
    const render = (...extra: string[]) => {
      const r = spawnSync(python as string, ['-I', repoPath('tools', 'synth', 'audio.py'), path.join(dir, 't.truth.json'), '--variants', 'hall', ...extra], { encoding: 'utf8', env: { ...process.env, KEYFALL_FFMPEG: ffmpegBin() } });
      expect(r.status, r.stderr).toBe(0);
      return { out: r.stdout, side: JSON.parse(fs.readFileSync(path.join(dir, 't.audio.json'), 'utf8')) };
    };
    try {
      fs.writeFileSync(path.join(dir, 't.truth.json'), JSON.stringify({ notes: [{ pitch: 60, onset: 0.5, offset: 1, velocity: 80 }], style: { fps: 30, tail: 1.0 }, frames: 60 }));
      video('black');
      const first = render('--mux', 'hall');
      expect(first.out).toContain('av muxed');
      expect(render('--mux', 'hall').out).toContain('av kept');
      video('white');
      const again = render('--mux', 'hall');
      expect(again.out).toContain('av muxed');
      expect(again.side.av.video).not.toBe(first.side.av.video);
      expect(again.side.av.audio).toBe(first.side.av.audio);
      video('gray');
      const dropped = render();
      expect(dropped.out).toContain('av dropped');
      expect(dropped.side.av).toBeUndefined();
      expect(fs.existsSync(path.join(dir, 't.av.mp4'))).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60000);
});
