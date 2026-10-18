import type { Hand } from '../../contracts.ts';

export interface StaffNote {
  pitch: number;
  start: number;
  end: number;
  hand: Hand | null;
}

export interface StaffParams {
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
  busy: 1,
  beam: 16,
  label: 3,
};

export type StaffSource = 'hands' | 'split' | 'model';

export interface StaffResult {
  staff: (1 | 2)[];
  source: StaffSource;
  warnings: string[];
}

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

export function assignStaves(
  notes: StaffNote[],
  opts: { split?: 'auto' | number; beatTicks: number },
  p: StaffParams = DEFAULT_STAFF_PARAMS,
): StaffResult {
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
  const hand = splitModel(notes, label, opts.beatTicks, p);
  return { staff: hand.map((h) => (h === 1 ? 1 : 2)), source: use.ok ? 'hands' : 'model', warnings };
}

interface Rec {
  g: number;
  side: (0 | 1)[];
  prev: Rec | null;
}

interface State {
  cost: number;
  posL: number;
  posR: number;
  lastL: number;
  lastR: number;
  endL: number;
  endR: number;
  rec: Rec | null;
}

// beam search over split points per chord, 0 = left, 1 = right
function splitModel(notes: StaffNote[], label: (0 | 1 | -1)[], beatTicks: number, p: StaffParams): (0 | 1)[] {
  const order = notes.map((_, i) => i).sort((a, b) => notes[a].start - notes[b].start || notes[a].pitch - notes[b].pitch);
  const groups: number[][] = [];
  for (const i of order) {
    const g = groups[groups.length - 1];
    if (g && notes[g[0]].start === notes[i].start) g.push(i);
    else groups.push([i]);
  }
  const prior = (pitch: number, mu: number) => ((pitch - mu) * (pitch - mu)) / (2 * p.sigma * p.sigma);
  const span = (ps: number[], labelled: boolean) => {
    if (ps.length < 2) return 0;
    const s = ps[ps.length - 1] - ps[0];
    if (s <= 12) return 0;
    return s <= 14 || (labelled && s <= p.spanLabelled) ? p.spanSoft : p.spanHard + 0.5 * (s - 14);
  };
  let beam: State[] = [{ cost: 0, posL: p.muL, posR: p.muR, lastL: -Infinity, lastR: -Infinity, endL: -Infinity, endR: -Infinity, rec: null }];
  groups.forEach((g, gi) => {
    const t = notes[g[0]].start;
    const sides: (0 | 1)[][] = [];
    for (let k = 0; k <= g.length; k++) sides.push(g.map((_, j) => (j < k ? 0 : 1)));
    if (g.every((i) => label[i] >= 0)) {
      const lab = g.map((i) => label[i] as 0 | 1);
      if (lab.some((h, j) => j > 0 && h < lab[j - 1])) sides.push(lab);
    }
    const next: State[] = [];
    for (const side of sides) {
      const L: number[] = [];
      const R: number[] = [];
      let eL = -Infinity;
      let eR = -Infinity;
      let local = 0;
      let ownL = true;
      let ownR = true;
      g.forEach((i, j) => {
        if (label[i] !== side[j]) {
          if (label[i] >= 0) local += p.label;
          if (side[j] === 0) ownL = false;
          else ownR = false;
        }
        if (side[j] === 0) {
          L.push(notes[i].pitch);
          eL = Math.max(eL, notes[i].end);
        } else {
          R.push(notes[i].pitch);
          eR = Math.max(eR, notes[i].end);
        }
      });
      for (const x of L) local += prior(x, p.muL);
      for (const x of R) local += prior(x, p.muR);
      local += span(L, ownL) + span(R, ownR);
      if (L.length > 5) local += 5 * (L.length - 5);
      if (R.length > 5) local += 5 * (R.length - 5);
      const cL = L.length ? mean(L) : 0;
      const cR = R.length ? mean(R) : 0;
      for (const s of beam) {
        let c = s.cost + local;
        if (L.length) {
          c += moveCost(cL - s.posL, t - s.lastL, beatTicks, p);
          const over = L[L.length - 1] - s.posR;
          if (over > 0) c += (p.cross * over) / 12;
          if (s.endL > t) c += p.busy;
        }
        if (R.length) {
          c += moveCost(cR - s.posR, t - s.lastR, beatTicks, p);
          const under = s.posL - R[0];
          if (under > 0) c += (p.cross * under) / 12;
          if (s.endR > t) c += p.busy;
        }
        next.push({
          cost: c,
          posL: L.length ? (s.lastL === -Infinity ? cL : s.posL + p.alpha * (cL - s.posL)) : s.posL,
          posR: R.length ? (s.lastR === -Infinity ? cR : s.posR + p.alpha * (cR - s.posR)) : s.posR,
          lastL: L.length ? t : s.lastL,
          lastR: R.length ? t : s.lastR,
          endL: Math.max(s.endL, eL),
          endR: Math.max(s.endR, eR),
          rec: { g: gi, side, prev: s.rec },
        });
      }
    }
    next.sort((a, b) => a.cost - b.cost);
    const seen = new Set<string>();
    beam = [];
    for (const s of next) {
      const key = `${Math.round(s.posL)}|${Math.round(s.posR)}|${s.lastL === t ? 1 : 0}${s.lastR === t ? 1 : 0}`;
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

function moveCost(d: number, dt: number, beatTicks: number, p: StaffParams): number {
  if (!Number.isFinite(dt)) return 0;
  const sd = p.move * Math.min(3, 1 + (0.25 * dt) / beatTicks);
  return Math.min(p.moveCap, (d * d) / (2 * sd * sd));
}
