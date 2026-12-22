import { describe, expect, it } from 'vitest';
import { createVisionSession, type VisionSession } from '../../../src/core/vision/session.ts';
import type { LiveNote, VisionConfig, VisionResult } from '../../../src/core/contracts.ts';
import type { FrameView } from '../../../src/core/frame.ts';
import { cropView, i420Frame, layout, renderFrame, rgbaFrame, toI420, type SynthNote, type SynthStyle } from './signal/synth.ts';
import { scoreBars } from './signal/barEval.ts';

const base: SynthStyle = { width: 800, height: 450, lowest: 21, highest: 108, speed: 220, background: 'static' };

function piece(t0 = 2): SynthNote[] {
  const n: SynthNote[] = [];
  const add = (pitch: number, a: number, b: number, hand: 'L' | 'R') => n.push({ pitch, onset: t0 + a, offset: t0 + b, hand });
  for (let i = 0; i < 12; i++) {
    const t = i * 0.5;
    add(48 + ((i * 5) % 12), t, t + 0.45, 'L');
    add(60 + ((i * 7) % 12), t, t + 0.3, 'R');
    if (i % 3 === 0) add(79 + (i % 4), t + 0.25, t + 0.5, 'R');
  }
  add(72, 6.2, 6.5, 'R');
  add(72, 6.5, 6.8, 'R');
  add(74, 6.2, 6.45, 'R');
  add(74, 6.5, 6.8, 'R');
  return n;
}

interface Drive {
  fps?: number;
  seconds: number;
  format?: 'rgba' | 'i420';
  videoAt?: (t: number) => number;
  repeat?: number;
  config?: Partial<VisionConfig>;
  peek?: { at: number; fn: (s: VisionSession) => void };
}

function drive(style: SynthStyle, notes: SynthNote[], d: Drive): VisionSession {
  const lay = layout(style);
  const s = createVisionSession({ learnSeconds: 3, ...d.config });
  const fps = d.fps ?? 30;
  const rep = d.repeat ?? 1;
  const buf = new Uint8Array(style.width * style.height * 4);
  let yuv: Uint8Array | null = null;
  let peeked = false;
  for (let i = 0; i < d.seconds * fps; i++) {
    renderFrame(style, lay, notes, (d.videoAt ?? ((t) => t))(i / fps), buf);
    if (d.format === 'i420') yuv = toI420(buf, style.width, style.height);
    for (let q = 0; q < rep; q++) {
      const t = i / fps + q / (fps * rep);
      if (!s.wants(t)) continue;
      const full: FrameView = d.format === 'i420' ? i420Frame(yuv as Uint8Array, style.width, style.height) : rgbaFrame(buf, style.width, style.height);
      s.push(cropView(full, s.wantedRect(style.width, style.height)), t);
      if (d.peek && !peeked && t >= d.peek.at) {
        peeked = true;
        d.peek.fn(s);
      }
    }
  }
  return s;
}

function barsOf(s: VisionSession) {
  const res = s.finish();
  const roll = s.roll();
  if (!roll) throw new Error('no roll');
  return { res, roll, est: roll.bars.map((b) => ({ pitch: res.calibration.keys[b.key].midi, onset: b.onset, offset: b.offset, bar: b })) };
}

