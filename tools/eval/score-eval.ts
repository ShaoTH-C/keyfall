import { TPQ } from '../../src/core/contracts.ts';
import type { QNote, ScoreResult } from '../../src/core/contracts.ts';
import { quantile } from './metrics.ts';
import type { PieceTruth, TruthNote } from './truth.ts';
import { parseNoteName } from './truth.ts';

export type TempoClass = 'exact' | 'x2' | '/2' | 'x1.5' | '/1.5' | 'other';

const TEMPO_FACTORS: [TempoClass, number][] = [['exact', 1], ['x2', 2], ['/2', 0.5], ['x1.5', 1.5], ['/1.5', 2 / 3]];

export function tempoClass(est: number, truth: number, tol = 0.02): { ratio: number; cls: TempoClass } {
  const ratio = est / truth;
  for (const [cls, f] of TEMPO_FACTORS) if (Math.abs(ratio / f - 1) <= tol) return { ratio, cls };
  return { ratio, cls: 'other' };
}

export function localTempoRange(notes: TruthNote[]): [number, number] {
  const byBeat = new Map<number, { beat: number; onsets: number[] }>();
  for (const n of notes) {
    if (!Number.isFinite(n.beat)) continue;
    const k = Math.round(n.beat * 1e6);
    const g = byBeat.get(k);
    if (g) g.onsets.push(n.onset);
    else byBeat.set(k, { beat: n.beat, onsets: [n.onset] });
  }
  const pts = [...byBeat.values()].map((g) => ({ beat: g.beat, t: quantile(g.onsets, 0.5) })).sort((a, b) => a.beat - b.beat);
  const bpm: number[] = [];
  let j = 0;
  for (let i = 0; i < pts.length; i++) {
    while (j < pts.length && pts[j].beat < pts[i].beat + 2 - 1e-9) j++;
    if (j === pts.length) break;
    const dt = pts[j].t - pts[i].t;
    if (dt > 0) bpm.push((60 * (pts[j].beat - pts[i].beat)) / dt);
  }
  return bpm.length ? [quantile(bpm, 0.1), quantile(bpm, 0.9)] : [NaN, NaN];
}

export function fittedTempo(notes: TruthNote[]): number {
  const xs = notes.filter((n) => Number.isFinite(n.beat));
  if (xs.length < 2) return NaN;
  const mx = xs.reduce((s, n) => s + n.beat, 0) / xs.length;
  const my = xs.reduce((s, n) => s + n.onset, 0) / xs.length;
  let sxy = 0;
  let sxx = 0;
  for (const n of xs) {
    sxy += (n.beat - mx) * (n.onset - my);
    sxx += (n.beat - mx) ** 2;
  }
  return sxx > 0 && sxy > 0 ? 60 / (sxy / sxx) : NaN;
}

export interface NoteScoreStats {
  truth: number;
  scored: number;
  positionOk: number;
  inBarOk: number;
  onsetOk: number;
  durationOk: number;
  staffOk: number;
  spellingOk: number;
  ioiOk: number;
  ioiTotal: number;
  ioiScale: number;
}

export interface ScoreEval {
  tempo: { est: number; main: number; mainCls: TempoClass; truth: number; truthFit: number; truthRange?: [number, number]; ratio: number; cls: TempoClass; ok: boolean; okModulo2: boolean };
  meter: { est: string; truth: string; ok: boolean };
  key: { est: number; estMode: string; truth: number; truthMode: string; ok: boolean; modeOk: boolean };
  pickup: { est: number; truth: number; ok: boolean };
  measures: { est: number; truth: number; ok: boolean };
  allOk: boolean;
  notes: NoteScoreStats;
  regime: string;
  quantizeErrorMs: number;
  tempoChanges: number;
  estNotes: number;
  warnings: string[];
}

const EPS_Q = 2 / TPQ;
const near = (a: number, b: number) => Math.abs(a - b) < EPS_Q;

function barPos(q: number, barQ: number): [number, number] {
  const bar = Math.floor((q + EPS_Q / 2) / barQ);
  return [bar, q - bar * barQ];
}

export function mainTempo(res: ScoreResult): number {
  const ts = [...res.model.tempos].sort((a, b) => a.tick - b.tick);
  if (ts.length < 2) return ts[0]?.bpm ?? res.summary.tempo;
  const count = new Array<number>(ts.length).fill(0);
  for (const q of res.model.notes) {
    let k = 0;
    while (k + 1 < ts.length && ts[k + 1].tick <= q.start) k++;
    count[k]++;
  }
  return ts[count.indexOf(Math.max(...count))].bpm;
}

