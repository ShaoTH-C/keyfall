import type { Hand, NoteInput } from '../../contracts.ts';
import { median } from './stats.ts';

const DEFAULT_SIGMA = 0.005;
const MIN_SIGMA = 0.0005;
const MAX_SIGMA = 0.06;
// vision gives 1 s to a note already sounding at the start
const LOOSE_SIGMA = 0.25;

export interface RNote {
  id: number;
  pitch: number;
  on: number;
  off: number;
  sigma: number;
  hand: Hand | null;
  upper: boolean;
  vel: number;
  conf: number;
  anchored: boolean;
  ev: number;
}

export interface OnsetEvent {
  t: number;
  sigma: number;
  notes: number[];
  sal: number;
  low: number;
  hasLower: boolean;
  hasUpper: boolean;
}

export interface Prepared {
  notes: RNote[];
  dropped: number;
  fixedDurations: number;
}

export function prepare(input: NoteInput[]): Prepared {
  const notes: RNote[] = [];
  let dropped = 0;
  let fixedDurations = 0;
  input.forEach((n, id) => {
    if (!Number.isFinite(n.onset) || !Number.isFinite(n.pitch)) {
      dropped++;
      return;
    }
    let off = n.offset;
    if (!Number.isFinite(off) || off <= n.onset) {
      off = n.onset + 0.03;
      fixedDurations++;
    }
    const s = n.onsetSigma;
    const known = s !== undefined && Number.isFinite(s) && s > 0;
    notes.push({
      id,
      pitch: Math.round(n.pitch),
      on: n.onset,
      off,
      sigma: known ? Math.min(MAX_SIGMA, Math.max(MIN_SIGMA, s)) : DEFAULT_SIGMA,
      hand: n.hand ?? null,
      upper: false,
      vel: n.velocity != null && Number.isFinite(n.velocity) ? Math.min(127, Math.max(1, Math.round(n.velocity))) : 80,
      conf: n.confidence != null && Number.isFinite(n.confidence) ? Math.min(1, Math.max(0.05, n.confidence)) : 1,
      anchored: !known || s < LOOSE_SIGMA,
      ev: -1,
    });
  });
  notes.sort((a, b) => a.on - b.on || a.pitch - b.pitch);
  assignStreams(notes);
  return { notes, dropped, fixedDurations };
}

function assignStreams(notes: RNote[]): void {
  const labelled = notes.filter((n) => n.hand);
  let split: number;
  if (labelled.length >= notes.length / 2 && labelled.some((n) => n.hand === 'L') && labelled.some((n) => n.hand === 'R')) {
    const l = median(labelled.filter((n) => n.hand === 'L').map((n) => n.pitch));
    const r = median(labelled.filter((n) => n.hand === 'R').map((n) => n.pitch));
    split = l < r ? (l + r) / 2 : 60;
  } else {
    split = 60;
    for (let it = 0; it < 8; it++) {
      let lo = 0;
      let nl = 0;
      let hi = 0;
      let nh = 0;
      for (const n of notes) {
        if (n.pitch < split) {
          lo += n.pitch;
          nl++;
        } else {
          hi += n.pitch;
          nh++;
        }
      }
      if (!nl || !nh) break;
      split = Math.min(72, Math.max(48, (lo / nl + hi / nh) / 2));
    }
  }
  for (const n of notes) n.upper = n.hand ? n.hand === 'R' : n.pitch >= split;
}

export function clusterOnsets(notes: RNote[], extraSigma: number, maxSpan: number): OnsetEvent[] {
  const events: OnsetEvent[] = [];
  const x2 = extraSigma * extraSigma;
  let i = 0;
  while (i < notes.length) {
    const first = notes[i];
    let j = i + 1;
    while (j < notes.length) {
      const d = notes[j].on - first.on;
      const w = 3 * Math.sqrt(first.sigma ** 2 + notes[j].sigma ** 2 + 2 * x2);
      if (d > Math.min(w, maxSpan)) break;
      j++;
    }
    let sw = 0;
    let st = 0;
    let low = Infinity;
    let maxDur = 0;
    let conf = 0;
    let hasLower = false;
    let hasUpper = false;
    const idx: number[] = [];
    for (let k = i; k < j; k++) {
      const n = notes[k];
      const w = 1 / (n.sigma * n.sigma);
      sw += w;
      st += w * n.on;
      low = Math.min(low, n.pitch);
      maxDur = Math.max(maxDur, n.off - n.on);
      conf += n.conf;
      if (n.upper) hasUpper = true;
      else hasLower = true;
      n.ev = events.length;
      idx.push(k);
    }
    const count = j - i;
    events.push({
      t: st / sw,
      sigma: Math.sqrt(1 / sw + x2),
      notes: idx,
      sal: (conf / count) * (1 + 0.5 * Math.log2(count) + Math.min(2, maxDur) + (low < 55 ? 0.5 : 0) + (hasLower ? 0.5 : 0)),
      low,
      hasLower,
      hasUpper,
    });
    i = j;
  }
  return events;
}
