import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { AnalyzeDynamics, AnalyzePhrasing, AnalyzeSections, Loudness, NoteInput } from '../../src/core/contracts.ts';

export interface Analyzers {
  phrasing: AnalyzePhrasing | null;
  sections: AnalyzeSections | null;
  dynamics: { analyze: AnalyzeDynamics; loudness: (notes: NoteInput[]) => Loudness } | null;
  missing: string[];
}

const MODULES = {
  phrasing: 'src/core/notation/phrasing/index.ts',
  sections: 'src/core/notation/sections/index.ts',
  dynamics: 'src/core/notation/dynamics/index.ts',
};

async function load(name: keyof typeof MODULES, exports: string[], missing: string[]): Promise<Record<string, unknown> | null> {
  const url = new URL(`../../${MODULES[name]}`, import.meta.url).href;
  let mod: Record<string, unknown>;
  try {
    mod = (await import(url)) as Record<string, unknown>;
  } catch (e) {
    const msg = (e as Error).message;
    missing.push(`${MODULES[name]}: ${/Cannot find module|ERR_MODULE_NOT_FOUND/.test(msg) ? 'not written yet' : msg}`);
    return null;
  }
  const absent = exports.filter((x) => typeof mod[x] !== 'function');
  if (absent.length) {
    missing.push(`${MODULES[name]}: no export ${absent.join(', ')}`);
    return null;
  }
  return mod;
}

export async function loadAnalyzers(): Promise<Analyzers> {
  const missing: string[] = [];
  const [ph, se, dy] = await Promise.all([
    load('phrasing', ['analyzePhrasing'], missing),
    load('sections', ['analyzeSections'], missing),
    load('dynamics', ['analyzeDynamics', 'loudnessFromVelocities'], missing),
  ]);
  return {
    phrasing: ph ? (ph.analyzePhrasing as AnalyzePhrasing) : null,
    sections: se ? (se.analyzeSections as AnalyzeSections) : null,
    dynamics: dy ? { analyze: dy.analyzeDynamics as AnalyzeDynamics, loudness: dy.loudnessFromVelocities as (notes: NoteInput[]) => Loudness } : null,
    missing,
  };
}

export function analyzerSources(): Record<string, string> {
  const repo = fileURLToPath(new URL('../../', import.meta.url));
  const out: Record<string, string> = {};
  for (const mod of Object.values(MODULES)) {
    const dir = mod.slice(0, mod.lastIndexOf('/'));
    let names: string[];
    try {
      names = fs.readdirSync(repo + dir).filter((f) => f.endsWith('.ts')).sort();
    } catch {
      continue;
    }
    for (const f of names) out[`${dir}/${f}`] = createHash('sha256').update(fs.readFileSync(`${repo}${dir}/${f}`)).digest('hex').slice(0, 12);
  }
  return out;
}
