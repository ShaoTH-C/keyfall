import { TPQ } from '../contracts.ts';
import type { ArrangeContext } from '../contracts.ts';

export const mod = (a: number, m: number): number => ((a % m) + m) % m;

export interface Grid {
  bar: number;
  beat: number;
  pickup: number;
  origin: number;
  partial: boolean;
  compound: boolean;
  barOf(t: number): number;
  barStart(b: number): number;
  strongUnit: number;
  weight(t: number): number;
  // a note struck at t and held past this is syncopated
  syncEnd(t: number): number;
  seconds(t: number): number;
  bpm(from: number, to: number): number;
}

export function makeGrid(ctx: ArrangeContext): Grid {
  const bar = Math.max(1, Math.round(ctx.barTicks));
  const beat = ctx.beatTicks > 0 ? ctx.beatTicks : TPQ;
  const pickup = Math.max(0, Math.round(ctx.pickupTicks));
  const part = pickup % bar;
  const origin = part - pickup;
  const partial = part > 0;
  const compound = beat === 1.5 * TPQ;
  const beats = Math.round(bar / beat);
  const div = compound ? beat / 3 : beat / 2;

  const tempos = ctx.tempos.filter((x) => Number.isFinite(x.tick) && Number.isFinite(x.bpm) && x.bpm > 0).sort((a, b) => a.tick - b.tick);
  if (!tempos.length) tempos.push({ tick: 0, bpm: 120 });
  const segs: { tick: number; sec: number; spt: number }[] = [];
  for (const x of tempos) {
    const spt = 60 / (x.bpm * TPQ);
    const prev = segs[segs.length - 1];
    const sec = prev ? prev.sec + (x.tick - prev.tick) * prev.spt : 0;
    if (prev && prev.tick === x.tick) prev.spt = spt;
    else segs.push({ tick: x.tick, sec, spt });
  }
  const segAt = (t: number) => {
    let lo = 0;
    let hi = segs.length - 1;
    while (lo < hi) {
      const m = (lo + hi + 1) >> 1;
      if (segs[m].tick <= t) lo = m;
      else hi = m - 1;
    }
    return segs[lo];
  };

  const strongUnit = beats >= 4 && beats % 2 === 0 ? bar / 2 : bar;
  const weight = (t: number): number => {
    const pos = mod(t - origin, bar);
    if (pos === 0) return 1;
    if (beats >= 4 && beats % 2 === 0 && pos * 2 === bar) return 0.8;
    if (pos % beat === 0) return 0.6;
    if (pos % div === 0) return 0.4;
    if (!compound && pos % (beat / 3) === 0) return 0.3;
    if (pos % (div / 2) === 0) return 0.2;
    return 0.1;
  };

  return {
    bar,
    beat,
    pickup,
    origin,
    partial,
    compound,
    barOf: (t) => (t < origin ? 0 : (partial ? 1 : 0) + Math.floor((t - origin) / bar)),
    barStart: (b) => (partial ? (b === 0 ? -pickup : origin + (b - 1) * bar) : origin + b * bar),
    strongUnit,
    weight,
    syncEnd(t) {
      const w = weight(t);
      if (w >= 0.8) return Infinity;
      const unit = w < 0.6 ? beat : strongUnit;
      return t - mod(t - origin, unit) + unit;
    },
    seconds(t) {
      const s = segAt(t);
      return s.sec + (t - s.tick) * s.spt;
    },
    bpm(from, to) {
      if (!(to > from)) return 60 / (segAt(from).spt * TPQ);
      const parts: { bpm: number; len: number }[] = [];
      for (let i = 0; i < segs.length; i++) {
        const a = Math.max(from, i === 0 ? -Infinity : segs[i].tick);
        const b = Math.min(to, i + 1 < segs.length ? segs[i + 1].tick : Infinity);
        if (b > a) parts.push({ bpm: 60 / (segs[i].spt * TPQ), len: b - a });
      }
      parts.sort((x, y) => x.bpm - y.bpm);
      const half = parts.reduce((s, p) => s + p.len, 0) / 2;
      let acc = 0;
      for (const p of parts) {
        acc += p.len;
        if (acc >= half) return p.bpm;
      }
      return parts[parts.length - 1].bpm;
    },
  };
}
