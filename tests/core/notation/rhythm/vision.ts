import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TPQ } from '../../../../src/core/contracts.ts';
import type { NoteInput } from '../../../../src/core/contracts.ts';
import { analyzeRhythm } from '../../../../src/core/notation/rhythm/index.ts';
import { loadPiece } from './pieces.ts';

interface TruthNote {
  pitch: number;
  onset: number;
  beat: number;
  dur: number;
}

const frac = (s: string): number => {
  const [a, b] = String(s).split('/');
  return b === undefined ? Number(a) : Number(a) / Number(b);
};

export function scoreVisionCase(detected: NoteInput[], truth: TruthNote[], piece: { tempo: number; time: [number, number]; pickup: number }) {
  const r = analyzeRhythm(detected, { title: 'vision' });
  const byPitch = new Map<number, TruthNote[]>();
  for (const t of truth) byPitch.set(t.pitch, [...(byPitch.get(t.pitch) ?? []), t]);
  const nearest = (n: NoteInput, bias: number) => {
    let best: TruthNote | null = null;
    for (const t of byPitch.get(n.pitch) ?? []) if (!best || Math.abs(t.onset + bias - n.onset) < Math.abs(best.onset + bias - n.onset)) best = t;
    return best;
  };
  const diffs = detected
    .map((n) => {
      const t = nearest(n, 0);
      return t ? n.onset - t.onset : NaN;
    })
    .filter((x) => Math.abs(x) < 0.1)
    .sort((a, b) => a - b);
  const bias = diffs[diffs.length >> 1] ?? 0;
  const barQ = (piece.time[0] * 4) / piece.time[1];
  const estBarQ = (r.timeSignature[0] * 4) / r.timeSignature[1];
  let matched = 0;
  let pos = 0;
  let dur = 0;
  for (const n of r.notes) {
    const t = nearest(detected[n.id], bias);
    if (!t || Math.abs(t.onset + bias - detected[n.id].onset) > 0.06) continue;
    matched++;
    const q = n.start / TPQ;
    const tb = Math.floor(t.beat / barQ + 1e-9);
    const eb = Math.floor(q / estBarQ + 1e-9);
    if (tb === eb && Math.abs(t.beat - tb * barQ - (q - eb * estBarQ)) < 1e-6) pos++;
    if (Math.abs((n.end - n.start) / TPQ - t.dur) < 1e-6) dur++;
  }
  const bpm = r.tempos[0].bpm;
  return {
    tempoOk: Math.abs(bpm / piece.tempo - 1) <= 0.02,
    meterOk: r.timeSignature.join('/') === piece.time.join('/'),
    pickupOk: Math.abs(r.pickupTicks / TPQ - piece.pickup) < 1e-6,
    bpm,
    meter: r.timeSignature.join('/'),
    pickup: r.pickupTicks / TPQ,
    pos: pos / Math.max(1, matched),
    dur: dur / Math.max(1, matched),
    matched,
    notes: r.notes.length,
    regime: r.regime,
  };
}

if (process.argv[1]?.endsWith('vision.ts')) {
  const args = process.argv.slice(2);
  const cache = args[0];
  const corpus = args[1] && !args[1].startsWith('--') ? args[1] : 'tests/media/corpus';
  const manifest = new Map<string, string>();
  for (const c of JSON.parse(readFileSync(join(corpus, 'corpus.json'), 'utf8'))) manifest.set(c.name, c.score);
  let all = 0;
  let n = 0;
  let pos = 0;
  let matched = 0;
  for (const f of readdirSync(cache).filter((x) => x.endsWith('.json')).sort()) {
    const name = f.replace(/\.json$/, '');
    const score = manifest.get(name);
    if (!score || !existsSync(join(corpus, `${name}.truth.json`))) continue;
    const piece = loadPiece(join(corpus, score));
    const truth = JSON.parse(readFileSync(join(corpus, `${name}.truth.json`), 'utf8')).notes.map((t: { pitch: number; onset: number; beat: string; dur: string }) => ({
      pitch: t.pitch,
      onset: t.onset,
      beat: frac(t.beat),
      dur: frac(t.dur),
    }));
    const s = scoreVisionCase(JSON.parse(readFileSync(join(cache, f), 'utf8')).result.notes, truth, piece);
    n++;
    if (s.tempoOk && s.meterOk && s.pickupOk) all++;
    pos += s.pos * s.matched;
    matched += s.matched;
    if (args.includes('--rows')) {
      console.log(`${name.padEnd(14)} ${piece.tempo}->${s.bpm} ${piece.time.join('/')}->${s.meter} pickup ${piece.pickup}->${s.pickup} pos ${(100 * s.pos).toFixed(1)} dur ${(100 * s.dur).toFixed(1)} matched ${s.matched}/${s.notes} ${s.regime}`);
    }
  }
  console.log(JSON.stringify({ cases: n, allThree: `${all}/${n}`, 'pos%': ((100 * pos) / Math.max(1, matched)).toFixed(1) }));
}
