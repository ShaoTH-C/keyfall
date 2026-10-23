const EPS = 1e-6;
const TOL = 0.01;
// [main measures, check measures, bonus]
const STEPS: [number, number, number][] = [
  [1, 1, 0],
  [1, 0, 0],
  [0, 1, 0],
  [2, 1, -0.5],
  [1, 2, -0.5],
];
const BAND = 8;
const CELLS = 1 << 20;

export const OMR_SOFTWARE = /\b(?:copisteria|audiveris|homr|oemer)\b/i;

export interface OmrLengths {
  lengths: number[];
  padded: number;
  inner: boolean[];
  over: boolean[];
  under: boolean[];
}

export function omrLengths(content: number[], bar: number, pickup: number, implicit: boolean[]): OmrLengths {
  const n = content.length;
  const eq = (a: number, b: number) => Math.abs(a - b) < EPS;
  const short = (i: number) => i > 0 && i < n - 1 && content[i] > EPS && content[i] < bar - EPS;
  const inner = content.map(() => false);
  const paired = content.map(() => false);
  for (let i = 1; i + 1 < n; i++) {
    if (!short(i) || !short(i + 1) || !eq(content[i] + content[i + 1], bar)) continue;
    paired[i] = paired[i + 1] = inner[i + 1] = true;
    i++;
  }
  const over = content.map((c) => c > bar + EPS);
  const under = content.map(() => false);
  let padded = 0;
  const lengths = content.map((c, i) => {
    if (over[i] || c > bar - EPS) return bar;
    if (i === 0 && pickup > 0) {
      under[i] = !implicit[i];
      return pickup;
    }
    if (i === n - 1 && c > EPS) {
      under[i] = !eq(pickup + c, bar);
      return c;
    }
    if (paired[i]) return c;
    under[i] = true;
    if (c > EPS) padded++;
    return bar;
  });
  return { lengths, padded, inner, over, under };
}

export interface Head {
  pos: number;
  dur: number;
  pitch: number;
  staff: number;
}

export interface WrittenBar {
  heads: Head[];
  len: number;
}

interface PartNotes {
  notes: { m: number; pos: number; dur: number; pitch: number; staff: number; tieStart: boolean; tieStop: boolean }[];
  content: number[];
  staves: number;
}

export function writtenBars(parts: PartNotes[]): WrittenBar[] {
  const count = Math.max(0, ...parts.map((p) => p.content.length));
  const bars: WrittenBar[] = Array.from({ length: count }, (_, m) => ({ heads: [], len: Math.max(0, ...parts.map((p) => p.content[m] ?? 0)) }));
  let base = 0;
  for (const p of parts) {
    const open = new Set<number>();
    for (const n of p.notes) {
      const continues = n.tieStop && open.has(n.pitch);
      if (n.tieStart) open.add(n.pitch);
      else if (continues) open.delete(n.pitch);
      if (!continues) bars[n.m].heads.push({ pos: n.pos, dur: n.dur, pitch: n.pitch, staff: base + n.staff });
    }
    base += p.staves;
  }
  return bars;
}

interface Keyed {
  key: number;
  pos: number;
}

function keyed(bars: WrittenBar[], from: number, to: number, exact = false): Keyed[] {
  const out: Keyed[] = [];
  let off = 0;
  for (let k = from; k < to; k++) {
    for (const h of bars[k].heads) {
      const key = h.staff * 128 + h.pitch;
      out.push({ key: exact ? key * 1e5 + Math.round(h.dur / TOL) : key, pos: h.pos + off });
    }
    off += bars[k].len;
  }
  return out.sort((a, b) => a.key - b.key || a.pos - b.pos);
}

function matches(a: Keyed[], b: Keyed[]): number {
  let count = 0;
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (a[i].key !== b[j].key) {
      if (a[i].key < b[j].key) i++;
      else j++;
      continue;
    }
    const d = a[i].pos - b[j].pos;
    if (Math.abs(d) <= TOL) {
      count++;
      i++;
      j++;
    } else if (d < 0) i++;
    else j++;
  }
  return count;
}

// a measure may pair with two (missed bar line)
export function disagreeing(main: WrittenBar[], check: WrittenBar[]): number[] | null {
  const M = main.length;
  const N = check.length;
  const band = Math.abs(M - N) + BAND;
  const W = 2 * band + 1;
  if ((M + 1) * W > CELLS) return null;
  const cell = (i: number, j: number) => (Math.abs(j - i) > band ? -1 : i * W + j - i + band);
  const spans = (bars: WrittenBar[]) => [bars.map((_, i) => keyed(bars, i, i + 1)), bars.map((_, i) => keyed(bars, i, Math.min(bars.length, i + 2)))];
  const [one, two] = spans(main);
  const [checkOne, checkTwo] = spans(check);
  const best = new Float64Array((M + 1) * W).fill(-Infinity);
  const move = new Int8Array((M + 1) * W).fill(-1);
  best[cell(0, 0)] = 0;
  for (let i = 0; i <= M; i++) {
    for (let j = Math.max(0, i - band); j <= Math.min(N, i + band); j++) {
      if (!i && !j) continue;
      const here = cell(i, j);
      STEPS.forEach(([di, dj, bonus], s) => {
        if (i < di || j < dj) return;
        const from = cell(i - di, j - dj);
        if (from < 0 || best[from] === -Infinity) return;
        const v = best[from] + (di && dj ? matches((di === 1 ? one : two)[i - di], (dj === 1 ? checkOne : checkTwo)[j - dj]) + bonus : 0);
        if (v > best[here] + 1e-9) {
          best[here] = v;
          move[here] = s;
        }
      });
    }
  }
  const out = new Set<number>();
  for (let i = M, j = N; i > 0 || j > 0; ) {
    const [di, dj] = STEPS[move[cell(i, j)]];
    if (!dj) out.add(i - 1);
    else if (!di) {
      if (M && check[j - 1].heads.length) out.add(Math.max(0, i - 1));
    } else {
      const a = keyed(main, i - di, i, true);
      const b = keyed(check, j - dj, j, true);
      const same = di === 1 && dj === 1 && matches(a, b) === a.length && a.length === b.length;
      if (!same) for (let k = i - di; k < i; k++) out.add(k);
    }
    i -= di;
    j -= dj;
  }
  return [...out].sort((a, b) => a - b);
}
