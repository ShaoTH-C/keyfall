import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

interface Piece {
  name: string;
  pitch: number[];
  onset: number[];
  dur: number[];
  hand: number[];
  beat: number;
}

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const [setPath, outPath] = args.filter((a, i) => !a.startsWith('--') && (i === 0 || !args[i - 1].startsWith('--')));
const priorPath = opt('--prior');
const staffPath = opt('--staff') ?? fileURLToPath(new URL('../../../src/core/notation/pitch/staff.ts', import.meta.url));

type Assign = (notes: { pitch: number; start: number; end: number; hand: null }[], opts: { split: 'auto'; beatTicks: number; handPrior?: Float32Array }) => { staff: (1 | 2)[] };
const mod = (await import(pathToFileURL(staffPath).href)) as { assignStaves: Assign };
const set = JSON.parse(readFileSync(setPath, 'utf8')) as { pieces: Piece[] };
const prior = priorPath ? (JSON.parse(readFileSync(priorPath, 'utf8')) as Record<string, number[]>) : null;

const out: Record<string, number[]> = {};
const t0 = performance.now();
for (const p of set.pieces) {
  const notes = p.pitch.map((pitch, i) => ({ pitch, start: p.onset[i], end: p.onset[i] + Math.max(p.dur[i], 1e-9), hand: null }));
  const opts: Parameters<Assign>[1] = { split: 'auto', beatTicks: p.beat };
  if (prior) {
    const pr = prior[p.name];
    if (!pr) throw new Error(`no prior for ${p.name}`);
    opts.handPrior = Float32Array.from(pr);
  }
  out[p.name] = mod.assignStaves(notes, opts).staff.map((s) => (s === 1 ? 1 : 0));
}
writeFileSync(outPath, JSON.stringify(out));
console.log(JSON.stringify({ pieces: set.pieces.length, staff: staffPath, prior: priorPath ?? null, ms: Math.round(performance.now() - t0) }));