describe('vision session on synthetic waterfalls', () => {
  const notes = piece();

  it('finds the keyboard, the speed and the bars (RGBA)', () => {
    const s = drive(base, notes, { seconds: 10 });
    const { res, roll, est } = barsOf(s);
    expect(res.calibration.keys.length).toBe(88);
    expect(Math.abs(roll.speed / base.speed - 1)).toBeLessThan(0.003);
    expect(roll.direction).toBe(1);
    const sc = scoreBars(notes, est);
    expect(sc.recall).toBeGreaterThan(0.95);
    expect(sc.precision).toBeGreaterThan(0.95);
    expect(sc.onsetMedianMs).toBeLessThan(6);
    expect(res.timeline.medianFps).toBeGreaterThan(29);
    expect(res.timeline.seconds).toBeGreaterThan(8.6);
  });

  it('gives the same bars from cropped I420 views', { timeout: 180000 }, () => {
    const s = drive(base, notes, { seconds: 10, format: 'i420' });
    const { est } = barsOf(s);
    const sc = scoreBars(notes, est);
    expect(sc.recall).toBeGreaterThan(0.95);
    expect(sc.onsetMedianMs).toBeLessThan(6);
  });

  it('splits repeated notes with and without a gap', () => {
    const s = drive(base, notes, { seconds: 10 });
    const { est } = barsOf(s);
    const at = (pitch: number, t: number) => est.find((b) => b.pitch === pitch && Math.abs(b.onset - t) < 0.02);
    for (const [p, t] of [
      [72, 8.2],
      [72, 8.5],
      [74, 8.2],
      [74, 8.5],
    ]) {
      expect(at(p, t), `${p} at ${t}`).toBeTruthy();
    }
    expect(Math.abs((at(72, 8.2)?.offset ?? 0) - 8.5)).toBeLessThan(0.02);
  });

  it('drops duplicate frames and removes a pause from the timeline', () => {
    const videoAt = (t: number) => (t < 5 ? t : t < 7 ? 5 : t - 2);
    const s = drive(base, notes, { seconds: 12, repeat: 2, videoAt });
    const { res, est } = barsOf(s);
    expect(res.timeline.uniqueFrames).toBeLessThan(0.6 * res.timeline.frames);
    expect(res.timeline.pausedSeconds).toBeGreaterThan(1.8);
    expect(res.timeline.pausedSeconds).toBeLessThan(2.2);
    const sc = scoreBars(notes, est);
    expect(sc.recall).toBeGreaterThan(0.9);
    expect(sc.onsetMedianMs).toBeLessThan(10);
  });

  it('takes a static semi-transparent overlay as background', () => {
    const style: SynthStyle = { ...base, overlay: { x: 400, y: 120, w: 120, h: 90, alpha: 0.6 } };
    const s = drive(style, notes, { seconds: 10 });
    const sc = scoreBars(notes, barsOf(s).est);
    expect(sc.precision).toBeGreaterThan(0.95);
    // known gap, dim black-key bars lose a quarter of their observations
    expect(sc.recall).toBeGreaterThan(0.85);
  });

  it('reads bars that rise away from the keyboard', () => {
    const style: SynthStyle = { ...base, rising: true };
    const s = drive(style, notes, { seconds: 12 });
    const { roll, est } = barsOf(s);
    expect(roll.direction).toBe(-1);
    const sc = scoreBars(notes.filter((n) => n.offset < 11), est);
    expect(sc.recall).toBeGreaterThan(0.9);
    expect(sc.onsetMedianMs).toBeLessThan(10);
  });

  it('divides times by the playback rate', () => {
    const s = drive(base, notes, { seconds: 5, videoAt: (t) => 2 * t, config: { playbackRate: 2, learnSeconds: 3 } });
    const { res, est } = barsOf(s);
    expect(res.timeline.seconds).toBeGreaterThan(8.6);
    const sc = scoreBars(notes, est);
    expect(sc.recall).toBeGreaterThan(0.9);
  });

  it('reports the notes of the last seconds with their hands while it tracks, the ones finish() gives', () => {
    const s = drive(base, notes, { seconds: 10 });
    const live = s.liveNotes?.() ?? null;
    expect(live).not.toBeNull();
    const l = live as LiveNote[];
    expect(l.length).toBeGreaterThan(20);
    const { res } = barsOf(s);
    let matched = 0;
    let hands = 0;
    for (const n of l) {
      const pitch = res.calibration.keys[n.key].midi;
      const f = res.notes.find((x) => x.pitch === pitch && Math.abs(x.onset - n.onset) < 0.03);
      if (!f) continue;
      matched++;
      if (f.hand === n.hand) hands++;
    }
    expect(matched / l.length).toBeGreaterThan(0.9);
    expect(hands / matched).toBeGreaterThan(0.9);
    expect(l.some((n) => n.hand === 'L') && l.some((n) => n.hand === 'R')).toBe(true);
    expect(s.liveNotes?.()).toBeNull();
    const polled = drive(base, notes, { seconds: 10 });
    for (let i = 0; i < 3; i++) polled.liveNotes?.();
    const key = (r: VisionResult) => r.notes.map((n) => `${n.pitch} ${n.onset.toFixed(4)} ${n.offset.toFixed(4)} ${n.hand}`);
    expect(key(polled.finish())).toEqual(key(res));
  });

  it('shows a note still on the keys as an open live note with its hand, before its bar closes', () => {
    const held: SynthNote[] = [...notes, { pitch: 40, onset: 7, offset: 10, hand: 'L' }];
    let seen: LiveNote[] = [];
    const s = drive(base, held, {
      seconds: 8.5,
      peek: { at: 8.35, fn: (ss) => (seen = ss.liveNotes?.() ?? []) },
    });
    const cal = s.finish().calibration;
    const sounding = seen.filter((n) => n.offset >= 8.3).map((n) => ({ pitch: cal.keys[n.key].midi, hand: n.hand }));
    expect(sounding.map((n) => n.pitch)).toContain(40);
    expect(sounding.find((n) => n.pitch === 40)?.hand).toBe('L');
    expect(seen.some((n) => n.hand === 'R')).toBe(true);
  });
});

