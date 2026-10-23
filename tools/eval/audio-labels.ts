import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import type { DetectedNote } from '../../src/core/contracts.ts';
import { alignNotes } from './align.ts';
import { realDir, realUploads } from './audio.ts';
import { restrikeLabels, type RestrikeLabels } from './audio-score.ts';
import { cacheDir, loadVision, log } from './cli.ts';
import { PAIRS } from './real.ts';

export const labelsFile = (): string => cacheDir('audio', 'real-labels.json');

export interface LabelsFile extends RestrikeLabels {
  kind: string;
  ref: string;
  est: string;
  alignment: { a: number; b: number; pairs: number };
  vision: Record<string, { commit: string; code?: string; savedAt: string }>;
  madeAt: string;
}

function cached(kind: string, prefix: string): { name: string; notes: DetectedNote[]; meta: { commit: string; code?: string; savedAt: string } } | null {
  const f = realUploads().find((x) => x.startsWith(prefix));
  if (!f) return null;
  const name = f.replace(/\.[^.]+$/, '');
  const v = loadVision(kind, name, path.join(realDir(), f));
  return v ? { name, notes: v.result.notes, meta: { commit: v.commit, code: v.code, savedAt: v.savedAt } } : null;
}

export function makeLabels(kind: string, notes?: Map<string, DetectedNote[]>): LabelsFile | string {
  const [refPrefix, estPrefix] = PAIRS[0];
  const get = (prefix: string) => {
    for (const [name, ns] of notes ?? []) if (name.startsWith(prefix)) return { name, notes: ns, meta: { commit: 'this run', savedAt: new Date().toISOString() } };
    return cached(kind, prefix);
  };
  const ref = get(refPrefix);
  const est = get(estPrefix);
  if (!ref || !est) return `needs vision results of ${kind} for ${refPrefix} and ${estPrefix}`;
  const al = alignNotes(ref.notes, est.notes);
  if (al.pairs < 20) return `the uploads do not align (${al.pairs} pairs)`;
  const onEst = ref.notes.map((n) => ({ pitch: n.pitch, onset: (n.onset - al.b) / al.a, offset: (n.offset - al.b) / al.a }));
  return {
    kind,
    ref: ref.name,
    est: est.name,
    alignment: { a: al.a, b: al.b, pairs: al.pairs },
    vision: { [ref.name]: ref.meta, [est.name]: est.meta },
    madeAt: new Date().toISOString(),
    ...restrikeLabels(onEst, est.notes),
  };
}

function main() {
  const { values } = parseArgs({ options: { kind: { type: 'string', default: 'real' } } });
  const l = makeLabels(values.kind);
  if (typeof l === 'string') {
    log(l);
    process.exitCode = 2;
    return;
  }
  fs.mkdirSync(path.dirname(labelsFile()), { recursive: true });
  fs.writeFileSync(labelsFile(), JSON.stringify(l));
  log(`${l.positives.length} positives (re-strikes ${l.ref} draws inside a note ${l.est} holds), ${l.negatives.length} hard negatives (other onsets inside notes both hold); ${labelsFile()}`);
}

if (import.meta.main) main();
