import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { TPQ } from '../../src/core/contracts.ts';
import type { ArrangeContext, ArrangeLevel, ArrangeNote, ArrangeResult, VisionResult } from '../../src/core/contracts.ts';
import { analyze } from '../../src/core/arrange/analysis.ts';
import { makeGrid } from '../../src/core/arrange/grid.ts';
import { DIFFICULTY_LABELS, arrange, rhythmContext } from '../../src/core/arrange/index.ts';
import { capViolations } from '../../src/core/arrange/rules.ts';
import type { AutoLevel } from '../../src/core/arrange/rules.ts';
import { prepareScore } from '../../src/core/notation/index.ts';
import { cacheDir, log, splitList, throttleSelf } from './cli.ts';
import { loadPieces } from './pieces.ts';
import { PAIRS } from './real.ts';
import type { PieceTruth } from './truth.ts';

const { values } = parseArgs({
  options: {
    only: { type: 'string' },
    'no-real': { type: 'boolean', default: false },
    json: { type: 'string' },
    'no-throttle': { type: 'boolean', default: false },
  },
});
if (!values['no-throttle']) log(throttleSelf());

interface Input {
  name: string;
  notes: ArrangeNote[];
  ctx: ArrangeContext;
}

function pieceInput(name: string, t: PieceTruth): Input {
  const [num, den] = t.score.time;
  const pickup = Math.round(t.score.pickup * TPQ);
  const notes = t.notes.map((n, id): ArrangeNote => {
    const start = Math.round(n.beat * TPQ);
    return { id, pitch: n.pitch, start, end: start + Math.max(1, Math.round(n.dur * TPQ)), staff: n.hand === 'L' ? 2 : 1, velocity: n.velocity };
  });
  return {
    name,
    notes,
    ctx: {
      beatTicks: den === 8 && num % 3 === 0 && num >= 6 ? 1.5 * TPQ : (4 / den) * TPQ,
      barTicks: Math.round((num * 4 * TPQ) / den),
      pickupTicks: pickup,
      timeSignature: [num, den],
      tempos: [{ tick: -pickup, bpm: t.score.tempo }],
    },
  };
}

function realInputs(): Input[] {
  const out: Input[] = [];
  for (const name of PAIRS.flat()) {
    const file = path.join(cacheDir('vision', 'real'), `${name}.json`);
    if (!fs.existsSync(file)) {
      log(`${name}: no cached vision result, skipped`);
      continue;
    }
    const cached = JSON.parse(fs.readFileSync(file, 'utf8')) as { result: VisionResult };
    const draft = prepareScore({ notes: cached.result.notes }, { title: name });
    const conf = cached.result.notes.map((n) => n.confidence);
    const notes = draft.notes.map((n): ArrangeNote => ({ id: n.id, pitch: n.pitch, start: n.start, end: n.end, staff: n.staff, velocity: n.velocity, confidence: conf[n.id] }));
    out.push({ name, notes, ctx: { ...rhythmContext(draft.rhythm), staffSource: draft.staffSource } });
  }
  return out;
}

const only = splitList(values.only);
const { pieces, warnings } = loadPieces({ extra: true, only: null });
for (const w of warnings) log(w);
const inputs: Input[] = pieces.map((p) => pieceInput(p.id, p.truth));
if (!values['no-real']) inputs.push(...realInputs());
const chosen = only ? inputs.filter((i) => only.some((o) => i.name === o || i.name === `piece-${o}` || i.name.startsWith(o))) : inputs;

const label = (r: ArrangeResult['before']) => `${r.score.toFixed(1)} ${DIFFICULTY_LABELS[r.level - 1]}`;
const rows: Record<string, unknown>[] = [];
console.log('| piece | level | notes | omitted by reason | octave / extend | difficulty | melody kept | caps | flagged bars |');
console.log('|---|---|---|---|---|---|---|---|---|');
for (const inp of chosen) {
  const grid = makeGrid(inp.ctx);
  const melody = analyze(inp.notes, grid).melody;
  for (const level of [0, 1, 2, 3, 4] as ArrangeLevel[]) {
    const t0 = performance.now();
    const r = arrange(inp.notes, inp.ctx, { level });
    const ms = Math.round(performance.now() - t0);
    const kept = new Set(r.notes.map((n) => n.id));
    const byReason = new Map<string, number>();
    let oct = 0;
    let ext = 0;
    for (const e of r.edits) {
      if (e.op === 'omit') byReason.set(e.reason, (byReason.get(e.reason) ?? 0) + 1);
      else if (e.op === 'octave') oct++;
      else if (e.op === 'extend') ext++;
    }
    const retained = [...melody].filter((id) => kept.has(id)).length / Math.max(1, melody.size);
    const caps = level ? capViolations(r.notes, grid, level as AutoLevel).length : 0;
    const flags = new Map<string, number>();
    for (const f of r.after.flags ?? []) flags.set(f.code, (flags.get(f.code) ?? 0) + 1);
    const reasons = [...byReason].map(([k, v]) => `${k} ${v}`).join(', ') || '-';
    console.log(
      `| ${inp.name} | ${level} | ${inp.notes.length} -> ${r.notes.length} | ${reasons} | ${oct} / ${ext} | ${label(r.before)} -> ${label(r.after)} | ${(100 * retained).toFixed(1)}% | ${level ? (caps ? `${caps} over` : 'ok') : '-'} | ${[...flags].map(([k, v]) => `${k} ${v}`).join(', ') || '-'} |`,
    );
    rows.push({ piece: inp.name, level, before: r.before, after: r.after, notes: r.notes.length, edits: Object.fromEntries(byReason), oct, ext, retained, caps, flags: Object.fromEntries(flags), ms });
  }
}
for (const inp of chosen) {
  const r = arrange(inp.notes, inp.ctx, { level: 0 });
  log(`${inp.name}: ${r.before.reasons.join(' / ')}  features ${JSON.stringify(r.before.features)}`);
}
if (values.json) fs.writeFileSync(values.json, JSON.stringify(rows, null, 1));
