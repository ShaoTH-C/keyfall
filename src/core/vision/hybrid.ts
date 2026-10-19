import type { DetectedNote, NoteFlag } from '../contracts.ts';

const START_FLAGS = new Set<NoteFlag>(['onset-from-keys', 'clipped-start']);
const END_FLAGS = new Set<NoteFlag>(['offset-from-keys', 'clipped-end']);

export const HYBRID = {
  marginFrames: 1,
  minPieceFrames: 1.5,
  // from here on the key light shows the one-frame blink between repeats
  maxFps: 45,
  // best summed F1 over the test sets and one real video
  minConfidence: 0.85,
  // below this a cut also needs a dip, seam or blink near it
  freeConfidence: 0.92,
  corroborationFrames: 2,
};

export interface HybridOptions {
  frame: number;
  minConfidence?: number;
  adoptConfidence?: number;
  corroboration?: Map<number, number[]>;
}

function nearAny(times: number[] | undefined, t: number, tol: number): boolean {
  if (!times) return false;
  let lo = 0;
  let hi = times.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] < t - tol) lo = mid + 1;
    else hi = mid;
  }
  return lo < times.length && times[lo] <= t + tol;
}

export interface HybridResult {
  notes: DetectedNote[];
  split: number;
  pieces: number;
  adopted: number;
}

export function hybridNotes(classical: DetectedNote[], learned: DetectedNote[], o: HybridOptions): HybridResult {
  const margin = HYBRID.marginFrames * o.frame;
  const minPiece = HYBRID.minPieceFrames * o.frame;
  const minConf = 1 / o.frame >= HYBRID.maxFps ? Infinity : (o.minConfidence ?? HYBRID.minConfidence);
  const freeConf = Math.max(minConf, HYBRID.freeConfidence);
  const tol = HYBRID.corroborationFrames * o.frame;
  const corr = o.corroboration;
  const confident = (m: DetectedNote, c: DetectedNote) => m.confidence >= freeConf || (m.confidence >= minConf && (!corr || !c.evidence.bar || nearAny(corr.get(c.pitch), m.onset, tol)));
  const byPitch = new Map<number, DetectedNote[]>();
  for (const m of learned) {
    const a = byPitch.get(m.pitch);
    if (a) a.push(m);
    else byPitch.set(m.pitch, [m]);
  }
  for (const a of byPitch.values()) a.sort((x, y) => x.onset - y.onset);
  const out: DetectedNote[] = [];
  let split = 0;
  let pieces = 0;
  for (const c of classical) {
    const inside = (byPitch.get(c.pitch) ?? []).filter((m) => m.onset >= c.onset - margin && m.onset < c.offset - margin);
    const cuts: DetectedNote[] = [];
    for (const m of inside.slice(1)) {
      const prev = cuts.length ? cuts[cuts.length - 1].onset : c.onset;
      if (confident(m, c) && m.onset - prev >= minPiece && c.offset - m.onset >= minPiece) cuts.push(m);
    }
    if (!cuts.length) {
      out.push(c);
      continue;
    }
    split++;
    const starts = [c, ...cuts];
    starts.forEach((s, i) => {
      const first = i === 0;
      const last = i + 1 === starts.length;
      const own = first ? inside[0] : s;
      const offset = last ? c.offset : Math.min(starts[i + 1].onset, Math.max(s.onset + minPiece, own.offset));
      const flags = c.flags.filter((f) => (first || !START_FLAGS.has(f)) && (last || !END_FLAGS.has(f)));
      out.push({
        ...c,
        onset: s.onset,
        onsetSigma: first ? c.onsetSigma : s.onsetSigma,
        offset,
        offsetSigma: last ? c.offsetSigma : own.offsetSigma,
        flags: first ? flags : [...new Set(['restrike' as const, ...flags])],
        confidence: first ? c.confidence : Math.min(c.confidence, s.confidence),
      });
      pieces++;
    });
  }
  let adopted = 0;
  const adopt = o.adoptConfidence;
  if (adopt !== undefined) {
    const classicalBy = new Map<number, DetectedNote[]>();
    for (const c of classical) {
      const a = classicalBy.get(c.pitch);
      if (a) a.push(c);
      else classicalBy.set(c.pitch, [c]);
    }
    for (const m of learned) {
      if (m.confidence < adopt) continue;
      if ((classicalBy.get(m.pitch) ?? []).some((c) => c.offset > m.onset - margin && c.onset < m.offset + margin)) continue;
      out.push(m);
      adopted++;
    }
  }
  out.sort((x, y) => x.onset - y.onset || x.pitch - y.pitch);
  return { notes: out, split, pieces, adopted };
}
