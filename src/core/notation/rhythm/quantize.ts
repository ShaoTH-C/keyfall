// after Cemgil, Desain and Kappen 2000

import { gcd } from './stats.ts';

export interface QuantSpec {
  subdivs: number[];
  beatPrior: (s: number) => number;
  depthWeight: number;
  switchCost: number;
  cap?: number;
  support?: {
    base: number[];
    min: number;
    eligible?: ArrayLike<boolean>;
    lone?: { from: number; min: number };
  };
}

export interface QuantResult {
  u: Int32Array;
  res: Float64Array;
  sub: Map<number, number>;
  cost: number;
}

const CAP = 12;
// past the cap an error still costs by distance, or the coarsest grid wins
const OUTLIER_SD = 0.04;

const SUPPORT_Z = 2.5;

const familyOf = (s: number): number => (s === 1 ? 0 : s % 3 === 0 ? 2 : 1);

export function primePrior(xi: number, native: 2 | 3 = 2): (s: number) => number {
  return (s) => {
    if (s === 1) return 0;
    const ternary = s % 3 === 0;
    if (native === 3) return ternary ? 0 : xi;
    return ternary ? xi : 0;
  };
}

export function mixtureCap(sigma: number, beat: number, eps = 0.05): number {
  return Math.log(((1 - eps) * beat) / (eps * sigma * Math.sqrt(2 * Math.PI)));
}

const depthOf = (slot: number, s: number): number => (slot === 0 || slot === s ? 0 : Math.log2(s / gcd(slot, s)));

export function quantize(
  x: ArrayLike<number>,
  sig: ArrayLike<number>,
  beatDur: (k: number) => number,
  spec: QuantSpec,
  units: number,
): QuantResult {
  const n = x.length;
  const u = new Int32Array(n);
  const res = new Float64Array(n);
  const sub = new Map<number, number>();
  if (!n) return { u, res, sub, cost: 0 };
  const sMax = Math.max(...spec.subdivs);
  const margin = 0.5 / sMax;
  const beat = new Int32Array(n);
  const phase = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    beat[i] = Math.floor(x[i] + margin);
    phase[i] = x[i] - beat[i];
  }
  const states: { s: number; fam: number }[] = [];
  for (const s of spec.subdivs) {
    const f = familyOf(s);
    if (f === 0) states.push({ s, fam: 1 }, { s, fam: 2 });
    else states.push({ s, fam: f });
  }
  const S = states.length;
  const priors = states.map((st) => spec.beatPrior(st.s));
  const cap = spec.cap ?? CAP;
  const sup = spec.support;
  const own = states.map(({ s }) =>
    !sup || sup.base.includes(s) ? null : Array.from({ length: s + 1 }, (_, k) => sup.base.every((b) => (k * b) % s !== 0)),
  );
  const fineOwn = states.map(({ s: sv }, si) => {
    const mine = own[si];
    if (!mine) return null;
    const coarse = spec.subdivs.filter((c) => c < sv && sv % c === 0 && !sup!.base.includes(c));
    return mine.map((m, k) => m && coarse.every((c) => (k * c) % sv !== 0));
  });
  const baseDist = new Float64Array(n);
  if (sup) for (let i = 0; i < n; i++) baseDist[i] = Math.min(...sup.base.map((b) => Math.abs(phase[i] - Math.round(phase[i] * b) / b)));
  const groups: { k: number; a: number; b: number }[] = [];
  for (let i = 0; i < n; ) {
    let j = i + 1;
    while (j < n && beat[j] === beat[i]) j++;
    groups.push({ k: beat[i], a: i, b: j });
    i = j;
  }
  const G = groups.length;
  const back = new Int32Array(G * S);
  const emitAll = new Float64Array(G * S);
  const supportAll = new Int32Array(G * S);
  const fineAll = new Int32Array(G * S);
  const slotOf = (i: number, s: number) => Math.min(s, Math.max(0, Math.round(phase[i] * s)));
  for (let g = 0; g < G; g++) {
    const { k, a, b } = groups[g];
    const dur = beatDur(k);
    for (let si = 0; si < S; si++) {
      const s = states[si].s;
      const mine = own[si];
      let c = priors[si];
      let support = 0;
      let fine = 0;
      let counted = -1;
      for (let i = a; i < b; i++) {
        const slot = slotOf(i, s);
        const r = (slot / s - phase[i]) * dur;
        const z = r / sig[i];
        const o = r / OUTLIER_SD;
        c += Math.min(0.5 * z * z, cap + 0.5 * o * o) + spec.depthWeight * depthOf(slot, s);
        if (mine?.[slot] && slot !== counted && (sup?.eligible?.[i] ?? true) && (Math.abs(z) <= SUPPORT_Z || Math.abs(slot / s - phase[i]) < baseDist[i])) {
          counted = slot;
          support++;
          if (fineOwn[si]![slot]) fine++;
        }
      }
      emitAll[g * S + si] = c;
      supportAll[g * S + si] = support;
      fineAll[g * S + si] = fine;
    }
  }
  const backed = (g: number) => {
    for (const h of [g - 1, g + 1]) {
      if (h < 0 || h >= G || Math.abs(groups[h].k - groups[g].k) !== 1) continue;
      for (let si = 0; si < S; si++) if (own[si] && supportAll[h * S + si] >= sup!.min) return true;
    }
    return false;
  };
  if (sup) {
    for (let g = 0; g < G; g++) {
      for (let si = 0; si < S; si++) {
        if (!own[si]) continue;
        const n2 = supportAll[g * S + si];
        const lone = sup.lone && states[si].s >= sup.lone.from && fineAll[g * S + si] > 0 && n2 < sup.lone.min && !backed(g);
        if (n2 < sup.min || lone) emitAll[g * S + si] = Infinity;
      }
    }
  }
  let dp = new Float64Array(S);
  let next = new Float64Array(S);
  for (let g = 0; g < G; g++) {
    for (let sj = 0; sj < S; sj++) {
      let best = g === 0 ? 0 : Infinity;
      let arg = 0;
      if (g > 0) {
        for (let si = 0; si < S; si++) {
          const v = dp[si] + (states[si].fam !== states[sj].fam ? spec.switchCost : 0);
          if (v < best) {
            best = v;
            arg = si;
          }
        }
      }
      next[sj] = best + emitAll[g * S + sj];
      back[g * S + sj] = arg;
    }
    [dp, next] = [next, dp];
  }
  let end = 0;
  for (let si = 1; si < S; si++) if (dp[si] < dp[end]) end = si;
  const cost = dp[end];
  for (let g = G - 1, si = end; g >= 0; g--) {
    const { k, a, b } = groups[g];
    const s = states[si].s;
    sub.set(k, s);
    const dur = beatDur(k);
    const step = units / s;
    for (let i = a; i < b; i++) {
      const slot = slotOf(i, s);
      u[i] = k * units + slot * step;
      res[i] = (slot / s - phase[i]) * dur;
    }
    si = back[g * S + si];
  }
  return { u, res, sub, cost };
}
