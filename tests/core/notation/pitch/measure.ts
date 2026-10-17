import { evaluatePiece, summarize } from './metrics.ts';
import { corpusPieces, loadDir } from './pieces.ts';

const args = process.argv.slice(2);
const verbose = args.includes('-v');
const dirs = args.filter((a) => a !== '-v');
const pieces = dirs.length ? dirs.flatMap(loadDir) : corpusPieces();
const t0 = performance.now();
const ms = pieces.map(({ name, piece }) => evaluatePiece(name, piece));
const ms1 = (performance.now() - t0) / Math.max(1, ms.length);
const pct = (x: number) => (100 * x).toFixed(1);
for (const m of ms) {
  const bad = !m.keyEnharmonic || m.spellFixed < 0.98 || m.staffNoHands < 0.9 || m.keyChanges > 0;
  if (!verbose && !bad) continue;
  console.log(
    [
      m.name.padEnd(28),
      `key ${m.truthFifths}${m.truthMinor ? 'm' : ''} -> ${m.fifths}${m.mode === 'minor' ? 'm' : ''}${m.keyChanges ? ` (+${m.keyChanges} changes)` : ''}`.padEnd(24),
      m.barKeyAcc === null ? '' : `barkey ${pct(m.barKeyAcc)}`,
      `spell ${pct(m.spellRaw)}/${pct(m.spellFixed)}`,
      `chrom ${m.chromaticOk}/${m.chromaticNotes}`,
      `staff ${pct(m.staffNoHands)}`,
      m.errors.slice(0, 6).join(' '),
    ].join('  '),
  );
}
const s = summarize(ms);
console.log(
  `\n${s.pieces} pieces, ${s.notes} notes, ${ms1.toFixed(1)} ms/piece (both runs)\n` +
    `key signature exact ${s.keyExact}/${s.pieces}, up to enharmonic ${s.keyEnharmonic}/${s.pieces}, pieces with key changes ${s.keyChangePieces}\n` +
    `spelling vs truth ${pct(s.spellRaw)}%, vs truth with musical leading tones ${pct(s.spellFixed)}% (diatonic ${pct(s.diatonic)}%, chromatic ${pct(s.chromatic)}% of ${s.chromaticNotes})\n` +
    `spelling in pieces whose first signature is exact ${pct(s.spellKeyOk)}%\n` +
    `staff accuracy without hands ${pct(s.staffNoHands)}%\n` +
    `rule violations ${s.violations}`,
);
