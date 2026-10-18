import { describe, expect, it } from 'vitest';
import { createVisionSession, type SessionOptions, type VisionSession } from '../../../src/core/vision/session.ts';
import type { VisionConfig } from '../../../src/core/contracts.ts';
import type { RollImage, RollSegmenter } from '../../../src/core/vision/types.ts';
import { encodeRollImage, ROLL_MAGIC } from '../../../tools/eval/dump-roll.ts';
import { cropView, layout, renderFrame, rgbaFrame, type SynthNote, type SynthStyle } from './signal/synth.ts';

const base: SynthStyle = { width: 800, height: 450, lowest: 21, highest: 108, speed: 220, background: 'static' };

function piece(): SynthNote[] {
  const n: SynthNote[] = [];
  const add = (pitch: number, a: number, b: number) => n.push({ pitch, onset: a, offset: b, hand: pitch < 60 ? 'L' : 'R' });
  for (let i = 0; i < 14; i++) {
    add(48 + ((i * 5) % 12), 1 + i * 0.5, 1.4 + i * 0.5);
    add(64 + ((i * 7) % 12), 1.2 + i * 0.5, 1.5 + i * 0.5);
  }
  return n;
}

function drive(notes: SynthNote[], seconds: number, config: Partial<VisionConfig> = {}, opts?: SessionOptions, videoAt: (t: number) => number = (t) => t): VisionSession {
  const lay = layout(base);
  const s = createVisionSession({ learnSeconds: 3, ...config }, opts);
  const buf = new Uint8Array(base.width * base.height * 4);
  for (let i = 0; i < seconds * 30; i++) {
    const t = i / 30;
    if (!s.wants(t)) continue;
    renderFrame(base, lay, notes, videoAt(t), buf);
    s.push(cropView(rgbaFrame(buf, base.width, base.height), s.wantedRect(base.width, base.height)), t);
  }
  return s;
}

const dist = (a: Float32Array, i: number, b: number[]) => Math.hypot(a[i] - b[0], a[i + 1] - b[1], a[i + 2] - b[2]);

function laneBackground(img: RollImage, k: number, notes: SynthNote[], midi: number): number[] {
  const acc = [[], [], []] as number[][];
  for (let u = 0; u < img.bins; u++) {
    const t = (u + 0.5) * img.dt + img.t0;
    if (img.observed[u * img.nKeys + k] < 0.9) continue;
    if (notes.some((n) => n.pitch === midi && t > n.onset - 0.15 && t < n.offset + 0.15)) continue;
    for (let c = 0; c < 3; c++) acc[c].push(img.lab[(u * img.nKeys + k) * 3 + c]);
  }
  return acc.map((a) => a.sort((x, y) => x - y)[a.length >> 1]);
}

