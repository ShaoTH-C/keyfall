import type { ColorCluster, Hand, VisionResult } from '../../contracts.ts';
import { chroma, hueDeg, oklabToRgb } from '../../color.ts';
import { circularMean, hueDist, lowerBound, median, nmi, otsu, pearson } from './stats.ts';

export interface ColourNote {
  pitch: number;
  black: boolean;
  onset: number;
  bar: [number, number, number] | null;
  // L absolute, a and b relative to the key's idle colour
  key: [number, number, number] | null;
}

export interface ColourResult {
  clusters: ColorCluster[];
  scheme: VisionResult['colorScheme'];
  cluster: Int32Array;
  hand: (Hand | null)[];
  handConfidence: Float64Array;
  warnings: string[];
}

export const COLOUR = {
  bins: 72,
  minChroma: 0.03,
  peakSeparation: 30,
  peakMass: 0.08,
  window: 25,
  assignMax: 50,
  darkHue: 40,
  darkL: 0.08,
  darkBlackShare: 0.8,
  splitMin: 12,
  splitSeparation: 3,
  nmiPitch: 0.6,
  nmiLaneType: 0.8,
  corrPitch: 0.9,
  rainbowOccupancy: 0.4,
  hueSigma: 15,
  minNotesForScheme: 20,
};

type Lab = [number, number, number];

interface Group {
  members: number[];
  hue: number; // NaN = achromatic
}

function hueOf(c: Lab): number {
  return hueDeg(c[1], c[2]);
}

function isChromatic(c: Lab | null): c is Lab {
  return !!c && Number.isFinite(c[0]) && chroma(c[1], c[2]) >= COLOUR.minChroma;
}

function hueHistogram(cols: Lab[]): { hist: Float64Array; total: number } {
  const hist = new Float64Array(COLOUR.bins);
  const w = 360 / COLOUR.bins;
  let total = 0;
  for (const c of cols) {
    const ch = chroma(c[1], c[2]);
    const x = hueOf(c) / w - 0.5;
    const b0 = Math.floor(x);
    const f = x - b0;
    hist[(b0 + COLOUR.bins) % COLOUR.bins] += ch * (1 - f);
    hist[(b0 + 1) % COLOUR.bins] += ch * f;
    total += ch;
  }
  return { hist, total };
}

function huePeaks(cols: Lab[]): number[] {
  if (!cols.length) return [];
  const n = COLOUR.bins;
  const w = 360 / n;
  const { hist, total } = hueHistogram(cols);
  const sm = new Float64Array(n);
  for (let i = 0; i < n; i++) sm[i] = (hist[(i + n - 1) % n] + 2 * hist[i] + hist[(i + 1) % n]) / 4;
  const peaks: number[] = [];
  for (let i = 0; i < n; i++) {
    const l = sm[(i + n - 1) % n];
    const r = sm[(i + 1) % n];
    if (sm[i] > 0 && sm[i] >= l && sm[i] > r) peaks.push(i);
  }
  peaks.sort((a, b) => sm[b] - sm[a]);
  const centres: number[] = [];
  const half = Math.round(COLOUR.window / w);
  for (const p of peaks) {
    const c = (p + 0.5) * w;
    if (centres.some((x) => hueDist(x, c) < COLOUR.peakSeparation)) continue;
    let mass = 0;
    for (let d = -half; d <= half; d++) mass += hist[(p + d + n) % n];
    if (mass < COLOUR.peakMass * total) continue;
    centres.push(c);
  }
  for (let it = 0; it < 3; it++) {
    const hs: number[][] = centres.map(() => []);
    const ws: number[][] = centres.map(() => []);
    for (const c of cols) {
      const h = hueOf(c);
      const j = nearest(h, centres);
      if (j < 0 || hueDist(h, centres[j]) > COLOUR.window) continue;
      hs[j].push(h);
      ws[j].push(chroma(c[1], c[2]));
    }
    for (let j = 0; j < centres.length; j++) {
      const m = circularMean(hs[j], ws[j]);
      if (Number.isFinite(m)) centres[j] = m;
    }
  }
  return centres;
}

function nearest(h: number, centres: number[]): number {
  let best = -1;
  let bd = Infinity;
  for (let j = 0; j < centres.length; j++) {
    const d = hueDist(h, centres[j]);
    if (d < bd) {
      bd = d;
      best = j;
    }
  }
  return best >= 0 && bd <= COLOUR.assignMax ? best : -1;
}

