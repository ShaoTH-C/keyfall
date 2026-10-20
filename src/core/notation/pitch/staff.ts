import type { Hand } from '../../contracts.ts';

export interface StaffNote {
  pitch: number;
  start: number;
  end: number;
  hand: Hand | null;
}

export interface StaffParams {
  // hand pitch priors from Nakamura et al. 2017
  muL: number;
  muR: number;
  sigma: number;
  move: number;
  moveCap: number;
  alpha: number;
  spanSoft: number;
  spanHard: number;
  spanLabelled: number;
  cross: number;
  busy: number;
  beam: number;
  label: number;
  reach: number;
  reachSpan: number;
  fingers: number;
  step: number;
  stepFree: number;
  figure: number;
  pulse: number;
  adapt: number;
  adaptGain: number;
  handPrior: number;
  handPriorPin: number;
  handPriorLabelled: number;
}

export const DEFAULT_STAFF_PARAMS: StaffParams = {
  muL: 54,
  muR: 70,
  sigma: 12,
  move: 6,
  moveCap: 4,
  alpha: 0.5,
  spanSoft: 1.5,
  spanHard: 6,
  spanLabelled: 17,
  cross: 2,
  busy: 2,
  beam: 16,
  label: 4,
  reach: 0.25,
  reachSpan: 12,
  fingers: 1,
  step: 0.6,
  stepFree: 2,
  figure: 0.5,
  pulse: 1,
  adapt: 20,
  adaptGain: 0,
  handPrior: 3,
  handPriorPin: 0,
  handPriorLabelled: 0,
};

export type StaffSource = 'hands' | 'split' | 'model';

export interface StaffResult {
  staff: (1 | 2)[];
  source: StaffSource;
  warnings: string[];
}

export interface StaffOptions {
  split?: 'auto' | number;
  beatTicks: number;
  lookback?: number;
  handPrior?: Float32Array;
}

const PIN = 1000;

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

export function handsUsable(notes: StaffNote[]): { ok: boolean; why?: string } {
  const L = notes.filter((n) => n.hand === 'L').map((n) => n.pitch);
  const R = notes.filter((n) => n.hand === 'R').map((n) => n.pitch);
  const labelled = L.length + R.length;
  if (!labelled || labelled < 0.5 * notes.length) return { ok: false };
  if (Math.min(L.length, R.length) < Math.max(2, 0.03 * labelled)) return { ok: false, why: 'only one hand colour found; staves split by pitch' };
  if (mean(L) > mean(R) + 2) return { ok: false, why: 'left-hand notes sit above the right hand; staves split by pitch' };
  return { ok: true };
}

export interface HandPriors {
  muL: number;
  muR: number;
  gain: number;
}

const LN_SQRT_2PI = 0.5 * Math.log(2 * Math.PI);
const logNormal = (x: number, mu: number, sd: number) => -((x - mu) * (x - mu)) / (2 * sd * sd) - Math.log(sd) - LN_SQRT_2PI;

// only the means, the fitted widths are too narrow
export function adaptPriors(pitches: number[], p: StaffParams): HandPriors {
  const n0 = p.adapt;
  const dflt: HandPriors = { muL: p.muL, muR: p.muR, gain: 0 };
  if (!(n0 > 0) || pitches.length < 48) return dflt;
  const N = pitches.length;
  const sorted = pitches.slice().sort((a, b) => a - b);
  const clampL = (x: number) => Math.max(p.muL - 12, Math.min(p.muL + 12, x));
  const clampR = (x: number) => Math.max(p.muR - 12, Math.min(p.muR + 12, x));
  let mu = [clampL(sorted[N >> 2]), clampR(sorted[(3 * N) >> 2])];
  let sd = [p.sigma, p.sigma];
  let w = [0.5, 0.5];
  const mix = (x: number) => {
    const a = Math.log(w[0]) + logNormal(x, mu[0], sd[0]);
    const b = Math.log(w[1]) + logNormal(x, mu[1], sd[1]);
    const m = Math.max(a, b);
    const ea = Math.exp(a - m);
    const eb = Math.exp(b - m);
    return { r0: ea / (ea + eb), ll: m + Math.log(ea + eb) };
  };
  for (let it = 0; it < 40; it++) {
    const s = [0, 0];
    const sx = [0, 0];
    const sxx = [0, 0];
    for (const x of pitches) {
      const { r0 } = mix(x);
      s[0] += r0;
      s[1] += 1 - r0;
      sx[0] += r0 * x;
      sx[1] += (1 - r0) * x;
      sxx[0] += r0 * x * x;
      sxx[1] += (1 - r0) * x * x;
    }
    const next = [0, 1].map((k) => {
      const m = (sx[k] + n0 * (k ? p.muR : p.muL)) / (s[k] + n0);
      const v = (sxx[k] - 2 * m * sx[k] + s[k] * m * m + n0 * p.sigma * p.sigma) / (s[k] + n0);
      return { m, sd: Math.min(14, Math.max(5, Math.sqrt(Math.max(v, 1)))), w: (s[k] + n0) / (N + 2 * n0) };
    });
    mu = [clampL(next[0].m), clampR(next[1].m)];
    if (mu[1] - mu[0] < 8) {
      const c = (mu[0] + mu[1]) / 2;
      mu = [c - 4, c + 4];
    }
    sd = [next[0].sd, next[1].sd];
    w = [next[0].w, next[1].w];
  }
  const m1 = mean(pitches);
  const sd1 = Math.max(1, Math.sqrt(pitches.reduce((a, x) => a + (x - m1) * (x - m1), 0) / N));
  let gain = 0;
  for (const x of pitches) gain += mix(x).ll - logNormal(x, m1, sd1);
  gain /= N;
  if (gain < p.adaptGain) return { ...dflt, gain };
  return { muL: mu[0], muR: mu[1], gain };
}

