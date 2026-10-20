import type { TimedNote } from '../../contracts.ts';

const STRAY_CONF = 0.8;
// seconds, a key lit this briefly is a flicker
const SLIVER = 0.08;

export interface NoteTrust {
  conf: number;
  sigma: number;
}

// the beat grid does not follow a final ritardando, so a rolled last chord lands late
export function closeFinalChord(
  notes: TimedNote[],
  trust: (id: number) => NoteTrust,
  beatTicks: number,
  barTicks: number,
  sigmaIn: number,
  warnings: string[],
  released: (n: TimedNote) => number,
): TimedNote[] {
  if (notes.length < 4) return notes;
  const weak = (n: TimedNote) => {
    const t = trust(n.id);
    return t.conf < STRAY_CONF || t.sigma > 2 * sigmaIn;
  };
  const maxEnd = notes.reduce((m, n) => (weak(n) ? m : Math.max(m, n.end)), -Infinity);
  const votes = new Map<number, number>();
  for (const n of notes) {
    if (n.end - n.start < barTicks || n.end < maxEnd - barTicks || weak(n)) continue;
    const b = Math.floor(n.start / beatTicks);
    votes.set(b, (votes.get(b) ?? 0) + 1);
  }
  let beat = -Infinity;
  let most = 0;
  for (const [b, c] of votes) {
    if (c > most || (c === most && b > beat)) {
      beat = b;
      most = c;
    }
  }
  if (!most) return notes;
  const start = beat * beatTicks;
  const inChord = (n: TimedNote) => n.start >= start && n.start <= start + beatTicks / 2 && n.end - n.start >= beatTicks;
  const chord = notes.filter(inChord);
  const pitches = new Set(chord.map((n) => n.pitch));
  const after = notes.filter((n) => n.start > start + beatTicks / 2 && !inChord(n));
  if (after.some((n) => !weak(n) && !pitches.has(n.pitch))) return notes;
  const byRelease = chord.map((n) => ({ n, at: released(n) })).sort((a, b) => a.at - b.at);
  const mid = byRelease[Math.floor(byRelease.length / 2)];
  const onBar = start % barTicks === 0;
  const held = onBar ? Math.max(start + barTicks, Math.round(mid.at / barTicks) * barTicks) : Math.max(...chord.map((n) => n.end));
  const from = onBar ? start + barTicks : held;
  const flicker = (n: TimedNote) => n.srcOffset - n.srcOnset < SLIVER && !after.some((m) => m !== n && !weak(m) && Math.abs(m.start - n.start) <= beatTicks / 2);
  const tail = after.filter((n) => !weak(n) && !flicker(n) && n.start >= from);
  const fermata = onBar && held > from && tail.length < 2;
  const end = fermata ? from : held;
  const silent = Math.max(...chord.map((n) => n.srcOffset));
  const alone = tail.length === 1 && (fermata || tail[0].srcOnset >= silent) ? tail[0] : undefined;
  const stray = new Set(after.filter((n) => weak(n) || n === alone || (flicker(n) && n.start >= from)));
  const last = notes.reduce((m, n) => (stray.has(n) ? m : Math.max(m, n.start)), -Infinity);
  for (const n of after) if (n.start === last && flicker(n)) stray.add(n);
  const kept = notes.filter((n) => !stray.has(n));
  const members = new Set(chord);
  const repeats = new Map<number, number>();
  for (const n of kept) if (!members.has(n) && n.start > start && pitches.has(n.pitch)) repeats.set(n.pitch, Math.min(repeats.get(n.pitch) ?? Infinity, n.start));
  const arrived = Math.max(...chord.map((n) => n.start));
  for (const n of chord) {
    n.start = start;
    n.end = Math.min(end, repeats.get(n.pitch) ?? Infinity);
  }
  for (const n of kept) {
    if (n.start < start && n.end > start && n.end <= arrived) n.end = start;
    else if (n.start < end && n.end > end) n.end = end;
    if (fermata && n.end === end) n.fermata = { seconds: (members.has(n) ? mid.n.srcOffset : n.srcOffset) - n.srcOnset };
  }
  if (stray.size) warnings.push(`${stray.size} notes inside or after the final chord were left out`);
  return kept.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
}
