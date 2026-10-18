export interface Anchor {
  t: number;
  x: number;
}

export interface HeadTime {
  t: number;
  x: number;
}

export function measureAnchors(start: number, end: number, left: number, right: number, heads: HeadTime[]): Anchor[] {
  const byT = new Map<number, number>();
  for (const h of heads) {
    if (!(h.t >= start && h.t < end) || !Number.isFinite(h.x)) continue;
    const x = byT.get(h.t);
    byT.set(h.t, x === undefined ? h.x : Math.min(x, h.x));
  }
  const pts = [...byT].map(([t, x]) => ({ t, x })).sort((a, b) => a.t - b.t);
  const out: Anchor[] = [];
  if (!pts.length || pts[0].t > start) out.push({ t: start, x: Math.min(left, pts.length ? pts[0].x : left) });
  let mx = out.length ? out[0].x : -Infinity;
  for (const p of pts) {
    p.x = Math.max(p.x, mx);
    mx = p.x;
    out.push(p);
  }
  out.push({ t: end, x: Math.max(right, mx) });
  return out;
}

export function xAt(anchors: Anchor[], t: number): number {
  if (!anchors.length) return NaN;
  if (!(t > anchors[0].t)) return anchors[0].x;
  for (let i = 1; i < anchors.length; i++) {
    const a = anchors[i - 1];
    const b = anchors[i];
    if (t < b.t) return b.t > a.t ? a.x + ((t - a.t) / (b.t - a.t)) * (b.x - a.x) : b.x;
  }
  return anchors[anchors.length - 1].x;
}

export function soundingIds(notes: { id: number; start: number; end: number }[], longest: number, t: number): number[] {
  const out: number[] = [];
  let lo = 0;
  let hi = notes.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (notes[mid].start <= t) lo = mid + 1;
    else hi = mid;
  }
  for (let i = lo - 1; i >= 0 && notes[i].start >= t - longest - 1e-6; i--) if (notes[i].end > t) out.push(notes[i].id);
  return out.sort((a, b) => a - b);
}

export function sameIds(a: number[], b: number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