export function assignStaves(notes: StaffNote[], opts: StaffOptions, p: StaffParams = DEFAULT_STAFF_PARAMS): StaffResult {
  const warnings: string[] = [];
  const use = handsUsable(notes);
  if (use.why) warnings.push(use.why);
  const label: (0 | 1 | -1)[] = notes.map((n) => (use.ok && n.hand ? (n.hand === 'L' ? 0 : 1) : -1));
  if (typeof opts.split === 'number') {
    const split = opts.split;
    return {
      staff: notes.map((n, i) => (label[i] >= 0 ? (label[i] === 1 ? 1 : 2) : n.pitch >= split ? 1 : 2)),
      source: use.ok ? 'hands' : 'split',
      warnings,
    };
  }
  const hand = splitModel(notes, label, opts, p);
  return { staff: hand.map((h) => (h === 1 ? 1 : 2)), source: use.ok ? 'hands' : 'model', warnings };
}

interface Rec {
  g: number;
  side: (0 | 1)[];
  prev: Rec | null;
}

interface Recent {
  pitch: number;
  start: number;
  end: number;
}

interface HandState {
  pos: number;
  last: number;
  ioi: number;
  end: number;
  recent: Recent[];
}

interface State {
  cost: number;
  h: [HandState, HandState];
  rec: Rec | null;
}

