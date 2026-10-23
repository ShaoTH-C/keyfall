import type { AudioToSource, NoteInput } from '../../contracts.ts';

const ONSET_SIGMA = 0.005;

export const audioToSource: AudioToSource = (audio) => {
  const pedal = [...audio.pedal].sort((a, b) => a.on - b.on);
  const order = audio.notes.map((_, i) => i).sort((a, b) => audio.notes[a].onset - audio.notes[b].onset);
  const next = new Float64Array(audio.notes.length);
  const seen = new Map<number, number>();
  for (let j = order.length - 1; j >= 0; j--) {
    const n = audio.notes[order[j]];
    next[order[j]] = seen.get(n.pitch) ?? Infinity;
    seen.set(n.pitch, n.onset);
  }
  const notes: NoteInput[] = audio.notes.map((n, i) => {
    const span = pedalAt(pedal, n.offset);
    const offset = span ? Math.max(n.offset, Math.min(span.off, next[i])) : n.offset;
    return { pitch: n.pitch, onset: n.onset, offset, velocity: n.velocity ?? null, hand: null, onsetSigma: ONSET_SIGMA, confidence: 1 };
  });
  return { notes, pedal };
};

function pedalAt(spans: { on: number; off: number }[], t: number): { on: number; off: number } | null {
  let lo = 0;
  let hi = spans.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (spans[mid].on <= t) lo = mid + 1;
    else hi = mid;
  }
  const s = spans[lo - 1];
  return s && t < s.off ? s : null;
}
