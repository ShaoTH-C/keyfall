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

export interface SlurNotes {
  staff: 1 | 2;
  notes: Set<number>;
}

const shared = (a: Set<number>, b: Set<number>) => {
  let n = 0;
  for (const x of a) if (b.has(x)) n++;
  return n;
};

export function scoreSlurs(pred: SlurNotes[], truth: SlurNotes[], share = 0.7): Prf {
  const covers = (a: SlurNotes, b: SlurNotes) => a.staff === b.staff && a.notes.size > 0 && shared(a.notes, b.notes) >= share * a.notes.size - 1e-9;
  const hits = pred.filter((p) => truth.some((t) => covers(p, t))).length;
  const found = truth.filter((t) => pred.some((p) => covers(t, p))).length;
  return prf(truth.length, pred.length, hits, found);
}

export interface BarLevel {
  bar: number;
  level: DynamicLevel;
}

export function scoreDynamics(pred: BarLevel[], truth: BarLevel[], steps: number): Prf {
  const used = new Set<number>();
  let hits = 0;
  for (const p of pred) {
    let best = -1;
    let dist = Infinity;
    truth.forEach((t, i) => {
      if (used.has(i) || t.bar !== p.bar) return;
      const d = Math.abs(levelIndex(t.level) - levelIndex(p.level));
      if (d <= steps && d < dist) {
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