describe('roll image', () => {
  const notes = piece();
  const s = drive(notes, 9.5, {}, { rollImage: true });
  const res = s.finish();
  const img = s.rollImage() as RollImage;
  const keyOf = (midi: number) => res.calibration.keys.findIndex((k) => k.midi === midi);

  it('covers the timeline in uniform bins of every key', () => {
    expect(img).not.toBeNull();
    expect(img.nKeys).toBe(88);
    expect(img.dt).toBeCloseTo(1 / 60, 9);
    expect(img.lab.length).toBe(img.bins * img.nKeys * 3);
    expect(img.keyLab.length).toBe(img.bins * img.nKeys * 3);
    expect(img.observed.length).toBe(img.bins * img.nKeys);
    expect(img.laneOccluded.length).toBe(88);
    expect(img.bins * img.dt).toBeGreaterThan(res.timeline.seconds);
    const mid = Math.round(5 / img.dt) * img.nKeys;
    let obs = 0;
    for (let k = 0; k < img.nKeys; k++) obs += img.observed[mid + k];
    expect(obs / img.nKeys).toBeGreaterThan(0.95);
  });

  it('shows the bars in their lanes and the lit keys at the same bins', () => {
    let inside = 0;
    let outside = 0;
    let lit = 0;
    let checked = 0;
    for (const n of notes) {
      const k = keyOf(n.pitch);
      const bgLab = laneBackground(img, k, notes, n.pitch);
      const idle: number[] = [];
      for (let c = 0; c < 3; c++) idle.push(img.keyLab[(Math.round(0.6 / img.dt) * img.nKeys + k) * 3 + c]);
      const u = Math.floor((n.onset + n.offset) / 2 / img.dt);
      const i = (u * img.nKeys + k) * 3;
      checked++;
      if (dist(img.lab, i, bgLab) > 0.08) inside++;
      if (dist(img.keyLab, i, idle) > 0.08) lit++;
      const before = Math.floor((n.onset - 0.08) / img.dt);
      if (!notes.some((m) => m.pitch === n.pitch && m.offset > n.onset - 0.2 && m.onset < n.onset)) {
        if (dist(img.lab, (before * img.nKeys + k) * 3, bgLab) < 0.04) outside++;
      } else outside++;
    }
    expect(inside / checked).toBeGreaterThan(0.95);
    expect(outside / checked).toBeGreaterThan(0.95);
    expect(lit / checked).toBeGreaterThan(0.95);
  });

  it('is null unless asked for', { timeout: 180000 }, () => {
    const t = drive(notes.slice(0, 6), 4);
    t.finish();
    expect(t.rollImage()).toBeNull();
  });

  it('round-trips through the dump format', () => {
    const bytes = encodeRollImage(img, { video: 'x.mp4', notes: res.notes });
    expect(new TextDecoder().decode(bytes.subarray(0, 4))).toBe(ROLL_MAGIC);
    const n = new DataView(bytes.buffer, bytes.byteOffset).getUint32(4, true);
    const head = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + n)));
    expect(head.bins).toBe(img.bins);
    expect(head.notes.length).toBe(res.notes.length);
    const lab = head.arrays.find((a: { name: string }) => a.name === 'lab');
    expect(lab.offset % 16).toBe(0);
    expect(lab.offset).toBeGreaterThanOrEqual(8 + n);
    const back = new Float32Array(bytes.slice(lab.offset, lab.offset + lab.bytes).buffer);
    expect(back.length).toBe(img.lab.length);
    let same = true;
    for (let i = 0; i < back.length; i++) if (!(back[i] === img.lab[i] || (back[i] !== back[i] && img.lab[i] !== img.lab[i]))) same = false;
    expect(same).toBe(true);
    const occ = head.arrays.find((a: { name: string }) => a.name === 'laneOccluded');
    expect(occ.offset + occ.bytes).toBeLessThanOrEqual(bytes.byteLength);
  });
});

