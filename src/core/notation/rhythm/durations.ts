import { lowerBound, median } from './stats.ts';

export interface DurationInput {
  start: ArrayLike<number>;
  end: ArrayLike<number>;
  upper: ArrayLike<boolean>;
  pitch: ArrayLike<number>;
}

export interface DurationResult {
  end: Int32Array;
  // NaN at the end of a stream
  next: Float64Array;
}

export function snapDurations(
  d: DurationInput,
  unit: number,
  snap: (pos: number, i: number) => number,
  minDur: (start: number, i: number) => number,
  unify = false,
): DurationResult {
  const n = d.start.length;
  const onsets = [new Set<number>(), new Set<number>()];
  for (let i = 0; i < n; i++) onsets[d.upper[i] ? 1 : 0].add(d.start[i]);
  const lists = onsets.map((s) => Float64Array.from(s).sort());
  const nextOnset = new Float64Array(n);
  const ratios: number[] = [];
  for (let i = 0; i < n; i++) {
    const l = lists[d.upper[i] ? 1 : 0];
    const j = lowerBound(l, d.start[i] + 0.5);
    nextOnset[i] = j < l.length ? l[j] : NaN;
    const ioi = nextOnset[i] - d.start[i];
    if (ioi > 0 && ioi <= 2 * unit) {
      const r = (d.end[i] - d.start[i]) / ioi;
      if (r >= 0.5 && r <= 1.1) ratios.push(r);
    }
  }
  const gate = ratios.length >= 8 ? Math.min(1, Math.max(0.6, median(ratios))) : 1;
  const samePitch = new Map<number, number[]>();
  for (let i = 0; i < n; i++) {
    const l = samePitch.get(d.pitch[i]) ?? [];
    l.push(d.start[i]);
    samePitch.set(d.pitch[i], l);
  }
  for (const l of samePitch.values()) l.sort((a, b) => a - b);
  const out = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const s = d.start[i];
    const corr = s + (d.end[i] - s) / gate;
    const nx = nextOnset[i];
    let e: number;
    if (Number.isFinite(nx)) {
      const ioi = nx - s;
      const quantum = unit / 4;
      const tol = Math.max(0.15 * ioi, Math.min(ioi / 2, quantum / 2));
      if (Math.abs(corr - nx) <= tol) e = nx;
      else {
        e = snap(corr, i);
        if (corr < nx && e > nx) e = nx;
      }
    } else e = snap(corr, i);
    const l = samePitch.get(d.pitch[i])!;
    const j = lowerBound(l, s + 0.5);
    if (j < l.length) e = Math.min(e, l[j]);
    out[i] = Math.max(s + minDur(s, i), e);
  }
  if (unify) unifyChords(d, out, nextOnset, samePitch);
  return { end: out, next: nextOnset };
}

function unifyChords(d: DurationInput, out: Int32Array, nextOnset: Float64Array, samePitch: Map<number, number[]>): void {
  const groups = new Map<string, number[]>();
  for (let i = 0; i < out.length; i++) {
    const k = `${d.upper[i] ? 1 : 0}:${d.start[i]}`;
    const g = groups.get(k);
    if (g) g.push(i);
    else groups.set(k, [i]);
  }
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    let top = -Infinity;
    const votes = new Map<number, number>();
    for (const i of g) {
      top = Math.max(top, out[i]);
      votes.set(out[i], (votes.get(out[i]) ?? 0) + 1);
    }
    // the last chord is shaped by the ritardando or fermata and keeps its own values
    if (votes.size < 2 || !(top <= nextOnset[g[0]])) continue;
    let end = top;
    let most = 0;
    for (const [e, c] of votes) {
      if (c > most || (c === most && e > end)) {
        end = e;
        most = c;
      }
    }
    for (const i of g) {
      const l = samePitch.get(d.pitch[i])!;
      const j = lowerBound(l, d.start[i] + 0.5);
      out[i] = j < l.length ? Math.min(end, l[j]) : end;
    }
  }
}