// inputToTruth[k] is the truth index of input note k, or -1
export function evaluateScore(res: ScoreResult, inputToTruth: ArrayLike<number>, truth: PieceTruth): ScoreEval {
  const s = res.summary;
  const ts = truth.score;
  const tc = tempoClass(s.tempo, ts.tempo);
  const byInput = new Map<number, QNote>();
  for (const q of res.model.notes) if (!byInput.has(q.id)) byInput.set(q.id, q);
  const estBarQ = (s.timeSignature[0] * 4) / s.timeSignature[1];
  const truthBarQ = (ts.time[0] * 4) / ts.time[1];
  const st: NoteScoreStats = { truth: truth.notes.length, scored: 0, positionOk: 0, inBarOk: 0, onsetOk: 0, durationOk: 0, staffOk: 0, spellingOk: 0, ioiOk: 0, ioiTotal: 0, ioiScale: 1 };
  const scored: { t: TruthNote; q: QNote }[] = [];
  for (let k = 0; k < inputToTruth.length; k++) {
    const ti = inputToTruth[k];
    const q = byInput.get(k);
    if (ti < 0 || !q) continue;
    const t = truth.notes[ti];
    scored.push({ t, q });
    const eq = q.start / TPQ;
    const [eb, ep] = barPos(eq, estBarQ);
    const [tb, tp] = barPos(t.beat, truthBarQ);
    if (near(ep, tp)) {
      st.inBarOk++;
      if (eb === tb) st.positionOk++;
    }
    if (near(eq, t.beat)) st.onsetOk++;
    if (near((q.end - q.start) / TPQ, t.dur)) st.durationOk++;
    if (q.staff === (t.hand === 'R' ? 1 : 2)) st.staffOk++;
    const sp = parseNoteName(t.name);
    if (sp && sp.step === q.spelling.step && sp.alter === q.spelling.alter && sp.octave === q.spelling.octave) st.spellingOk++;
  }
  st.scored = scored.length;
  scored.sort((a, b) => a.t.beat - b.t.beat || a.t.pitch - b.t.pitch);
  let best = -1;
  for (const scale of [1, 2, 0.5]) {
    let ok = 0;
    let total = 0;
    for (let k = 1; k < scored.length; k++) {
      const dt = scored[k].t.beat - scored[k - 1].t.beat;
      if (near(dt, 0)) continue;
      total++;
      if (near(((scored[k].q.start - scored[k - 1].q.start) / TPQ) * scale, dt)) ok++;
    }
    if (ok > best) {
      best = ok;
      st.ioiOk = ok;
      st.ioiTotal = total;
      st.ioiScale = scale;
    }
  }
  const meterOk = s.timeSignature[0] === ts.time[0] && s.timeSignature[1] === ts.time[1];
  const keyOk = s.keyFifths === ts.fifths;
  const main = mainTempo(res);
  return {
    tempo: { est: s.tempo, main, mainCls: tempoClass(main, ts.tempo).cls, truth: ts.tempo, truthFit: fittedTempo(truth.notes), truthRange: localTempoRange(truth.notes), ratio: tc.ratio, cls: tc.cls, ok: tc.cls === 'exact', okModulo2: tc.cls === 'exact' || tc.cls === 'x2' || tc.cls === '/2' },
    meter: { est: s.timeSignature.join('/'), truth: ts.time.join('/'), ok: meterOk },
    key: { est: s.keyFifths, estMode: s.mode, truth: ts.fifths, truthMode: ts.mode, ok: keyOk, modeOk: s.mode === ts.mode },
    pickup: { est: s.pickupQuarters, truth: ts.pickup, ok: near(s.pickupQuarters, ts.pickup) },
    measures: { est: s.measures, truth: ts.measures + (ts.pickup > 0 ? 1 : 0), ok: s.measures === ts.measures + (ts.pickup > 0 ? 1 : 0) },
    allOk: meterOk && keyOk && tc.cls === 'exact',
    notes: st,
    regime: s.regime,
    quantizeErrorMs: s.quantizeErrorMs,
    tempoChanges: Math.max(0, res.model.tempos.length - 1),
    estNotes: res.model.notes.length,
    warnings: res.warnings,
  };
}