describe('finishAsync', () => {
  const notes = piece().filter((n) => n.onset < 6);

  it('uses the learned segmenter and its image', { timeout: 180000 }, async () => {
    let seen: RollImage | null = null;
    const segmenter: RollSegmenter = async (input) => {
      seen = input.image;
      return { notes: [{ pitch: 60, onset: 1, offset: 2, onsetSigma: 0.01, offsetSigma: 0.01, hand: 'R', handConfidence: 1, cluster: 0, confidence: 0.9, velocity: null, evidence: { bar: true, keys: false, audio: false }, flags: [] }], clusters: [], colorScheme: 'single', warnings: ['learned'] };
    };
    const s = drive(notes, 7, { segmenter }, { learned: 'replace' });
    const res = await s.finishAsync({ pitchShift: 12 });
    expect(seen).not.toBeNull();
    expect((seen as unknown as RollImage).bins).toBe((s.rollImage() as RollImage).bins);
    expect(res.notes.map((n) => n.pitch)).toEqual([72]);
    expect(res.warnings).toContain('learned');
    expect(res.speed).toBeGreaterThan(200);
    expect(res.timeline.uniqueFrames).toBeGreaterThan(150);
    expect(await s.finishAsync()).toBe(res);
    expect(s.finish()).toBe(res);
  });

  it('splits classical notes at the learned re-strikes by default', { timeout: 180000 }, async () => {
    const learned = (pitch: number, onset: number, offset: number) => ({ pitch, onset, offset, onsetSigma: 0.004, offsetSigma: 0.004, hand: 'L' as const, handConfidence: 1, cluster: 0, confidence: 0.95, velocity: null, evidence: { bar: true, keys: true, audio: false }, flags: [] });
    const segmenter: RollSegmenter = async () => ({ notes: [learned(48, 0.995, 1.2), learned(48, 1.2, 1.4), learned(90, 3, 3.5)], clusters: [], colorScheme: 'single', warnings: ['learned'] });
    const hybrid = await drive(notes, 7, { segmenter }).finishAsync();
    const classical = drive(notes, 7).finish();
    expect(hybrid.notes.length).toBe(classical.notes.length + 1);
    const c48 = hybrid.notes.filter((n) => n.pitch === 48 && n.onset < 1.5);
    expect(c48.length).toBe(2);
    expect(Math.abs(c48[0].onset - 1)).toBeLessThan(0.02);
    expect(c48[1].onset).toBeCloseTo(1.2, 5);
    expect(c48[1].flags).toContain('restrike');
    expect(hybrid.notes.some((n) => n.pitch === 90)).toBe(false);
    expect(hybrid.clusters).toEqual(classical.clusters);
    expect(hybrid.warnings.join(' ')).toContain('learned re-strikes split 1 notes into 2');
  });

  it('falls back to the classical notes when the segmenter fails', { timeout: 180000 }, async () => {
    const segmenter: RollSegmenter = () => Promise.reject(new Error('no model'));
    const a = await drive(notes, 7, { segmenter }).finishAsync();
    const b = drive(notes, 7).finish();
    expect(a.notes.length).toBe(b.notes.length);
    expect(a.notes.map((n) => n.pitch)).toEqual(b.notes.map((n) => n.pitch));
    expect(a.warnings.join(' ')).toContain('learned segmenter failed (no model)');
  });

  it('is finish() without a segmenter', { timeout: 180000 }, async () => {
    const s = drive(notes, 7);
    const res = await s.finishAsync();
    expect(res.notes.length).toBeGreaterThan(10);
    expect(s.finish()).toBe(res);
  });
});

describe('file mode', () => {
  const notes = piece();
  const videoAt = (t: number) => (t < 2.5 ? t : t < 4 ? 2.5 : t < 7 ? t - 1.5 : t + 0.5);

  it('never cuts time or flushes the roll for still frames and jumps', { timeout: 180000 }, () => {
    const cap = drive(notes, 9.5, {}, undefined, videoAt).finish();
    const file = drive(notes, 9.5, { source: 'file' }, undefined, videoAt).finish();
    expect(cap.timeline.pausedSeconds).toBeGreaterThan(1.4);
    expect(file.timeline.pausedSeconds).toBe(0);
    expect(file.timeline.seeks).toBe(0);
    expect(file.timeline.seconds).toBeGreaterThan(cap.timeline.seconds + 1.3);
    const late = file.notes.filter((n) => n.onset > 5 && n.onset < 7.5);
    const truth = notes.filter((n) => n.onset > 3.5 && n.onset < 6);
    expect(late.length).toBeGreaterThan(0.8 * truth.length);
  });

  it('keeps away detection', { timeout: 180000 }, () => {
    const lay = layout(base);
    const s = createVisionSession({ learnSeconds: 3, source: 'file' });
    const size = base.width * base.height * 4;
    const buf = new Uint8Array(size);
    const noise = new Uint8Array(size + 4096);
    let seed = 7;
    for (let i = 0; i < noise.length; i++) {
      seed = (seed * 1103515245 + 12345) >>> 0;
      noise[i] = seed >>> 24;
    }
    const phases = new Set<string>();
    for (let i = 0; i < 9 * 30; i++) {
      const t = i / 30;
      if (!s.wants(t)) continue;
      const away = t > 5.5 && t < 7;
      if (!away) renderFrame(base, lay, notes, t, buf);
      const img = away ? noise.subarray((i * 388) % 4096 & ~3, ((i * 388) % 4096 & ~3) + size) : buf;
      phases.add(s.push(cropView(rgbaFrame(img, base.width, base.height), s.wantedRect(base.width, base.height)), t).phase);
    }
    const res = s.finish();
    expect(phases.has('away')).toBe(true);
    expect(phases.has('paused')).toBe(false);
    expect(res.timeline.awaySeconds).toBeGreaterThan(1);
  });
});
