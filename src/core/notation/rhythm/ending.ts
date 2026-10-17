import type { TimedNote } from '../../contracts.ts';

const STRAY_CONF = 0.8;

export interface NoteTrust {
  conf: number;
  sigma: number;
}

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
  const stray = new Set(after.filter(weak));
  const ends = chord.map(released).sort((a, b) => a - b);
  const release = ends[Math.floor(ends.length / 2)];
  const end = start % barTicks === 0 ? Math.max(start + barTicks, Math.round(release / barTicks) * barTicks) : Math.max(...chord.map((n) => n.end));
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
  }
  if (stray.size) warnings.push(`${stray.size} uncertain notes inside or after the final chord were left out`);
  return kept.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
}
