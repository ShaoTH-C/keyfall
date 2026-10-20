export const SUBSET_SIZE = 60;
export const SUBSET_SEED = 20261018;

// 17-1 and 17-1_no_repeat are the same piece
export const pieceOf = (id: string) => id.replace(/_(no_.*|repeat)$/, '');

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function subsetOf(ids: string[], size = SUBSET_SIZE, seed = SUBSET_SEED): string[] {
  const one = new Map<string, string>();
  for (const id of [...new Set(ids)].sort()) if (!one.has(pieceOf(id))) one.set(pieceOf(id), id);
  const groups = new Map<string, string[]>();
  for (const id of one.values()) {
    const c = id.split('/')[0];
    groups.set(c, [...(groups.get(c) ?? []), id]);
  }
  const names = [...groups.keys()].sort();
  const total = one.size;
  if (size >= total) return [...one.values()].sort();
  const take = new Map(names.map((c) => [c, size >= names.length ? 1 : 0]));
  const rest = size - [...take.values()].reduce((s, x) => s + x, 0);
  const pool = total - [...take.values()].reduce((s, x) => s + x, 0);
  const quota = names.map((c) => ({ c, q: pool ? (rest * (groups.get(c)!.length - take.get(c)!)) / pool : 0 }));
  for (const { c, q } of quota) take.set(c, take.get(c)! + Math.floor(q));
  let left = size - [...take.values()].reduce((s, x) => s + x, 0);
  for (const { c } of [...quota].sort((a, b) => b.q - Math.floor(b.q) - (a.q - Math.floor(a.q)) || a.c.localeCompare(b.c))) {
    if (left <= 0) break;
    if (take.get(c)! < groups.get(c)!.length) {
      take.set(c, take.get(c)! + 1);
      left--;
    }
  }
  const rand = mulberry32(seed);
  const out: string[] = [];
  for (const c of names) {
    const g = [...groups.get(c)!];
    for (let i = g.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [g[i], g[j]] = [g[j], g[i]];
    }
    out.push(...g.slice(0, take.get(c)));
  }
  return out.sort();
}
