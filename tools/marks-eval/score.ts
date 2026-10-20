import type { DynamicLevel } from '../../src/core/contracts.ts';
import { levelIndex } from './truth.ts';

export interface Prf {
  truth: number;
  predicted: number;
  hits: number;
  found: number;
  precision: number;
  recall: number;
  f1: number;
}

export function prf(truth: number, predicted: number, hits: number, found = hits): Prf {
  const precision = predicted ? hits / predicted : NaN;
  const recall = truth ? found / truth : NaN;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : predicted || truth ? 0 : NaN;
  return { truth, predicted, hits, found, precision, recall, f1 };
}

export function addPrf(a: Prf, b: Prf): Prf {
  return prf(a.truth + b.truth, a.predicted + b.predicted, a.hits + b.hits, a.found + b.found);
}

export const emptyPrf = (): Prf => prf(0, 0, 0, 0);

export function matchCount(predicted: number, allowed: (p: number) => number[]): number {
  const owner = new Map<number, number>();
  const lists = Array.from({ length: predicted }, (_, p) => allowed(p));
  const augment = (p: number, seen: Set<number>): boolean => {
    for (const t of lists[p]) {
      if (seen.has(t)) continue;
      seen.add(t);
      const o = owner.get(t);
      if (o === undefined || augment(o, seen)) {
        owner.set(t, p);
        return true;
      }
    }
    return false;
  };
  let n = 0;
  for (let p = 0; p < predicted; p++) if (lists[p].length && augment(p, new Set())) n++;
  return n;
}

export interface SlurSpan {
  staff: 1 | 2;
  first: number;
  last: number;
  notes: Set<number>;
}

const shared = (a: Set<number>, b: Set<number>) => {
  const [s, l] = a.size <= b.size ? [a, b] : [b, a];
  let n = 0;
  for (const x of s) if (l.has(x)) n++;
  return n;
};

function overlapping(pred: SlurSpan[], truth: SlurSpan[]): number[][] {
  return pred.map((p) => truth.flatMap((t, i) => (t.staff === p.staff && t.first <= p.last && p.first <= t.last ? [i] : [])));
}

const holds = (s: SlurSpan, common: number, share: number) => s.notes.size > 0 && common >= share * s.notes.size - 1e-9;

export function scoreSlursContained(pred: SlurSpan[], truth: SlurSpan[], share = 0.7): Prf {
  const cand = overlapping(pred, truth);
  const hit = new Set<number>();
  const found = new Set<number>();
  pred.forEach((p, i) => {
    for (const j of cand[i]) {
      const common = shared(p.notes, truth[j].notes);
      if (holds(p, common, share)) hit.add(i);
      if (holds(truth[j], common, share)) found.add(j);
    }
  });
  return prf(truth.length, pred.length, hit.size, found.size);
}

export function scoreSlurs(pred: SlurSpan[], truth: SlurSpan[], share = 0.7): Prf {
  const cand = overlapping(pred, truth);
  const allowed = pred.map((p, i) => {
    const ok = cand[i].flatMap((j) => {
      const common = shared(p.notes, truth[j].notes);
      return holds(p, common, share) && holds(truth[j], common, share) ? [{ j, jaccard: common / (p.notes.size + truth[j].notes.size - common) }] : [];
    });
    return ok.sort((a, b) => b.jaccard - a.jaccard).map((x) => x.j);
  });
  return prf(truth.length, pred.length, matchCount(pred.length, (i) => allowed[i]));
}

export function scoreSlurEnds(pred: SlurSpan[], truth: SlurSpan[], within = 1): Prf {
  const cand = overlapping(pred, truth);
  const off = (p: SlurSpan, t: SlurSpan) => Math.abs(p.first - t.first) + Math.abs(p.last - t.last);
  const allowed = pred.map((p, i) =>
    cand[i]
      .filter((j) => Math.abs(p.first - truth[j].first) <= within && Math.abs(p.last - truth[j].last) <= within)
      .sort((a, b) => off(p, truth[a]) - off(p, truth[b])),
  );
  return prf(truth.length, pred.length, matchCount(pred.length, (i) => allowed[i]));
}

