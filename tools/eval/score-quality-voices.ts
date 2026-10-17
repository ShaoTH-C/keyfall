import { assignPitchDetailed } from '../../src/core/notation/pitch/index.ts';
import { loadDir, pieceRhythm } from '../../tests/core/notation/pitch/pieces.ts';

for (const dir of process.argv.slice(2)) {
  let notes = 0;
  let v2 = 0;
  let changed = 0;
  let change = 0;
  let shortened = 0;
  for (const { piece } of loadDir(dir)) {
    const r = pieceRhythm(piece);
    const end = new Map(r.notes.map((n) => [n.id, n.end]));
    const m = assignPitchDetailed(r, { title: 't' }).model;
    for (const n of m.notes) {
      notes++;
      if (n.voice === 2) v2++;
      const e = end.get(n.id)!;
      if (n.end !== e) {
        changed++;
        change += Math.abs(n.end - e) / 960;
        if (n.end < e) shortened++;
      }
    }
  }
  const pct = (x: number) => ((100 * x) / Math.max(1, notes)).toFixed(1);
  console.log(`${dir.split(/[\/]/).pop()}: ${notes} notes, voice 2 ${pct(v2)}%, ends changed ${pct(changed)}% (shortened ${pct(shortened)}%), mean change ${(change / Math.max(1, changed)).toFixed(2)} q`);
}
