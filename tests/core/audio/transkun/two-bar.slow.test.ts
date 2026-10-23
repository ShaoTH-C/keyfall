import { readFileSync } from 'node:fs';
import { Midi } from '@tonejs/midi';
import { describe, expect, it } from 'vitest';
import { createTranscriber, ortSessions, type StageTimes } from '../../../../src/core/audio/transkun/index.ts';
import { FIXTURES, VENDOR, fixtureTables, modelFetched } from './fixtures.ts';

const run = !!process.env.KEYFALL_SLOW && modelFetched();

describe.skipIf(!run)('two-bar-x4 against the native CLI (KEYFALL_SLOW=1, npm run vendor)', () => {
  it('gives its 35 notes with the same velocities, onsets and releases within 2 ms', async () => {
    const ort = await import('onnxruntime-node');
    const opts = { executionProviders: ['cpu'], intraOpNumThreads: 4 };
    const sessions = await ortSessions(ort, readFileSync(VENDOR + 'transkun.onnx'), readFileSync(VENDOR + 'transkun-heads.onnx'), 'native', opts);
    const times: StageTimes = { resample: 0, frontend: 0, model: 0, decode: 0, heads: 0 };
    const s16 = readFileSync(FIXTURES + 'two-bar-x4.s16');
    const samples = Float32Array.from({ length: s16.length / 2 }, (_, i) => s16.readInt16LE(2 * i) / 32768);
    const progress: number[] = [];
    const got = await createTranscriber(sessions, fixtureTables(), times)({ samples, sampleRate: 44100, start: 0 }, { onProgress: (done) => progress.push(done) });
    await sessions.release();

    const midi = new Midi(readFileSync(FIXTURES + 'two-bar-x4.native.mid'));
    const want = midi.tracks.flatMap((t) => t.notes).map((n) => ({ pitch: n.midi, onset: n.time, offset: n.time + n.duration, velocity: Math.round(n.velocity * 127) }));
    expect(want.length).toBe(35);
    expect(got.notes.length).toBe(35);
    const free = [...got.notes];
    let onsetErr = 0;
    let offsetErr = 0;
    for (const w of want) {
      const i = free.findIndex((n) => n.pitch === w.pitch && Math.abs(n.onset - w.onset) <= 0.002);
      expect(i, `${w.pitch} at ${w.onset.toFixed(3)} s`).toBeGreaterThanOrEqual(0);
      const [n] = free.splice(i, 1);
      expect(n.velocity).toBe(w.velocity);
      onsetErr = Math.max(onsetErr, Math.abs(n.onset - w.onset));
      offsetErr = Math.max(offsetErr, Math.abs(n.offset - w.offset));
    }
    expect(offsetErr).toBeLessThanOrEqual(0.002);
    const cc = midi.tracks.flatMap((t) => t.controlChanges[64] ?? []);
    const pedalErr = Math.max(...got.pedal.flatMap((p, i) => [Math.abs(p.on - cc[2 * i].time), Math.abs(p.off - cc[2 * i + 1].time)]));
    expect(got.pedal.length * 2).toBe(cc.length);
    expect(pedalErr).toBeLessThanOrEqual(0.002);
    expect(got.segments).toBe(5);
    expect(progress).toEqual([1, 2, 3, 4, 5]);
    const ms = Object.fromEntries(Object.entries(times).map(([k, v]) => [k, Math.round(v)]));
    console.log(`two-bar-x4: max onset error ${(onsetErr * 1000).toFixed(2)} ms, offset ${(offsetErr * 1000).toFixed(2)} ms, pedal ${(pedalErr * 1000).toFixed(2)} ms; ${Math.round(got.ms)} ms`, ms);
  }, 600_000);
});
