import fs from 'node:fs';
import path from 'node:path';
import { TPQ } from '../../src/core/contracts.ts';
import type { NoteInput, ScoreOptions, ScoreResult } from '../../src/core/contracts.ts';
import { cacheDir } from './cli.ts';
import { stageError, type StageError, type StageStatus } from './session-run.ts';
import type { Impl, NotationStages } from './stages.ts';
import { checkXml, type SchemaFile, type XmlCheck } from './xsd.ts';

export interface ScoreRun {
  status: StageStatus;
  error?: StageError;
  result?: ScoreResult;
  failed?: string[];
  ms: number;
}

// same chain as src/core/notation/index.ts
function staged(st: NotationStages, notes: NoteInput[], opts: ScoreOptions): { result?: ScoreResult; failed: string[] } {
  const failed: string[] = [];
  const attempt = <T>(name: string, f: () => T, fallback: T): T => {
    try {
      return f();
    } catch (e) {
      failed.push(`${name}: ${(e as Error).message}`);
      return fallback;
    }
  };
  const rhythm = attempt('rhythm', () => st.analyzeRhythm(notes, opts), null);
  if (!rhythm) return { failed };
  const model = attempt('pitch', () => st.assignPitch(rhythm, opts), null);
  if (!model) return { failed };
  const key = model.keys[0] ?? { tick: 0, fifths: 0, mode: 'major' as const };
  const result: ScoreResult = {
    model,
    musicxml: attempt('musicxml', () => st.toMusicXml(model), ''),
    midi: attempt('midi', () => st.toScoreMidi(model), new Uint8Array()),
    midiRaw: attempt('midi raw', () => st.toRawMidi(notes, opts.title), new Uint8Array()),
    summary: {
      tempo: rhythm.tempos[0]?.bpm ?? 120,
      timeSignature: rhythm.timeSignature,
      keyFifths: key.fifths,
      mode: key.mode,
      pickupQuarters: rhythm.pickupTicks / TPQ,
      measures: model.measures,
      notes: model.notes.length,
      regime: rhythm.regime,
      quantizeErrorMs: rhythm.quantizeErrorMs,
    },
    alternatives: rhythm.alternatives,
    warnings: rhythm.warnings,
  };
  return { result, failed };
}

export function runScore(impl: Impl, notes: NoteInput[], opts: ScoreOptions): ScoreRun {
  if (!impl.buildScore) return { status: 'error', error: impl.importErrors.find((e) => e.stage.includes('notation')), ms: 0 };
  const t0 = performance.now();
  try {
    const result = impl.buildScore(notes, opts);
    return { status: 'ok', result, ms: performance.now() - t0 };
  } catch (e) {
    const error = stageError('buildScore', e);
    const ms = performance.now() - t0;
    if (!impl.notation) return { status: error.status, error, ms };
    const s = staged(impl.notation, notes, opts);
    return { status: error.status, error, result: s.result, failed: s.failed, ms };
  }
}

export async function checkXmlSafe(docs: { name: string; xml: string }[], schemas: SchemaFile[] | null): Promise<Map<string, XmlCheck>> {
  try {
    return await checkXml(docs, schemas);
  } catch (e) {
    const msg = `xmllint failed: ${(e as Error).message}`;
    return new Map(docs.map((d) => [d.name, { mode: schemas ? 'xsd' : 'well-formed', valid: false, errors: [msg] }]));
  }
}

export function saveOutputs(kind: string, name: string, r: ScoreResult): string {
  const dir = cacheDir('out', kind);
  fs.mkdirSync(dir, { recursive: true });
  if (r.musicxml) fs.writeFileSync(path.join(dir, `${name}.musicxml`), r.musicxml);
  if (r.midi.byteLength) fs.writeFileSync(path.join(dir, `${name}.mid`), r.midi);
  if (r.midiRaw.byteLength) fs.writeFileSync(path.join(dir, `${name}.raw.mid`), r.midiRaw);
  return dir;
}
