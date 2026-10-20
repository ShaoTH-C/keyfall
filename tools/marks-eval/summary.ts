import fs from 'node:fs';
import path from 'node:path';
import type { Prf } from './score.ts';

export type Level = 'event' | 'note' | 'mark';

export interface SummaryRow {
  family: string;
  level: Level;
  mode: 'midi' | 'xml';
  set: string;
  truth: number;
  predicted: number;
  hits: number;
  found: number;
  P: number | null;
  R: number | null;
  F1: number | null;
}

export interface Summary {
  ranAt: string;
  timing: 'midi' | 'xml';
  set: string;
  staccatoSlurs: 'predicted' | 'none';
  scores: number;
  failed: number;
  seconds: number;
  sources: Record<string, string>;
  pieces: string[];
  rows: SummaryRow[];
}

const finite = (x: number) => (Number.isFinite(x) ? x : null);

export function summaryRow(family: string, level: Level, mode: 'midi' | 'xml', set: string, s: Prf): SummaryRow {
  return { family, level, mode, set, truth: s.truth, predicted: s.predicted, hits: s.hits, found: s.found, P: finite(s.precision), R: finite(s.recall), F1: finite(s.f1) };
}

export function readSummary(where: string): Summary {
  const file = fs.existsSync(where) && fs.statSync(where).isDirectory() ? path.join(where, 'summary.json') : where;
  return JSON.parse(fs.readFileSync(file, 'utf8')) as Summary;
}

const pct = (x: number | null) => (x === null ? 'n/a' : (100 * x).toFixed(1));
const delta = (a: number | null, b: number | null) => (a === null || b === null ? '' : `${b >= a ? '+' : ''}${(100 * (b - a)).toFixed(1)}`);

export function compareSummaries(a: Summary, b: Summary, names: [string, string] = ['', '']): string {
  const lines: string[] = [];
  const head = (s: Summary, tag: string, name: string) => `${tag}${name ? ` ${name}` : ''}: ${s.timing} timing, ${s.set}, ${s.scores} scores, staccato slurs ${s.staccatoSlurs}, ${s.ranAt}`;
  lines.push(head(a, 'A', names[0]), head(b, 'B', names[1]));
  const differ: string[] = [];
  if (a.timing !== b.timing) differ.push('timing');
  if (a.staccatoSlurs !== b.staccatoSlurs) differ.push('staccato slurs');
  if (a.pieces.join('\n') !== b.pieces.join('\n')) differ.push('scores');
  if (differ.length) lines.push(`not like for like: ${differ.join(', ')} differ`);
  const changed = Object.keys({ ...a.sources, ...b.sources }).filter((f) => a.sources[f] !== b.sources[f]);
  lines.push(changed.length ? `analyzer files changed: ${changed.join(', ')}` : 'analyzer files identical');
  lines.push('');
  lines.push('| family | level | A P | A R | A F1 | B P | B R | B F1 | F1 change | predicted |');
  lines.push('|---|---|---|---|---|---|---|---|---|---|');
  const key = (r: SummaryRow) => `${r.family}|${r.level}`;
  const other = new Map(b.rows.map((r) => [key(r), r]));
  const seen = new Set<string>();
  for (const r of a.rows) {
    const s = other.get(key(r));
    seen.add(key(r));
    lines.push(`| ${r.family} | ${r.level} | ${pct(r.P)} | ${pct(r.R)} | ${pct(r.F1)} | ${s ? pct(s.P) : '-'} | ${s ? pct(s.R) : '-'} | ${s ? pct(s.F1) : '-'} | ${s ? delta(r.F1, s.F1) : ''} | ${r.predicted} -> ${s ? s.predicted : '-'} |`);
  }
  for (const s of b.rows) if (!seen.has(key(s))) lines.push(`| ${s.family} | ${s.level} | - | - | - | ${pct(s.P)} | ${pct(s.R)} | ${pct(s.F1)} | | - -> ${s.predicted} |`);
  return lines.join('\n');
}
