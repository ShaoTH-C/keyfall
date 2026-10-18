import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { TPQ } from '../../src/core/contracts.ts';
import type { ScoreModel, ScoreOptions, VisionResult } from '../../src/core/contracts.ts';
import { prepareScore } from '../../src/core/notation/index.ts';
import { DEFAULT_PITCH_PARAMS, assignPitchDetailed, finishPitch } from '../../src/core/notation/pitch/index.ts';
import type { PitchParams } from '../../src/core/notation/pitch/index.ts';
import { loadDir, pieceRhythm } from '../../tests/core/notation/pitch/pieces.ts';
import { cacheDir } from './cli.ts';
import { PAIRS } from './real.ts';

export interface SetVoices {
  notes: number;
  voice2: number;
  changed: number;
  shortened: number;
  meanChange: number;
}

export function setVoices(dir: string, params: PitchParams = DEFAULT_PITCH_PARAMS): SetVoices {
  const out = { notes: 0, voice2: 0, changed: 0, shortened: 0, meanChange: 0 };
  let change = 0;
  for (const { piece } of loadDir(dir)) {
    const r = pieceRhythm(piece);
    const end = new Map(r.notes.map((n) => [n.id, n.end]));
    for (const n of assignPitchDetailed(r, { title: 't' }, params).model.notes) {
      out.notes++;
      if (n.voice === 2) out.voice2++;
      const e = end.get(n.id)!;
      if (n.end === e) continue;
      out.changed++;
      change += Math.abs(n.end - e) / TPQ;
      if (n.end < e) out.shortened++;
    }
  }
  out.meanChange = change / Math.max(1, out.changed);
  return out;
}

export interface Texture {
  notes: number;
  voice2: number;
  barsRH: number;
  barsLH: number;
  runs: number;
  short: number;
  single: number;
  chords: number;
  multi: number;
}

export function texture(m: ScoreModel, beat = TPQ): Texture {
  const bar = (m.timeSignature[0] * 4 * TPQ) / m.timeSignature[1];
  const barOf = (t: number) => Math.ceil(m.pickupTicks / bar) + Math.floor(t / bar);
  const groups = new Map<string, { staff: number; voice: number; start: number; end: number; size: number }>();
  const twoVoice = new Set<string>();
  for (const n of m.notes) {
    const k = `${n.staff}:${n.voice}:${n.start}`;
    const g = groups.get(k);
    if (g) {
      g.size++;
      g.end = Math.max(g.end, n.end);
    } else groups.set(k, { staff: n.staff, voice: n.voice, start: n.start, end: n.end, size: 1 });
    if (n.voice === 2) twoVoice.add(`${n.staff}:${barOf(n.start)}`);
  }
  const t: Texture = { notes: m.notes.length, voice2: 0, barsRH: 0, barsLH: 0, runs: 0, short: 0, single: 0, chords: groups.size, multi: 0 };
  for (const g of groups.values()) if (g.size > 1) t.multi++;
  for (const k of twoVoice) k.startsWith('1:') ? t.barsRH++ : t.barsLH++;
  t.voice2 = m.notes.filter((n) => n.voice === 2).length;
  for (const staff of [1, 2]) {
    const v2 = [...groups.values()].filter((g) => g.staff === staff && g.voice === 2).sort((a, b) => a.start - b.start);
    for (let i = 0; i < v2.length; ) {
      let j = i + 1;
      let end = v2[i].end;
      while (j < v2.length && v2[j].start <= end) end = Math.max(end, v2[j++].end);
      t.runs++;
      if (end - v2[i].start < beat) t.short++;
      if (j === i + 1) t.single++;
      i = j;
    }
  }
  return t;
}

export interface RealVoices extends Texture {
  name: string;
  changed: number;
  cutHalf: number;
}

export function realVoices(cache = cacheDir('vision', 'real'), params: PitchParams = DEFAULT_PITCH_PARAMS): RealVoices[] {
  const opts: ScoreOptions = { title: 't' };
  return PAIRS.flat().map((name) => {
    const cached = JSON.parse(fs.readFileSync(path.join(cache, `${name}.json`), 'utf8')) as { result: VisionResult };
    const draft = prepareScore({ notes: cached.result.notes }, opts);
    const m = finishPitch(draft.notes, draft.rhythm, opts, params).model;
    const before = new Map(draft.rhythm.notes.map((n) => [n.id, n.end - n.start]));
    let changed = 0;
    let cutHalf = 0;
    for (const n of m.notes) {
      const d = before.get(n.id);
      if (d === undefined || n.end - n.start === d) continue;
      changed++;
      if (n.end - n.start <= 0.5 * d && d - (n.end - n.start) >= TPQ / 2) cutHalf++;
    }
    return { name, ...texture(m, draft.rhythm.beatTicks > 0 ? draft.rhythm.beatTicks : TPQ), changed, cutHalf };
  });
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { real: { type: 'boolean', default: false }, cache: { type: 'string' }, voice: { type: 'string' } },
  });
  const params: PitchParams = values.voice ? { ...DEFAULT_PITCH_PARAMS, voice: { ...DEFAULT_PITCH_PARAMS.voice, ...JSON.parse(values.voice) } } : DEFAULT_PITCH_PARAMS;
  const pct = (x: number, of: number) => `${((100 * x) / Math.max(1, of)).toFixed(1)}%`;
  for (const dir of positionals) {
    const s = setVoices(dir, params);
    console.log(
      `${path.basename(dir)}: ${s.notes} notes, voice 2 ${pct(s.voice2, s.notes)}, ends changed ${pct(s.changed, s.notes)} (shortened ${pct(s.shortened, s.notes)}), mean change ${s.meanChange.toFixed(2)} q`,
    );
  }
  if (!values.real) return;
  const rows = realVoices(values.cache, params);
  const cols: [string, (r: RealVoices) => string][] = [
    ['voice-2 notes', (r) => `${r.voice2} (${pct(r.voice2, r.notes)})`],
    ['staff-bars with voice 2 (RH / LH)', (r) => `${r.barsRH + r.barsLH} (${r.barsRH} / ${r.barsLH})`],
    ['voice-2 runs / under a beat / one chord', (r) => `${r.runs} / ${r.short} / ${r.single}`],
    ['chords / with 2+ notes', (r) => `${r.chords} / ${r.multi}`],
    ['ends changed / cut to half or less', (r) => `${r.changed} / ${r.cutHalf}`],
  ];
  console.log(`| metric | ${rows.map((r) => r.name).join(' | ')} |`);
  console.log(`|---|${rows.map(() => '---').join('|')}|`);
  for (const [label, f] of cols) console.log(`| ${label} | ${rows.map(f).join(' | ')} |`);
}

if (import.meta.main) await main();