describe('vision session state', () => {
  it('asks for whole frames while calibrating, then for an even rect', () => {
    const s = createVisionSession();
    expect(s.wants(0)).toBe(true);
    expect(s.wantedRect(800, 450)).toBeNull();
    const lay = layout(base);
    const buf = renderFrame(base, lay, [], 0);
    s.push(rgbaFrame(buf, 800, 450), 0);
    expect(s.calibration()?.keys.length).toBe(88);
    s.wants(0.05);
    const r = s.wantedRect(800, 450);
    expect(r).not.toBeNull();
    if (!r) return;
    expect(r.x % 2 + r.y % 2 + r.w % 2 + r.h % 2).toBe(0);
    expect(r.y + r.h).toBeGreaterThan(lay.hitY);
    expect(r.y).toBeLessThan(0.2 * lay.hitY);
  });

  it('finishes without a keyboard and without throwing', () => {
    const s = createVisionSession();
    const blank = new Uint8Array(320 * 180 * 4).fill(30);
    for (let i = 0; i < 20; i++) if (s.wants(i / 10)) s.push(rgbaFrame(blank, 320, 180), i / 10);
    const res = s.finish();
    expect(res.notes).toEqual([]);
    expect(res.calibration.keys).toEqual([]);
    expect(res.warnings.join(' ')).toContain('no keyboard');
    expect(s.finish()).toBe(res);
  });

  it('recalibrates when the frame size changes', () => {
    const s = createVisionSession();
    const a = renderFrame(base, layout(base), [], 0);
    s.push(rgbaFrame(a, 800, 450), 0);
    const small: SynthStyle = { ...base, width: 640, height: 360 };
    const b = renderFrame(small, layout(small), [], 0.1);
    const st = s.push(rgbaFrame(b, 640, 360), 0.1);
    expect(st.recalibrated).toBe(true);
    expect(st.calibration?.frameWidth).toBe(640);
  });

  it('keeps its memory modest', () => {
    const s = drive(base, piece(), { seconds: 6 });
    expect(s.memoryBytes()).toBeGreaterThan(0);
    expect(s.memoryBytes()).toBeLessThan(40e6);
  });

  it('honours a given calibration and a forced lowest key', () => {
    const lay = layout(base);
    const first = createVisionSession();
    first.push(rgbaFrame(renderFrame(base, lay, [], 0), 800, 450), 0);
    const cal = first.calibration();
    expect(cal).not.toBeNull();
    const given = createVisionSession({ calibration: cal ?? undefined });
    given.push(rgbaFrame(renderFrame(base, lay, [], 0), 800, 450), 0);
    expect(given.calibration()?.lowest).toBe(21);
    const forced = createVisionSession({ lowestKey: 33 });
    forced.push(rgbaFrame(renderFrame(base, lay, [], 0), 800, 450), 0);
    expect(forced.calibration()?.lowest).toBe(33);
  });
});
