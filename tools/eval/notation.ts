import path from 'node:path';
import { parseArgs } from 'node:util';
import { cacheDir, logAcceptance, log, splitList, throttleSelf } from './cli.ts';
import { degrade, fnv1a, RUNGS } from './degrade.ts';
import { loadPieces } from './pieces.ts';
import { defaultReportDir, gitCommit, updateReport, type NotationRun } from './report.ts';
import { evaluateScore, localTempoRange } from './score-eval.ts';
import { checkXmlSafe, runScore, saveOutputs } from './score-run.ts';
import { loadImpl, probeStages } from './stages.ts';
import { resolveCorpusDir } from './truth.ts';
import { verovioCheck } from './verovio.ts';
import { loadSchemas } from './xsd.ts';

async function main() {
  const { values } = parseArgs({
    options: {
      only: { type: 'string' },
      rungs: { type: 'string' },
      corpus: { type: 'string' },
      out: { type: 'string' },
      seed: { type: 'string', default: '1' },
      'no-extra': { type: 'boolean', default: false },
      'no-throttle': { type: 'boolean', default: false },
    },
  });
  if (!values['no-throttle']) log(`throttle: ${throttleSelf()}`);
  const rungs = splitList(values.rungs) ?? Object.keys(RUNGS);
  const bad = rungs.filter((r) => !RUNGS[r]);
  if (bad.length) throw new Error(`unknown rungs ${bad.join(', ')}; known: ${Object.keys(RUNGS).join(', ')}`);
  const { pieces, warnings } = loadPieces({ corpusDirs: values.corpus ? splitList(values.corpus)?.map(resolveCorpusDir) : undefined, extra: !values['no-extra'], only: splitList(values.only) });
  for (const w of warnings) log(w);
  if (!pieces.length) {
    log('no pieces to run');
    process.exitCode = 2;
    return;
  }
  const impl = await loadImpl();
  const stages = probeStages(impl);
  log(`stages: ${Object.entries(stages).map(([k, v]) => `${k} ${v.state}`).join(', ')}`);
  const schemas = loadSchemas();
  const runs: NotationRun[] = [];
  const seed = Number(values.seed);
  for (const rung of rungs) {
    const docs: { name: string; xml: string }[] = [];
    const byName = new Map<string, NotationRun>();
    for (const p of pieces) {
      const { notes, src } = degrade(p.truth.notes, { ...RUNGS[rung], seed: fnv1a(`${p.id}/${rung}/${seed}`) });
      const name = `${p.id}-${rung}`;
      const run = runScore(impl, notes, { title: `Piece ${p.id} (${rung})` });
      const r: NotationRun = { piece: p.id, rung, inputNotes: notes.length, status: run.status, error: run.error, failed: run.failed, ms: run.ms };
      if (run.result) {
        r.eval = evaluateScore(run.result, src, p.truth);
        if (run.result.musicxml) {
          r.verovio = await verovioCheck(run.result.musicxml);
          docs.push({ name, xml: run.result.musicxml });
        }
        if (rung === 'clean' || rung === 'fps30-all') saveOutputs('notation', name, run.result);
      }
      byName.set(name, r);
      runs.push(r);
    }
    const xml = await checkXmlSafe(docs, schemas);
    for (const [name, x] of xml) (byName.get(name) as NotationRun).xml = x;
    const ok = runs.filter((r) => r.rung === rung && r.eval);
    log(`${rung}: ${ok.length}/${pieces.length} scored, all-right ${ok.filter((r) => r.eval?.allOk).length}, errors: ${[...new Set(runs.filter((r) => r.rung === rung && r.error).map((r) => r.error?.message))].join('; ') || 'none'}`);
  }
  const report = updateReport(values.out, (r) => {
    r.stages = stages;
    r.notation = {
      ranAt: new Date().toISOString(),
      commit: gitCommit(),
      code: impl.code.score,
      pieces: pieces.map((p) => ({ id: p.id, source: p.source, score: p.truth.score, notes: p.truth.notes.length, tempoRange: localTempoRange(p.truth.notes) })),
      rungs,
      runs,
    };
  });
  logAcceptance(report);
  log(`report: ${path.join(values.out ?? defaultReportDir(), 'latest.md')}; outputs: ${cacheDir('out', 'notation')}`);
}

if (import.meta.main) await main();
