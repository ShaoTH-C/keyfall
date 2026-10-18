import type { Segment } from './fit.ts';

export interface TempoContext {
  segments: Segment[];
  q: ArrayLike<number>;
  t: ArrayLike<number>;
  quarter: number;
  pu: number;
  origin: number;
  beat: number;
  beatTicks: number;
  barTicks: number;
  endTick: number;
  noisy: boolean;
  firstTick: number;
}

// a faster last segment with few onsets is held closing chords fitted as a tempo
const MIN_ONSETS = 8;

export function tempoMap(c: TempoContext): { tick: number; bpm: number }[] {
  const qpp = c.quarter / c.pu;
  const segs: { tick: number; bpm: number; n: number }[] = [];
  for (const s of c.segments) {
    let n = 0;
    for (let i = 0; i < c.q.length; i++) if (c.q[i] >= s.from && c.q[i] < s.to) n++;
    if (!(s.p > 0)) continue;
    let bpm = 60 / (s.p * qpp);
    if (!c.noisy) {
      const snapped = Math.round(bpm * 2) / 2;
      bpm = sse(c, s, s.p) * 1.1 + 1e-7 >= sse(c, s, 60 / (snapped * qpp)) ? snapped : Math.round(bpm * 100) / 100;
    } else bpm = Math.round(bpm);
    const raw = ((s.from * c.pu - c.origin) / c.beat) * c.beatTicks;
    const tick = segs.length ? Math.round(raw / c.beatTicks) * c.beatTicks : c.firstTick;
    if (segs.length && tick <= segs[segs.length - 1].tick) {
      segs[segs.length - 1].n += n;
      continue;
    }
    segs.push({ tick, bpm, n });
  }
  if (!segs.length) return [{ tick: c.firstTick, bpm: 120 }];
  const span = (i: number) => (i + 1 < segs.length ? segs[i + 1].tick : c.endTick) - segs[i].tick;
  const minSpan = Math.min(c.barTicks, 4 * c.beatTicks);
  const closing = (i: number) => i > 0 && i === segs.length - 1 && segs[i].n < MIN_ONSETS && segs[i].bpm > segs[i - 1].bpm;
  const weak = (i: number) => span(i) < minSpan || closing(i);
  while (segs.length > 1) {
    let k = -1;
    for (let i = 0; i < segs.length; i++) if (weak(i) && (k < 0 || span(i) < span(k))) k = i;
    if (k < 0) break;
    const prev = segs[k - 1];
    const next = segs[k + 1];
    if (!prev || (next && Math.abs(next.bpm - segs[k].bpm) < Math.abs(prev.bpm - segs[k].bpm))) {
      next.tick = segs[k].tick;
      next.n += segs[k].n;
    } else prev.n += segs[k].n;
    segs.splice(k, 1);
  }
  const tol = c.noisy ? 0.02 : 0.01;
  const out: { tick: number; bpm: number; span: number }[] = [];
  segs.forEach((s, i) => {
    const last = out[out.length - 1];
    if (last && Math.abs(s.bpm - last.bpm) <= tol * last.bpm) {
      if (span(i) > last.span) last.bpm = s.bpm;
      last.span += span(i);
    } else out.push({ ...s, span: span(i) });
  });
  out[0].tick = c.firstTick;
  return out.map(({ tick, bpm }) => ({ tick, bpm }));
}

function sse(c: TempoContext, s: Segment, p: number): number {
  let n = 0;
  let mean = 0;
  for (let i = 0; i < c.q.length; i++) {
    if (c.q[i] < s.from || c.q[i] >= s.to) continue;
    mean += c.t[i] - p * c.q[i];
    n++;
  }
  if (!n) return 0;
  mean /= n;
  let e = 0;
  for (let i = 0; i < c.q.length; i++) {
    if (c.q[i] < s.from || c.q[i] >= s.to) continue;
    e += (c.t[i] - mean - p * c.q[i]) ** 2;
  }
  return e;
}