function splitByLightness(g: Group, L: (i: number) => number): Group[] {
  const ms = g.members.filter((i) => Number.isFinite(L(i)));
  if (ms.length < COLOUR.splitMin) return [g];
  const ls = ms.map(L);
  const lo = Math.min(...ls);
  const hi = Math.max(...ls);
  if (hi - lo < COLOUR.darkL) return [g];
  const bins = 64;
  const hist = new Float64Array(bins);
  for (const l of ls) hist[Math.min(bins - 1, Math.floor(((l - lo) / (hi - lo)) * bins))]++;
  const thr = lo + (otsu(hist) / bins) * (hi - lo);
  const a = ms.filter((i) => L(i) < thr);
  const b = ms.filter((i) => L(i) >= thr);
  if (Math.min(a.length, b.length) < Math.max(4, 0.1 * ms.length)) return [g];
  const stat = (xs: number[]) => {
    const v = xs.map(L);
    const m = v.reduce((s, x) => s + x, 0) / v.length;
    return { m, v: v.reduce((s, x) => s + (x - m) * (x - m), 0) / v.length };
  };
  const sa = stat(a);
  const sb = stat(b);
  const pooled = Math.sqrt((sa.v * a.length + sb.v * b.length) / ms.length);
  if (sb.m - sa.m < COLOUR.darkL || (sb.m - sa.m) / Math.max(pooled, 1e-3) < COLOUR.splitSeparation) return [g];
  const rest = g.members.filter((i) => !Number.isFinite(L(i)));
  const big = a.length >= b.length ? a : b;
  big.push(...rest);
  return [
    { members: b, hue: g.hue },
    { members: a, hue: g.hue },
  ];
}

function mergeDarkVariants(groups: Group[], L: (i: number) => number, black: (i: number) => boolean): Group[] {
  const gl = (g: Group) => median(g.members.map(L).filter(Number.isFinite));
  let merged = true;
  while (merged) {
    merged = false;
    for (let x = 0; x < groups.length && !merged; x++) {
      for (let y = x + 1; y < groups.length && !merged; y++) {
        const A = groups[x];
        const B = groups[y];
        if (!Number.isFinite(A.hue) || !Number.isFinite(B.hue) || hueDist(A.hue, B.hue) > COLOUR.darkHue) continue;
        const la = gl(A);
        const lb = gl(B);
        if (!(Math.abs(la - lb) >= COLOUR.darkL)) continue;
        const [light, dark] = la > lb ? [A, B] : [B, A];
        const share = dark.members.filter(black).length / dark.members.length;
        if (share < COLOUR.darkBlackShare) continue;
        light.members.push(...dark.members);
        groups = groups.filter((g) => g !== dark);
        merged = true;
      }
    }
  }
  return groups;
}

function circularLinear(x: number[], hueDegs: number[]): number {
  const c = hueDegs.map((h) => Math.cos((h * Math.PI) / 180));
  const s = hueDegs.map((h) => Math.sin((h * Math.PI) / 180));
  const rxc = pearson(x, c);
  const rxs = pearson(x, s);
  const rcs = pearson(c, s);
  const den = 1 - rcs * rcs;
  if (den <= 1e-9) return 0;
  return Math.sqrt(Math.max(0, (rxc * rxc + rxs * rxs - 2 * rxc * rxs * rcs) / den));
}

const known = (c: Lab | null): c is Lab => !!c && Number.isFinite(c[0] + c[1] + c[2]);

function medianChroma(cols: Lab[]): number {
  return median(cols.map((c) => chroma(c[1], c[2])));
}

export function clusterColours(notes: ColourNote[]): ColourResult {
  const bars = notes.flatMap((x) => (known(x.bar) ? [x.bar] : []));
  const keys = notes.flatMap((x) => (known(x.key) ? [x.key] : []));
  const coloured = notes.filter((x) => known(x.bar) || known(x.key)).length;
  const barOk = bars.length > 0 && bars.length >= 0.5 * coloured;
  const keyOk = keys.length > 0 && keys.length >= 0.5 * coloured;
  const usesBar = barOk && (!keyOk || medianChroma(bars) > medianChroma(keys));
  const r = clusterWith(notes, usesBar);
  if (r.clusters.length <= 1 && barOk && keyOk) {
    const other = clusterWith(notes, !usesBar);
    if (other.clusters.length > r.clusters.length) return other;
  }
  return r;
}

