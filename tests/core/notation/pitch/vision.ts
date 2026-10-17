import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { DetectedNote, ScoreModel } from '../../../../src/core/contracts.ts';
import { assignPitchDetailed } from '../../../../src/core/notation/pitch/index.ts';
import { analyzeRhythm } from '../../../../src/core/notation/rhythm/index.ts';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const cache = `${root}tests/eval/.cache/vision`;
const corpus = `${root}tests/media/corpus`;

interface TruthNote {
  pitch: number;
  onset: number;
  hand: 'L' | 'R';
}

const readVision = (file: string): { notes: DetectedNote[]; colorScheme: string } => JSON.parse(fs.readFileSync(file, 'utf8')).result;

function matchTruth(notes: DetectedNote[], truth: TruthNote[]): Map<number, TruthNote> {
  const votes = new Map<number, number>();
  for (const n of notes) {
    for (const t of truth) {
      if (t.pitch !== n.pitch) continue;
      const d = Math.round((t.onset - n.onset) / 0.01);
      if (Math.abs(d) < 1000) votes.set(d, (votes.get(d) ?? 0) + 1);
    }
  }
  const off = ([...votes.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0) * 0.01;
  const used = new Set<number>();
  const out = new Map<number, TruthNote>();
  notes.forEach((n, i) => {
    let best = -1;
    let bd = 0.05;
    truth.forEach((t, k) => {
      const d = Math.abs(t.onset - (n.onset + off));
      if (!used.has(k) && t.pitch === n.pitch && d < bd) {
        bd = d;
        best = k;
      }
    });
    if (best >= 0) {
      used.add(best);
      out.set(i, truth[best]);
    }
  });
  return out;
}

function staffRight(m: ScoreModel, match: Map<number, TruthNote>): [number, number] {
  let ok = 0;
  let n = 0;
  for (const q of m.notes) {
    const t = match.get(q.id);
    if (!t) continue;
    n++;
    if ((t.hand === 'R' ? 1 : 2) === q.staff) ok++;
  }
  return [ok, n];
}

const pct = (a: number, b: number) => `${((100 * a) / Math.max(1, b)).toFixed(1)}%`;
const sets = process.argv.slice(2);
const cases: { name: string; truth: string }[] = fs.existsSync(`${corpus}/corpus.json`) ? JSON.parse(fs.readFileSync(`${corpus}/corpus.json`, 'utf8')) : [];
for (const set of sets.length ? sets : ['corpus']) {
  const tot = [0, 0, 0];
  for (const c of cases) {
    const file = `${cache}/${set}/${c.name}.json`;
    if (!fs.existsSync(file)) continue;
    const v = readVision(file);
    const match = matchTruth(v.notes, JSON.parse(fs.readFileSync(`${corpus}/${c.truth}`, 'utf8')).notes);
    const r = analyzeRhythm(v.notes, { title: c.name });
    const withLabels = assignPitchDetailed(r, { title: 't' });
    const noLabels = assignPitchDetailed({ ...r, notes: r.notes.map((n) => ({ ...n, hand: null })) }, { title: 't' });
    const [ok, n] = staffRight(withLabels.model, match);
    const [okFree] = staffRight(noLabels.model, match);
    let handOk = 0;
    for (const [i, t] of match) if (v.notes[i].hand === t.hand) handOk++;
    tot[0] += ok;
    tot[1] += okFree;
    tot[2] += n;
    console.log(`${set}/${c.name}`.padEnd(24), v.colorScheme.padEnd(7), `matched ${n}`.padEnd(12), `vision hands ${pct(handOk, match.size)}`.padEnd(20), `staff ${pct(ok, n)} [${withLabels.staffSource}]`.padEnd(22), `without labels ${pct(okFree, n)}`);
  }
  if (tot[2]) console.log(`${set} pooled: staff ${pct(tot[0], tot[2])}, without labels ${pct(tot[1], tot[2])}\n`);
}
for (const name of ['bili-BV1zvcXzAEqe', 'yt-kzVKNVEeu7k']) {
  const file = `${cache}/real/${name}.json`;
  if (!fs.existsSync(file)) continue;
  const r = analyzeRhythm(readVision(file).notes, { title: name });
  const m = assignPitchDetailed(r, { title: 't' }).model;
  const bar = (m.timeSignature[0] * 4 * 960) / m.timeSignature[1];
  const keys = m.keys.map((k) => `bar ${Math.round((k.tick + m.pickupTicks) / bar)}: ${k.fifths} ${k.mode}`).join(', ');
  console.log(`${name}: ${m.notes.length} notes, ${m.measures} bars, ${r.timeSignature.join('/')}, keys ${keys}`);
}
