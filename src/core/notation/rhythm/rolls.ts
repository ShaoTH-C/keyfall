import type { OnsetEvent, RNote } from './prep.ts';

// in a roll every note is held until the last one starts
export function joinRolls(notes: RNote[], events: OnsetEvent[], gap: number, spread: number, nearest: (t: number) => number): OnsetEvent[] {
  const target = new Map<RNote, RNote>();
  for (const upper of [false, true]) {
    const xs = notes.filter((n) => n.upper === upper).sort((a, b) => a.on - b.on);
    for (let i = 0; i < xs.length; ) {
      let j = i + 1;
      const dir = j < xs.length ? Math.sign(xs[j].pitch - xs[i].pitch) : 0;
      while (j < xs.length && dir && xs[j].on - xs[j - 1].on <= gap && xs[j].on - xs[i].on <= spread && Math.sign(xs[j].pitch - xs[j - 1].pitch) === dir) j++;
      const g = xs.slice(i, j);
      const last = g[g.length - 1].on;
      if (g.length < 3 || !g.every((n) => n.off > last + gap / 2)) {
        i++;
        continue;
      }
      let anchor = g[0];
      for (const n of g) if (nearest(n.on) < nearest(anchor.on)) anchor = n;
      for (const n of g) if (n !== anchor) target.set(n, anchor);
      i = j;
    }
  }
  if (!target.size) return events;
  const index = new Map(notes.map((n, k) => [n, k]));
  const members = events.map((e) => e.notes.filter((k) => !target.has(notes[k])));
  for (const [n, a] of target) members[a.ev].push(index.get(n)!);
  const out: OnsetEvent[] = [];
  members.forEach((ks, e) => {
    if (!ks.length) return;
    let sw = 0;
    let st = 0;
    for (const k of ks) {
      const w = 1 / (notes[k].sigma * notes[k].sigma);
      sw += w;
      st += w * (target.get(notes[k]) ?? notes[k]).on;
    }
    for (const k of ks) notes[k].ev = out.length;
    out.push({ ...events[e], t: st / sw, notes: ks });
  });
  return out;
}
