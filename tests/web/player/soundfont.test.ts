import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { velocityGain, volumeGain } from '../../../src/web/player/audio.ts';
import { SAMPLE_DIR, sampleKey, sampleName, sampleNames, samplesFor, sampleUrl } from '../../../src/web/player/samples.ts';

const root = fileURLToPath(new URL('../../../public/', import.meta.url));
const dir = root + SAMPLE_DIR;

function sourceRows(): { name: string; size: number; sha: string }[] {
  const text = fs.readFileSync(root + 'vendor/soundfont/SOURCE.txt', 'utf8');
  return [...text.matchAll(/^(\S+\.mp3) (\d+) ([0-9a-f]{40})$/gm)].map((m) => ({ name: m[1], size: Number(m[2]), sha: m[3] }));
}

describe('vendored soundfont', () => {
  it('has the 88 samples A0..C8 with plausible sizes', () => {
    const names = sampleNames();
    expect(names).toHaveLength(88);
    expect(names[0]).toBe('A0.mp3');
    expect(names[87]).toBe('C8.mp3');
    let total = 0;
    for (const n of names) {
      const size = fs.statSync(dir + n).size;
      expect(size).toBeGreaterThan(10_000);
      expect(size).toBeLessThan(30_000);
      total += size;
    }
    expect(total).toBe(1_971_564);
    expect(fs.readdirSync(dir).sort()).toEqual([...names].sort());
  });

  it('matches the upstream files listed in SOURCE.txt (git blob SHA-1)', () => {
    const rows = sourceRows();
    expect(rows.map((r) => r.name)).toEqual(sampleNames());
    for (const r of rows) {
      const bytes = fs.readFileSync(dir + r.name);
      expect(bytes.length).toBe(r.size);
      const sha = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
      expect(sha).toBe(r.sha);
      expect(bytes.subarray(0, 2).toString('hex')).toBe('fffb');
    }
  });

  it('ships the repository licence and the sample licence note', () => {
    const lic = fs.readFileSync(root + 'vendor/soundfont/LICENSE.txt', 'utf8');
    expect(lic).toContain('Benjamin Gleitzman');
    expect(lic).toContain('Permission is hereby granted');
    const src = fs.readFileSync(root + 'vendor/soundfont/SOURCE.txt', 'utf8');
    expect(src).toContain('Creative Commons Attribution 3.0');
    expect(src).toContain('044fab8e1456bfafc5776e86dfd6bb8697149aef');
    expect(src).not.toContain('\0');
  });
});

describe('sample lookup', () => {
  it('names files with flats like the upstream folder', () => {
    expect(sampleName(21)).toBe('A0.mp3');
    expect(sampleName(22)).toBe('Bb0.mp3');
    expect(sampleName(60)).toBe('C4.mp3');
    expect(sampleName(61)).toBe('Db4.mp3');
    expect(sampleName(108)).toBe('C8.mp3');
  });

  it('plays pitches off the piano from the end keys', () => {
    expect(sampleKey(10)).toBe(21);
    expect(sampleKey(120)).toBe(108);
    expect(sampleKey(64)).toBe(64);
  });

  it('builds URLs relative to the page', () => {
    expect(sampleUrl('http://localhost:4181/', 60)).toBe('http://localhost:4181/vendor/soundfont/FluidR3_GM/acoustic_grand_piano-mp3/C4.mp3');
    expect(sampleUrl('https://x.test/app/index.html?demo', 61)).toBe('https://x.test/app/vendor/soundfont/FluidR3_GM/acoustic_grand_piano-mp3/Db4.mp3');
  });

  it('loads each needed sample once, the middle of the keyboard first', () => {
    const keys = samplesFor([60, 60, 30, 96, 66, 5, NaN]);
    expect(keys).toEqual([66, 60, 96, 30, 21]);
  });
});

describe('gain curves', () => {
  it('rises with velocity and volume, silent at volume 0', () => {
    expect(velocityGain(127)).toBe(1);
    expect(velocityGain(80)).toBeGreaterThan(velocityGain(40));
    expect(velocityGain(0)).toBeGreaterThan(0);
    expect(volumeGain(0)).toBe(0);
    expect(volumeGain(1)).toBeGreaterThan(volumeGain(0.5));
  });
});