export interface PlacedLevel {
  tick: number;
  bar: number;
  level: DynamicLevel;
}

export function scoreDynamics(pred: PlacedLevel[], truth: PlacedLevel[], steps: number, within?: number): Prf {
  const near = (p: PlacedLevel, t: PlacedLevel) => (within === undefined ? t.bar === p.bar : Math.abs(t.tick - p.tick) <= within);
  const cost = (p: PlacedLevel, t: PlacedLevel) => [Math.abs(t.bar - p.bar), Math.abs(levelIndex(t.level) - levelIndex(p.level)), Math.abs(t.tick - p.tick)];
  const byCost = (p: PlacedLevel) => (a: number, b: number) => {
    const x = cost(p, truth[a]);
    const y = cost(p, truth[b]);
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
  };
  const allowed = pred.map((p) =>
    truth
      .flatMap((t, i) => (near(p, t) && Math.abs(levelIndex(t.level) - levelIndex(p.level)) <= steps ? [i] : []))
      .sort(byCost(p)),
  );
  return prf(truth.length, pred.length, matchCount(pred.length, (i) => allowed[i]));
}

export interface Span {
  start: number;
  end: number;
  kind: 'crescendo' | 'diminuendo';
}

export interface TextMark {
  tick: number;
  kind: 'crescendo' | 'diminuendo';
}

export interface WedgeScore {
  hairpins: Prf;
  onText: number;
  texts: { truth: number; found: number };
}

const overlap = (a: Span, b: Span) => Math.min(a.end, b.end) - Math.max(a.start, b.start);
const length = (s: Span) => Math.max(1, s.end - s.start);

export function scoreWedges(pred: Span[], truth: Span[], texts: TextMark[], barTicks: number): WedgeScore {
  const used = new Set<number>();
  let hits = 0;
  let onText = 0;
  for (const p of pred) {
    let best = -1;
    let most = 0;
    truth.forEach((t, i) => {
      if (used.has(i) || t.kind !== p.kind) return;
      const o = overlap(p, t);
      if (o >= 0.5 * Math.min(length(p), length(t)) && o > most) {
        most = o;
        best = i;
      }
    });
    if (best >= 0) {
      used.add(best);
      hits++;
    } else if (texts.some((x) => x.kind === p.kind && x.tick >= p.start - barTicks && x.tick <= p.end)) onText++;
  }
  const found = texts.filter((x) => pred.some((p) => p.kind === x.kind && p.start >= x.tick - barTicks / 2 && p.start <= x.tick + barTicks)).length;
  return { hairpins: prf(truth.length, pred.length - onText, hits), onText, texts: { truth: texts.length, found } };
}

export function scorePerNote(pred: string[], truth: string[]): Prf {
  const t = new Set(truth);
  const p = new Set(pred);
  let hits = 0;
  for (const x of p) if (t.has(x)) hits++;
  return prf(t.size, p.size, hits);
}

export interface NoteMark {
  id: number;
  kind: string;
}

export const eventKey = (staff: 1 | 2, tick: number) => `${staff}@${tick}`;

export function scoreEvents(pred: NoteMark[], truth: NoteMark[], eventOf: (id: number) => string | undefined): Prf {
  const keys = (marks: NoteMark[]) =>
    marks.flatMap((m) => {
      const e = eventOf(m.id);
      return e === undefined ? [] : [`${e}:${m.kind}`];
    });
  return scorePerNote(keys(pred), keys(truth));
}

export function scoreSections(pred: number[], truth: number[], within = 1): Prf {
  const used = new Set<number>();
  let hits = 0;
  for (const p of [...pred].sort((a, b) => a - b)) {
    let best = -1;
    let dist = Infinity;
    truth.forEach((t, i) => {
      const d = Math.abs(t - p);
      if (!used.has(i) && d <= within && d < dist) {
        dist = d;
        best = i;
      }
    });
    if (best >= 0) {
      used.add(best);
      hits++;
    }
  }
  return prf(truth.length, pred.length, hits);
}
