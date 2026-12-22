import type { BarGrid } from './key.ts';
import { barCount, barOf } from './key.ts';

export type Sign = 'G' | 'F';

export interface ClefNote {
  staff: 1 | 2;
  voice: 1 | 2;
  pitch: number;
  start: number;
  end: number;
  // C4 = 28
  pos: number;
}

export interface ClefParams {
  change: number;
  shortRun: number;
  away: number;
  awayEmpty: number;
}

export const DEFAULT_CLEF_PARAMS: ClefParams = { change: 5, shortRun: 4, away: 0.3, awayEmpty: 0.05 };

// bottom line: E4 treble, G2 bass
const BOTTOM: Record<Sign, number> = { G: 30, F: 18 };

export function ledgerLines(pos: number, sign: Sign): number {
  const lo = BOTTOM[sign];
  const hi = lo + 8;
  if (pos < lo) return Math.floor((lo - pos) / 2);
  if (pos > hi) return Math.floor((pos - hi) / 2);
  return 0;
}

const ledgerCost = (l: number) => (l <= 2 ? [0, 0.05, 0.25][l] : 1 + 1.5 * (l - 3) + 0.5 * (l - 3) * (l - 3));

function byBar(notes: ClefNote[], grid: BarGrid, staff: 1 | 2): ClefNote[][] {
  const bars = Array.from({ length: barCount(grid) }, () => [] as ClefNote[]);
  for (const n of notes) {
    if (n.staff !== staff) continue;
    for (let b = barOf(grid, n.start); b < bars.length && grid.starts[b] < n.end; b++) bars[b].push(n);
  }
  return bars;
}

export function clefPath(notes: ClefNote[], grid: BarGrid, staff: 1 | 2, p: ClefParams = DEFAULT_CLEF_PARAMS): Sign[] {
  const bars = byBar(notes, grid, staff);
  const home: Sign = staff === 1 ? 'G' : 'F';
  const signs: Sign[] = ['G', 'F'];
  const cost = bars.map((ns) =>
    signs.map((s) => {
      let c = s === home ? 0 : ns.length ? p.away : p.awayEmpty;
      for (const n of ns) c += ledgerCost(ledgerLines(n.pos, s));
      return c;
    }),
  );
  const T = bars.length;
  if (!T) return [];
  // state = sign * 2 + (run length is 1 ? 1 : 0)
  let d = [cost[0][0], Infinity, cost[0][1], Infinity];
  const back: Int8Array[] = [];
  for (let t = 1; t < T; t++) {
    const nd = [Infinity, Infinity, Infinity, Infinity];
    const bp = new Int8Array(4);
    for (let prev = 0; prev < 4; prev++) {
      if (!Number.isFinite(d[prev])) continue;
      const ps = prev >> 1;
      const short = prev & 1;
      for (let s = 0; s < 2; s++) {
        const st = s === ps ? s * 2 : s * 2 + 1;
        const v = d[prev] + (s === ps ? 0 : p.change + (short ? p.shortRun : 0)) + cost[t][s];
        if (v < nd[st]) {
          nd[st] = v;
          bp[st] = prev;
        }
      }
    }
    d = nd;
    back.push(bp);
  }
  d[1] += p.shortRun;
  d[3] += p.shortRun;
  let st = d.indexOf(Math.min(...d));
  const out = new Array<Sign>(T);
  for (let t = T - 1; t >= 0; t--) {
    out[t] = signs[st >> 1];
    if (t > 0) st = back[t - 1][st];
  }
  return out;
}

export interface Ottava {
  staff: 1 | 2;
  start: number;
  end: number;
  shift: 8 | -8;
}

export interface OttavaOptions {
  twoVoices?: boolean;
}

export interface OttavaParams {
  onset: number;
  span: number;
  barLine: number;
  wrongSide: number;
  rest: number;
}

export const DEFAULT_OTTAVA_PARAMS: OttavaParams = { onset: 0.5, span: 4, barLine: 0.3, wrongSide: 2, rest: 4 };

