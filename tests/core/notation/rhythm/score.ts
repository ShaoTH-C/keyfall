import { TPQ } from '../../../../src/core/contracts.ts';
import type { RhythmResult } from '../../../../src/core/contracts.ts';
import type { Degraded } from './degrade.ts';
import type { Piece } from './pieces.ts';

export interface PieceScore {
  name: string;
  tempo: number;
  tempoEst: number;
  tempoOk: boolean;
  tempoOkMod: boolean;
  meter: string;
  meterEst: string;
  meterOk: boolean;
  pickup: number;
  pickupEst: number;
  pickupOk: boolean;
  pos: number;
  posQ: number;
  inBar: number;
  dur: number;
  regime: string;
  errMs: number;
  ms: number;
}

function mainTempo(r: RhythmResult): number {
  const end = Math.max(...r.notes.map((n) => n.end), 1);
  const spans = r.tempos.map((t, i) => ({ bpm: t.bpm, w: Math.max(0, (r.tempos[i + 1]?.tick ?? end) - t.tick) }));
  spans.sort((a, b) => a.bpm - b.bpm);
  const total = spans.reduce((s, x) => s + x.w, 0);
  let acc = 0;
  for (const x of spans) {
    acc += x.w;
    if (acc >= total / 2) return x.bpm;
  }
  return r.tempos[0]?.bpm ?? 0;
}

function performedTempo(p: Piece, d: Degraded): number {
  let n = 0;
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let sxy = 0;
  d.input.forEach((x, i) => {
    const b = p.notes[d.truth[i]].beat;
    n++;
    sx += b;
    sy += x.onset;
    sxx += b * b;
    sxy += b * x.onset;
  });
  const slope = (sxy - (sx * sy) / n) / (sxx - (sx * sx) / n);
  return 60 / slope;
}

const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;

export function scoreResult(p: Piece, d: Degraded, r: RhythmResult, ms: number, drifting = false): PieceScore {
  const tempoEst = mainTempo(r);
  const ref = drifting ? performedTempo(p, d) : p.tempo;
  const ok = (x: number) => Math.abs(x / ref - 1) <= 0.02;
  const barQ = (p.time[0] * 4) / p.time[1];
  const estBarQ = (r.timeSignature[0] * 4) / r.timeSignature[1];
  let pos = 0;
  let posQ = 0;
  let inBar = 0;
  const meterOk = p.time[0] === r.timeSignature[0] && p.time[1] === r.timeSignature[1];
  const mod = (x: number, m: number) => ((x % m) + m) % m;
  let dur = 0;
  let durN = 0;
  for (const n of r.notes) {
    const k = n.id;
    const t = p.notes[d.truth[k]];
    const q = n.start / TPQ;
    if (near(q, t.beat)) posQ++;
    const tb = Math.floor(t.beat / barQ + 1e-9);
    const eb = Math.floor(q / estBarQ + 1e-9);
    if (tb === eb && near(t.beat - tb * barQ, q - eb * estBarQ)) pos++;
    if (meterOk && near(mod(t.beat, barQ), mod(q, barQ))) inBar++;
    if (d.durValid[k]) {
      durN++;
      if (near((n.end - n.start) / TPQ, t.dur)) dur++;
    }
  }
  const n = Math.max(1, r.notes.length);
  return {
    name: p.name,
    tempo: Math.round(ref * 10) / 10,
    tempoEst,
    tempoOk: ok(tempoEst),
    tempoOkMod: ok(tempoEst) || ok(tempoEst * 2) || ok(tempoEst / 2),
    meter: p.time.join('/'),
    meterEst: r.timeSignature.join('/'),
    meterOk,
    pickup: p.pickup,
    pickupEst: r.pickupTicks / TPQ,
    pickupOk: near(r.pickupTicks / TPQ, p.pickup),
    pos: pos / n,
    posQ: posQ / n,
    inBar: inBar / n,
    dur: dur / Math.max(1, durN),
    regime: r.regime,
    errMs: r.quantizeErrorMs,
    ms,
  };
}