// beam search over split points per chord, 0 = left, 1 = right
function splitModel(notes: StaffNote[], label: (0 | 1 | -1)[], opts: StaffOptions, p: StaffParams): (0 | 1)[] {
  const beatTicks = opts.beatTicks;
  const lookback = opts.lookback ?? beatTicks;
  const order = notes.map((_, i) => i).sort((a, b) => notes[a].start - notes[b].start || notes[a].pitch - notes[b].pitch);
  const groups: number[][] = [];
  for (const i of order) {
    const g = groups[groups.length - 1];
    if (g && notes[g[0]].start === notes[i].start) g.push(i);
    else groups.push([i]);
  }
  const pr = adaptPriors(
    notes.map((n) => n.pitch),
    p,
  );
  const mu = [pr.muL, pr.muR];
  const prior = (pitch: number, h: 0 | 1) => ((pitch - mu[h]) * (pitch - mu[h])) / (2 * p.sigma * p.sigma);
  const span = (ps: number[], labelled: boolean) => {
    if (ps.length < 2) return 0;
    const s = ps[ps.length - 1] - ps[0];
    if (s <= 12) return 0;
    return s <= 14 || (labelled && s <= p.spanLabelled) ? p.spanSoft : p.spanHard + 0.5 * (s - 14);
  };
  const hp = opts.handPrior;
  const outside = (i: number, h: 0 | 1) => {
    if (!hp || (label[i] >= 0 && !p.handPriorLabelled)) return 0;
    const q = Math.min(0.98, Math.max(0.02, hp[i]));
    if (p.handPriorPin > 0 && Math.abs(hp[i] - 0.5) > p.handPriorPin) return (h === 1) === hp[i] > 0.5 ? 0 : PIN;
    return -p.handPrior * Math.log(h ? q : 1 - q);
  };
  const fresh = (pos: number): HandState => ({ pos, last: -Infinity, ioi: 0, end: -Infinity, recent: [] });
  let beam: State[] = [{ cost: 0, h: [fresh(mu[0]), fresh(mu[1])], rec: null }];
  groups.forEach((g, gi) => {
    const t = notes[g[0]].start;
    const sides: (0 | 1)[][] = [];
    for (let k = 0; k <= g.length; k++) sides.push(g.map((_, j) => (j < k ? 0 : 1)));
    if (g.every((i) => label[i] >= 0)) {
      const lab = g.map((i) => label[i] as 0 | 1);
      if (lab.some((h, j) => j > 0 && h < lab[j - 1])) sides.push(lab);
    }
    for (const s of beam) {
      for (const hs of s.h) {
        if (hs.recent.length && (t - hs.recent[0].start > lookback || hs.recent.some((r) => r.end <= t && t - r.start > lookback))) {
          hs.recent = hs.recent.filter((r) => t - r.start <= lookback || r.end > t);
        }
      }
    }
    const next: State[] = [];
    for (const side of sides) {
      const P: [number[], number[]] = [[], []];
      const E: [number, number] = [-Infinity, -Infinity];
      let local = 0;
      const own: [boolean, boolean] = [true, true];
      g.forEach((i, j) => {
        const h = side[j];
        if (label[i] !== h) {
          if (label[i] >= 0) local += p.label;
          own[h] = false;
        }
        P[h].push(notes[i].pitch);
        E[h] = Math.max(E[h], notes[i].end);
        local += prior(notes[i].pitch, h) + outside(i, h);
      });
      for (const h of [0, 1] as const) {
        local += span(P[h], own[h]);
        if (P[h].length > 5) local += 5 * (P[h].length - 5);
      }
      for (const s of beam) {
        let c = s.cost + local;
        const hs: [HandState, HandState] = [s.h[0], s.h[1]];
        for (const h of [0, 1] as const) {
          const ps = P[h];
          if (!ps.length) continue;
          const cur = s.h[h];
          const other = s.h[1 - h];
          const cm = mean(ps);
          c += moveCost(cm - cur.pos, t - cur.last, beatTicks, p);
          const over = h === 0 ? ps[ps.length - 1] - other.pos : other.pos - ps[0];
          if (over > 0) c += (p.cross * over) / 12;
          if (cur.end > t) c += p.busy;
          c += windowCosts(ps, cur.recent, other.recent, t, lookback, p);
          if (cur.ioi > 0 && t - cur.last === cur.ioi) c -= p.pulse;
          const kept: Recent[] = [];
          for (const r of cur.recent) if (!ps.includes(r.pitch) || r.end <= t) kept.push(r);
          for (const x of ps) kept.push({ pitch: x, start: t, end: E[h] });
          hs[h] = {
            pos: cur.last === -Infinity ? cm : cur.pos + p.alpha * (cm - cur.pos),
            last: t,
            ioi: cur.last === -Infinity ? 0 : t - cur.last,
            end: Math.max(cur.end, E[h]),
            recent: kept,
          };
        }
        next.push({ cost: c, h: hs, rec: { g: gi, side, prev: s.rec } });
      }
    }
    next.sort((a, b) => a.cost - b.cost);
    const seen = new Set<string>();
    beam = [];
    for (const s of next) {
      const key = `${Math.round(s.h[0].pos)}|${Math.round(s.h[1].pos)}|${s.h[0].last === t ? 1 : 0}${s.h[1].last === t ? 1 : 0}`;
      if (seen.has(key)) continue;
      seen.add(key);
      beam.push(s);
      if (beam.length >= p.beam) break;
    }
  });
  const out = new Array<0 | 1>(notes.length).fill(1);
  for (let r = beam[0]?.rec ?? null; r; r = r.prev) {
    const side = r.side;
    groups[r.g].forEach((i, j) => (out[i] = side[j]));
  }
  return out;
}

function windowCosts(ps: number[], recent: Recent[], others: Recent[], t: number, lookback: number, p: StaffParams): number {
  let c = 0;
  let lo = ps[0];
  let hi = ps[ps.length - 1];
  let held = 0;
  for (const r of recent) {
    if (t - r.start <= lookback) {
      if (r.pitch < lo) lo = r.pitch;
      if (r.pitch > hi) hi = r.pitch;
    }
    if (r.end > t && !ps.includes(r.pitch)) held++;
  }
  if (hi - lo > p.reachSpan) c += p.reach * (hi - lo - p.reachSpan);
  if (held + ps.length > 5) c += p.fingers * (held + ps.length - 5);
  for (const x of ps) {
    if (recent.some((r) => Math.abs(x - r.pitch) <= p.stepFree)) c -= p.step;
    else if (others.some((r) => r.pitch === x && t - r.start <= lookback)) c += p.figure;
  }
  return c;
}

function moveCost(d: number, dt: number, beatTicks: number, p: StaffParams): number {
  if (!Number.isFinite(dt)) return 0;
  const sd = p.move * Math.min(3, 1 + (0.25 * dt) / beatTicks);
  return Math.min(p.moveCap, (d * d) / (2 * sd * sd));
}
