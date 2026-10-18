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

export function ottavas(notes: ClefNote[], grid: BarGrid, clefs: Record<1 | 2, Sign[]>, opts: OttavaOptions = {}): Ottava[] {
  const out: Ottava[] = [];
  for (const staff of [1, 2] as const) {
    const bars = byBar(notes, grid, staff);
    for (const shift of [8, -8] as const) {
      const sign: Sign = shift === 8 ? 'G' : 'F';
      const steps = shift === 8 ? 7 : -7;
      const lines = (pos: number) => ledgerLines(pos, sign);
      const wrong = (pos: number) => (shift === 8 ? pos - steps < BOTTOM[sign] : pos - steps > BOTTOM[sign] + 8);
      const gain = (b: number) => bars[b].reduce((s, n) => s + ledgerCost(lines(n.pos)) - ledgerCost(lines(n.pos - steps)), 0);
      const usable = (b: number) => clefs[staff][b] === sign && (opts.twoVoices || !bars[b].some((n) => n.voice === 2));
      const kind = bars.map((ns, b) => {
        if (!usable(b)) return 'no';
        if (!ns.length) return 'empty';
        const ps = ns.map((n) => n.pitch).sort((a, b) => a - b);
        const lo = ps[0];
        const hi = ps[ps.length - 1];
        const mid = ps[(ps.length - 1) >> 1];
        const strong = ps.length >= 3 && (shift === 8 ? lo >= 79 && (mid >= 88 || hi >= 96) : hi <= 43 && (mid <= 33 || lo <= 28));
        if (strong) return 'strong';
        const far = ns.filter((n) => lines(n.pos) >= 4 && (shift === 8 ? n.pos > BOTTOM[sign] + 8 : n.pos < BOTTOM[sign])).length;
        if (far >= 2 && ns.every((n) => !wrong(n.pos) || lines(n.pos - steps) <= 2) && gain(b) > 0) return 'far';
        return (shift === 8 ? lo >= 76 && mid >= 84 : hi <= 47 && mid <= 38) ? 'weak' : 'no';
      });
      const extreme = (b: number) => bars[b].some((n) => (shift === 8 ? n.pitch >= 96 : n.pitch <= 28));
      const crosses = (tick: number) => bars.some((ns) => ns.some((n) => n.start < tick && n.end > tick));
      let taken = 0;
      for (let b = 0; b < kind.length; ) {
        if (kind[b] === 'no') {
          b++;
          continue;
        }
        let e = b;
        while (e < kind.length && kind[e] !== 'no') e++;
        let a = b;
        let z = e;
        while (a < z && kind[a] === 'empty') a++;
        while (z > a && kind[z - 1] === 'empty') z--;
        while (z < kind.length && crosses(grid.starts[z]) && usable(z) && gain(z) > 0) z++;
        while (a > taken && crosses(grid.starts[a]) && usable(a - 1) && gain(a - 1) > 0) a--;
        for (;;) {
          while (a < z && kind[a] === 'empty') a++;
          while (z > a && kind[z - 1] === 'empty') z--;
          if (a >= z) break;
          if (crosses(grid.starts[a])) {
            a++;
            continue;
          }
          if (crosses(grid.starts[z])) {
            z--;
            continue;
          }
          break;
        }
        const span = kind.slice(a, z);
        const anyExtreme = span.some((_, k) => extreme(a + k));
        const qualifies = span.includes('strong') || span.includes('far') || anyExtreme;
        if (a < z && qualifies && (z - a >= 2 || extreme(a) || kind[a] === 'far')) {
          out.push({ staff, start: grid.starts[a], end: grid.starts[z], shift });
          taken = z;
        }
        b = Math.max(e, z);
      }
    }
  }
  return out;
}
