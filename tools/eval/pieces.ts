import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { cacheDir } from './cli.ts';
import { fnv1a } from './degrade.ts';
import { builtCorpusSets, loadCorpus, loadPiece, repoPath, type PieceTruth } from './truth.ts';

export const EXTRA_PIECES: Record<string, string[]> = {
  xI: ['--seed', '23', '--time', '4/4', '--key', 'F#', '--tempo', '80', '--complexity', '2', '--lh', 'broken'],
  xJ: ['--seed', '22', '--time', '12/8', '--key', 'Bb', '--tempo', '75', '--lh', 'broken'],
  xK: ['--seed', '23', '--time', '3/4', '--key', 'D', '--minor', '--tempo', '132', '--pickup', '1', '--lh', 'bass-chord'],
  xL: ['--seed', '24', '--time', '4/4', '--key', 'Ab', '--tempo', '88', '--pickup', '0.5', '--complexity', '3', '--lh', 'alberti'],
  xM: ['--seed', '25', '--time', '9/8', '--key', 'E', '--minor', '--tempo', '90', '--lh', 'bass-chord'],
  xN: ['--seed', '26', '--time', '2/4', '--key', 'Db', '--tempo', '66', '--complexity', '3', '--triplets', '--lh', 'octaves'],
  xO: ['--seed', '28', '--time', '4/4', '--key', 'C', '--minor', '--tempo', '100', '--humanize', '25', '--legato', '0.8', '--lh', 'block'],
  xP: ['--seed', '28', '--time', '6/8', '--key', 'G', '--tempo', '120', '--pickup', '0.5', '--lh', 'broken'],
};

export interface PieceEntry {
  id: string;
  source: string;
  truth: PieceTruth;
}

const python = () => process.env.KEYFALL_PYTHON ?? 'python';

export function ensureExtraPiece(id: string): string {
  const args = ['--measures', '16', ...EXTRA_PIECES[id]];
  const compose = repoPath('tools', 'synth', 'compose.py');
  const dir = cacheDir('pieces');
  const key = fnv1a(args.join(' ') + fs.readFileSync(compose, 'utf8')).toString(16);
  const file = path.join(dir, `piece-${id}-${key}.json`);
  if (fs.existsSync(file)) return file;
  fs.mkdirSync(dir, { recursive: true });
  const r = spawnSync(python(), [compose, file, ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`compose.py ${id} failed: ${(r.stderr || r.error?.message || '').trim().split('\n').pop()}`);
  return file;
}

export function loadPieces(opts: { corpusDirs?: string[]; extra: boolean; only?: string[] | null }): { pieces: PieceEntry[]; warnings: string[] } {
  const warnings: string[] = [];
  const pieces: PieceEntry[] = [];
  const want = (id: string) => !opts.only || opts.only.includes(id);
  const dirs = opts.corpusDirs ?? builtCorpusSets().map((s) => repoPath('tests', 'media', s));
  if (!dirs.length) warnings.push('no corpus built: corpus pieces skipped');
  for (const dir of dirs) {
    for (const c of loadCorpus(dir) ?? []) {
      if (!want(c.piece) || pieces.some((p) => p.id === c.piece)) continue;
      pieces.push({ id: c.piece, source: `${c.set}/${path.basename(c.score)}`, truth: loadPiece(c.score) });
    }
  }
  if (opts.extra) {
    for (const id of Object.keys(EXTRA_PIECES)) {
      if (!want(id)) continue;
      try {
        const file = ensureExtraPiece(id);
        pieces.push({ id, source: `compose.py ${EXTRA_PIECES[id].join(' ')}`, truth: loadPiece(file) });
      } catch (e) {
        warnings.push((e as Error).message);
      }
    }
  }
  pieces.sort((a, b) => a.id.localeCompare(b.id));
  return { pieces, warnings };
}