// no span starts or stops where the staff has a voice 2, see markOttavas in engrave/layout.ts
export function ottavas(notes: ClefNote[], grid: BarGrid, clefs: Record<1 | 2, Sign[]>, opts: OttavaOptions = {}, p: OttavaParams = DEFAULT_OTTAVA_PARAMS): Ottava[] {
  const out: Ottava[] = [];
  const bars = barCount(grid);
  if (!bars) return out;
  const isBar = new Set(grid.starts);
  for (const staff of [1, 2] as const) {
    const own = notes.filter((n) => n.staff === staff && n.end > n.start).sort((a, b) => a.start - b.start || a.end - b.end);
    if (!own.length) continue;
    const twoVoice = new Array<boolean>(bars).fill(false);
    for (const n of own) if (n.voice === 2) for (let b = barOf(grid, n.start); b < bars && grid.starts[b] < n.end; b++) twoVoice[b] = true;
    const sounding: [number, number][] = [];
    for (const n of own) {
      const last = sounding[sounding.length - 1];
      if (last && n.start < last[1]) last[1] = Math.max(last[1], n.end);
      else sounding.push([n.start, n.end]);
    }
    const across = (t: number) => {
      let lo = 0;
      let hi = sounding.length - 1;
      while (lo < hi) {
        const m = (lo + hi + 1) >> 1;
        if (sounding[m][0] < t) lo = m;
        else hi = m - 1;
      }
      return sounding[lo][0] < t && t < sounding[lo][1];
    };
    const cuts = [...new Set([...grid.starts, ...own.flatMap((n) => [n.start, n.end])])]
      .filter((t) => t >= grid.starts[0] && t <= grid.starts[bars] && !across(t) && (isBar.has(t) || !twoVoice[barOf(grid, t)]))
      .sort((a, b) => a - b);
    for (const shift of [8, -8] as const) {
      const sign: Sign = shift === 8 ? 'G' : 'F';
      const steps = shift === 8 ? 7 : -7;
      const lines = (pos: number) => ledgerLines(pos, sign);
      const farSide = (pos: number) => (shift === 8 ? pos < BOTTOM[sign] : pos > BOTTOM[sign] + 8);
      const gains: (number | null)[] = [];
      for (let k = 0, i = 0; k + 1 < cuts.length; k++) {
        const a = cuts[k];
        const z = cuts[k + 1];
        let ok = true;
        for (let b = barOf(grid, a); b < bars && grid.starts[b] < z; b++) if (clefs[staff][b] !== sign || (twoVoice[b] && !opts.twoVoices)) ok = false;
        let g = 0;
        let onset = NaN;
        for (; i < own.length && own[i].start < z; i++) {
          const n = own[i];
          if (n.start < a) continue;
          const moved = n.pos - steps;
          if (farSide(moved) && lines(moved) > p.wrongSide) ok = false;
          g += ledgerCost(lines(n.pos)) - ledgerCost(lines(moved));
          if (n.start !== onset) g -= p.onset;
          onset = n.start;
        }
        if (Number.isNaN(onset)) {
          const b = barOf(grid, a);
          g -= (p.rest * (z - a)) / (grid.starts[b + 1] - grid.starts[b]);
        }
        gains.push(ok ? g : null);
      }
      const K = gains.length;
      const bonus = (k: number) => (isBar.has(cuts[k]) ? p.barLine : 0);
      const best = [new Float64Array(K + 1), new Float64Array(K + 1)];
      const from = [new Int8Array(K + 1), new Int8Array(K + 1)];
      best[1][0] = -Infinity;
      for (let k = 0; k < K; k++) {
        const g = gains[k];
        const closed = best[1][k] + bonus(k);
        best[0][k + 1] = Math.max(best[0][k], closed);
        from[0][k + 1] = best[0][k] >= closed ? 0 : 1;
        if (g === null) {
          best[1][k + 1] = -Infinity;
          continue;
        }
        const open = best[0][k] - p.span + bonus(k);
        const stay = best[1][k];
        best[1][k + 1] = Math.max(open, stay) + g - 1e-9;
        from[1][k + 1] = stay >= open ? 1 : 0;
      }
      let s = best[1][K] + bonus(K) > best[0][K] ? 1 : 0;
      let end = cuts[K];
      for (let k = K; k > 0; k--) {
        const prev = from[s][k];
        if (s === 1 && prev === 0) out.push({ staff, start: cuts[k - 1], end, shift });
        if (s === 0 && prev === 1) end = cuts[k - 1];
        s = prev;
      }
    }
  }
  return out.sort((a, b) => a.start - b.start || a.staff - b.staff);
}