function clusterWith(notes: ColourNote[], usesBar: boolean): ColourResult {
  const n = notes.length;
  const warnings: string[] = [];
  const cluster = new Int32Array(n).fill(-1);
  const hand: (Hand | null)[] = new Array(n).fill(null);
  const handConfidence = new Float64Array(n);
  const prim = (i: number): Lab | null => {
    const c = usesBar ? notes[i].bar : notes[i].key;
    return known(c) ? c : null;
  };
  const second = (i: number): Lab | null => {
    const c = usesBar ? notes[i].key : notes[i].bar;
    return known(c) ? c : null;
  };

  const primIdx = [...Array(n).keys()].filter((i) => isChromatic(prim(i)));
  const centres = huePeaks(primIdx.map((i) => prim(i) as Lab));
  let groups: Group[] = centres.map((hue) => ({ members: [], hue }));
  for (const i of primIdx) {
    const j = nearest(hueOf(prim(i) as Lab), centres);
    if (j >= 0) groups[j].members.push(i);
  }
  const achromatic = [...Array(n).keys()].filter((i) => prim(i) && !isChromatic(prim(i)));
  const primCount = primIdx.length + achromatic.length;
  if (achromatic.length && achromatic.length >= COLOUR.peakMass * primCount) groups.push({ members: achromatic, hue: NaN });

  const assigned = new Int32Array(n).fill(-1);
  groups.forEach((g, gi) => g.members.forEach((i) => (assigned[i] = gi)));
  const secIdx = [...Array(n).keys()].filter((i) => assigned[i] < 0 && !prim(i) && isChromatic(second(i)));
  if (secIdx.length && groups.length) {
    const allSec = [...Array(n).keys()].filter((i) => isChromatic(second(i)));
    const sc = huePeaks(allSec.map((i) => second(i) as Lab));
    const votes = sc.map(() => new Float64Array(groups.length));
    for (const i of allSec) {
      const s = nearest(hueOf(second(i) as Lab), sc);
      if (s >= 0 && assigned[i] >= 0) votes[s][assigned[i]]++;
    }
    const map = sc.map((h, s) => {
      let best = -1;
      let bv = 0;
      votes[s].forEach((v, gi) => {
        if (v > bv) {
          bv = v;
          best = gi;
        }
      });
      if (best >= 0) return best;
      const chromatic = groups.map((g, gi) => [gi, g.hue]).filter(([, hue]) => Number.isFinite(hue));
      const j = nearest(h, chromatic.map(([, hue]) => hue));
      return j >= 0 ? chromatic[j][0] : -1;
    });
    for (const i of secIdx) {
      const s = nearest(hueOf(second(i) as Lab), sc);
      const gi = s >= 0 ? map[s] : -1;
      if (gi >= 0) groups[gi].members.push(i);
    }
  }

  const Lp = (i: number) => {
    const c = prim(i);
    return c ? c[0] : NaN;
  };
  groups = groups.flatMap((g) => (Number.isFinite(g.hue) ? splitByLightness(g, Lp) : [g]));
  groups = mergeDarkVariants(groups, Lp, (i) => notes[i].black).filter((g) => g.members.length > 0);

  const meanPitch = groups.map((g) => g.members.reduce((s, i) => s + notes[i].pitch, 0) / g.members.length);
  const order = [...groups.keys()].sort((a, b) => meanPitch[a] - meanPitch[b]);
  groups = order.map((i) => groups[i]);
  const gPitch = order.map((i) => meanPitch[i]);
  groups.forEach((g, gi) => g.members.forEach((i) => (cluster[i] = gi)));

  const K = groups.length;
  const labelled = [...Array(n).keys()].filter((i) => cluster[i] >= 0);
  let scheme: ColourResult['scheme'] = K >= 3 ? 'tracks' : K === 2 ? 'hands' : 'single';
  if (K >= 2 && labelled.length >= COLOUR.minNotesForScheme) {
    const cl = labelled.map((i) => cluster[i]);
    const byPc = nmi(cl, labelled.map((i) => notes[i].pitch % 12));
    const byType = nmi(cl, labelled.map((i) => (notes[i].black ? 1 : 0)));
    let rainbow = false;
    if (K >= 3) {
      const ch = labelled.filter((i) => isChromatic(prim(i)));
      const { hist, total } = hueHistogram(ch.map((i) => prim(i) as Lab));
      const occupied = hist.filter((v) => v > 0.01 * total).length / COLOUR.bins;
      rainbow = occupied >= COLOUR.rainbowOccupancy && circularLinear(ch.map((i) => notes[i].pitch), ch.map((i) => hueOf(prim(i) as Lab))) >= COLOUR.corrPitch;
    }
    const why = byPc >= COLOUR.nmiPitch ? `NMI with pitch class ${byPc.toFixed(2)}` : rainbow ? 'hue follows pitch' : 'colour follows key type';
    if (byPc >= COLOUR.nmiPitch || (K === 2 && byType >= COLOUR.nmiLaneType) || rainbow) {
      scheme = 'pitch';
      warnings.push(`note colours encode pitch (${why}): hands left to the score`);
    }
  }

  const weight = groups.map((g) => g.members.length);
  const meanOf = (a: number, b: number) => {
    let sw = 0;
    let sp = 0;
    for (let j = a; j < b; j++) {
      sw += weight[j];
      sp += weight[j] * gPitch[j];
    }
    return sp / sw;
  };
  let split = 1;
  if (scheme === 'tracks') {
    let bestCost = Infinity;
    for (let s = 1; s < K; s++) {
      const ml = meanOf(0, s);
      const mr = meanOf(s, K);
      let cost = 0;
      for (let j = 0; j < K; j++) cost += weight[j] * (gPitch[j] - (j < s ? ml : mr)) ** 2;
      if (cost < bestCost) {
        bestCost = cost;
        split = s;
      }
    }
  }
  const groupHand: (Hand | null)[] = groups.map((_, j) => (scheme === 'hands' || scheme === 'tracks' ? (j < split ? 'L' : 'R') : null));

  if (scheme === 'hands' || scheme === 'tracks') {
    const lMean = meanOf(0, split);
    const rMean = meanOf(split, K);
    const g = 0.4 + 0.6 * Math.min(1, Math.max(0, (rMean - lMean - 2) / 10));
    const trackFactor = scheme === 'tracks' ? 0.85 : 1;
    const colourOf = (i: number) => (cluster[i] >= 0 ? (isChromatic(prim(i)) ? prim(i) : isChromatic(second(i)) ? second(i) : null) : null);
    for (let i = 0; i < n; i++) {
      const gi = cluster[i];
      if (gi < 0) continue;
      hand[i] = groupHand[gi];
      const c = colourOf(i);
      const own = groups[gi];
      if (!c || !Number.isFinite(own.hue)) {
        handConfidence[i] = 0.6 * g * trackFactor;
        continue;
      }
      const h = hueOf(c);
      const s2 = 2 * COLOUR.hueSigma * COLOUR.hueSigma;
      const wOwn = Math.exp(-(hueDist(h, own.hue) ** 2) / s2);
      let wOther = 0;
      groups.forEach((o, oi) => {
        if (groupHand[oi] !== hand[i] && Number.isFinite(o.hue)) wOther = Math.max(wOther, Math.exp(-(hueDist(h, o.hue) ** 2) / s2));
      });
      const p = wOwn + wOther > 0 ? wOwn / (wOwn + wOther) : 0.5;
      const cf = Math.min(1, chroma(c[1], c[2]) / 0.06);
      handConfidence[i] = p * (0.5 + 0.5 * cf) * g * trackFactor;
    }
    const known = [...Array(n).keys()].filter((i) => hand[i]).sort((a, b) => notes[a].onset - notes[b].onset);
    const times = known.map((i) => notes[i].onset);
    for (let i = 0; i < n; i++) {
      if (hand[i]) continue;
      let best = -1;
      let bd = Infinity;
      for (let j = lowerBound(times, times.length, notes[i].onset - 1); j < times.length && times[j] <= notes[i].onset + 1; j++) {
        const o = notes[known[j]];
        const d = Math.abs(o.pitch - notes[i].pitch) + 4 * Math.abs(o.onset - notes[i].onset);
        if (d < bd) {
          bd = d;
          best = known[j];
        }
      }
      hand[i] = best >= 0 ? hand[best] : notes[i].pitch < (lMean + rMean) / 2 ? 'L' : 'R';
      handConfidence[i] = 0.3 * g * trackFactor;
    }
  }

  const clusters: ColorCluster[] = groups.map((g, id) => {
    const cols = g.members.map((i) => prim(i) ?? second(i)).filter((c): c is Lab => !!c);
    const lab: Lab = cols.length ? [median(cols.map((c) => c[0])), median(cols.map((c) => c[1])), median(cols.map((c) => c[2]))] : [NaN, NaN, NaN];
    const rgb = Number.isFinite(lab[0]) ? oklabToRgb(lab[0], lab[1], lab[2]).map(Math.round) : [0, 0, 0];
    return { id, lab, rgb: [rgb[0], rgb[1], rgb[2]], count: g.members.length, meanPitch: gPitch[id], hand: groupHand[id] };
  });
  return { clusters, scheme: K ? scheme : 'single', cluster, hand, handConfidence, warnings };
}
