// node tools/grades/run.ts --manifest list.json --out scores.csv [--shard 0/4] [--max-seconds 600]
// manifest: [{ "id": "...", "file": "path.mid", ...label fields copied to the CSV }]
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import type { ArrangeNote } from '../../src/core/contracts.ts';
import { assessDifficulty, rhythmContext } from '../../src/core/arrange/index.ts';
import { COMPONENTS } from '../../src/core/arrange/difficulty.ts';
import { importScore } from '../../src/core/import/index.ts';
import { prepareScore } from '../../src/core/notation/index.ts';

const { values } = parseArgs({
  options: {
    manifest: { type: 'string' },
    out: { type: 'string' },
    shard: { type: 'string', default: '0/1' },
    'max-seconds': { type: 'string', default: '900' },
  },
});
if (!values.manifest || !values.out) throw new Error('--manifest and --out are required');

interface Row {
  id: string;
  file: string;
  [k: string]: unknown;
}

const rows = JSON.parse(fs.readFileSync(values.manifest, 'utf8')) as Row[];
const [si, sn] = (values.shard as string).split('/').map(Number);
const mine = rows.filter((_, i) => i % sn === si);
const maxSeconds = Number(values['max-seconds']);
const labelKeys = [...new Set(rows.flatMap((r) => Object.keys(r)))].filter((k) => k !== 'id' && k !== 'file');
const head = ['id', 'file', ...labelKeys, 'status', 'ms', 'notes', 'seconds', 'tempo', 'metre', 'regime', 'score', 'level', ...COMPONENTS.map((c) => `c_${c}`)];
const csv = (v: unknown) => {
  const s = v === undefined || v === null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const fresh = !fs.existsSync(values.out) || fs.statSync(values.out).size === 0;
const out = fs.createWriteStream(values.out, { flags: fresh ? 'w' : 'a' });
if (fresh) out.write(head.join(',') + '\n');

let done = 0;
for (const r of mine) {
  const t0 = performance.now();
  const line: Record<string, unknown> = { id: r.id, file: r.file };
  for (const k of labelKeys) line[k] = r[k];
  try {
    const bytes = new Uint8Array(fs.readFileSync(r.file));
    const imported = importScore(bytes, path.basename(r.file));
    const src = imported.source;
    const lastTick = src.rhythm ? Infinity : NaN;
    let notes = src.notes;
    if (!src.rhythm && Number.isNaN(lastTick)) {
      const end = notes.reduce((m, n) => Math.max(m, n.offset), 0);
      if (end > maxSeconds) notes = notes.filter((n) => n.onset < maxSeconds);
    }
    const draft = prepareScore({ notes, rhythm: src.rhythm }, { title: r.id });
    const an: ArrangeNote[] = draft.notes.map((n) => ({ id: n.id, pitch: n.pitch, start: n.start, end: n.end, staff: n.staff, velocity: n.velocity }));
    const rep = assessDifficulty(an, { ...rhythmContext(draft.rhythm), staffSource: draft.staffSource });
    const rh = draft.rhythm;
    Object.assign(line, {
      status: 'ok',
      notes: an.length,
      seconds: Math.round(notes.reduce((m, n) => Math.max(m, n.offset), 0)),
      tempo: rh.tempos[0]?.bpm?.toFixed(1),
      metre: rh.timeSignature.join('/'),
      regime: rh.regime,
      score: rep.score.toFixed(2),
      level: rep.level,
    });
    for (const c of COMPONENTS) line[`c_${c}`] = rep.components ? rep.components[c].toFixed(4) : '';
  } catch (e) {
    line.status = `error: ${(e as Error).message}`.replace(/\s+/g, ' ').slice(0, 200);
  }
  line.ms = Math.round(performance.now() - t0);
  out.write(head.map((k) => csv(line[k])).join(',') + '\n');
  done++;
  if (done % 25 === 0) console.log(`${done}/${mine.length}`);
}
out.end();
console.log(`done ${done}/${mine.length}`);
