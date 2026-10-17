// usage: node tests/core/notation/rhythm/eval.ts <dir> [config,...] [--prefix piece-] [--rows]
import { analyzeRhythm } from '../../../../src/core/notation/rhythm/index.ts';
import { degrade } from './degrade.ts';
import type { Degradation } from './degrade.ts';
import { loadDir } from './pieces.ts';
import type { Piece } from './pieces.ts';
import { scoreResult } from './score.ts';
import type { PieceScore } from './score.ts';

export const CONFIGS: Record<string, Degradation> = {
  exact: {},
  fps60: { fps: 60, jitterMs: 2, reportSigma: true },
  fps30: { fps: 30, jitterMs: 2, reportSigma: true },
  fps30nosigma: { fps: 30 },
  video30: { fps: 30, jitterMs: 2, gate: [0.85, 1], mergeSame: true, dropout: 0.005, handSwap: 0.02, reportSigma: true },
  video60nohands: { fps: 60, jitterMs: 2, gate: [0.85, 1], mergeSame: true, dropout: 0.005, noHands: true, reportSigma: true },
  human15: { jitterMs: 15, gate: [0.85, 1.05] },
  drift: { drift: { depth: 0.05, period: 32, rit: 0.15 }, jitterMs: 10, gate: [0.85, 1.05] },
  cut: { cut: true },
  cut30: { cut: true, fps: 30, jitterMs: 2, gate: [0.85, 1], mergeSame: true, dropout: 0.005, handSwap: 0.02, reportSigma: true },
};

export function evaluate(pieces: Piece[], d: Degradation): PieceScore[] {
  return pieces.map((p, i) => {
    const dg = degrade(p, { seed: 1000 + i, ...d });
    const t0 = performance.now();
    const r = analyzeRhythm(dg.input, { title: p.name });
    return scoreResult(p, dg, r, performance.now() - t0, !!d.drift || p.drift > 0);
  });
}

export function summarise(rows: PieceScore[]): Record<string, string> {
  const n = rows.length;
  const cnt = (f: (r: PieceScore) => boolean) => `${rows.filter(f).length}/${n}`;
  const mean = (f: (r: PieceScore) => number) => ((100 * rows.reduce((s, r) => s + f(r), 0)) / Math.max(1, n)).toFixed(1);
  const ms = rows.map((r) => r.ms).sort((a, b) => a - b);
  return {
    tempo: cnt((r) => r.tempoOk),
    tempoMod2: cnt((r) => r.tempoOkMod),
    meter: cnt((r) => r.meterOk),
    pickup: cnt((r) => r.pickupOk),
    allThree: cnt((r) => r.tempoOk && r.meterOk && r.pickupOk),
    'pos%': mean((r) => r.pos),
    'posQ%': mean((r) => r.posQ),
    'inBar%': mean((r) => r.inBar),
    'dur%': mean((r) => r.dur),
    'pos>=95%': cnt((r) => r.pos >= 0.95),
    msMedian: (ms[n >> 1] ?? 0).toFixed(1),
    msMax: (ms[n - 1] ?? 0).toFixed(1),
  };
}

function row(r: PieceScore): string {
  const f = (x: number) => (100 * x).toFixed(1);
  return [
    r.name.padEnd(22),
    `${r.tempo}->${r.tempoEst}`.padEnd(14),
    `${r.meter}->${r.meterEst}`.padEnd(11),
    `${r.pickup}->${r.pickupEst}`.padEnd(9),
    `pos ${f(r.pos).padStart(5)}`,
    `posQ ${f(r.posQ).padStart(5)}`,
    `dur ${f(r.dur).padStart(5)}`,
    r.regime.slice(0, 5),
    `err ${r.errMs.toFixed(1)}ms`,
    `${r.ms.toFixed(0)}ms`,
  ].join(' ');
}

if (process.argv[1]?.endsWith('eval.ts')) {
  const args = process.argv.slice(2);
  const dir = args[0];
  const flag = (k: string) => {
    const i = args.indexOf(k);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const names = (args[1] && !args[1].startsWith('--') ? args[1] : Object.keys(CONFIGS).join(',')).split(',');
  const pieces = loadDir(dir, flag('--prefix') ?? '');
  for (const name of names) {
    const rows = evaluate(pieces, CONFIGS[name]);
    console.log(`\n## ${name} (${pieces.length} pieces)`);
    if (args.includes('--rows')) for (const r of rows) console.log(row(r));
    console.log(JSON.stringify(summarise(rows)));
  }
}
