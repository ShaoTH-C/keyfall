export interface EvalNote {
  pitch: number;
  onset: number;
  offset: number;
  hand?: 'L' | 'R' | null;
}

export interface NoteMetrics {
  ref: number;
  est: number;
  matched: number;
  precision: number;
  recall: number;
  f1: number;
  offsetMatched: number;
  f1WithOffset: number;
  onsetErrMedianMs: number;
  onsetErrP95Ms: number;
  onsetBiasMs: number;
  offsetErrMedianMs: number;
  handAgreement: number | null;
  handCompared: number;
  octaveErrors: number;
  timeShift: number; // s, removed before matching
}

export interface MatchOptions {
  onsetTol?: number; // s
  offsetRatio?: number;
  offsetMin?: number; // s
  alignShift?: boolean;
  shiftRange?: number; // s
}

export type Pair = [number, number];

export function quantile(xs: ArrayLike<number>, q: number): number {
  if (!xs.length) return NaN;
  const s = Array.from(xs).sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * (s.length - 1) + 0.5))];
}

// np.around rounds halves to even, and mir_eval rounds to 4 decimals before comparing
export function round4(x: number): number {
  const y = x * 1e4;
  const r = Math.round(y);
  return (r - y === 0.5 && r % 2 !== 0 ? r - 1 : r) / 1e4;
}

export function estimateShift(ref: EvalNote[], est: EvalNote[], range = 1.0, tol = 0.05): number {
  const diffs: number[] = [];
  const byPitch = new Map<number, number[]>();
  for (const r of ref) {
    const a = byPitch.get(r.pitch) ?? [];
    a.push(r.onset);
    byPitch.set(r.pitch, a);
  }
  for (const e of est) {
    for (const o of byPitch.get(e.pitch) ?? []) {
      const d = e.onset - o;
      if (Math.abs(d) <= range) diffs.push(d);
    }
  }
  if (!diffs.length) return 0;
  diffs.sort((a, b) => a - b);
  let best = 0;
  let bestCount = -1;
  let j = 0;
  let k = 0;
  for (let i = 0; i < diffs.length; i++) {
    while (diffs[j] < diffs[i] - tol) j++;
    if (k < i) k = i;
    while (k + 1 < diffs.length && diffs[k + 1] <= diffs[i] + tol) k++;
    const count = k - j + 1;
    if (count > bestCount) {
      bestCount = count;
      best = diffs[j + Math.floor((k - j) / 2 + 0.5)];
    }
  }
  return best;
}

interface Edge {
  j: number;
  d: number;
}

function candidateEdges(ref: EvalNote[], est: EvalNote[], onsetTol: number, offset?: { ratio: number; min: number }): Edge[][] {
  const byPitch = new Map<number, number[]>();
  est.forEach((e, j) => {
    const a = byPitch.get(e.pitch);
    if (a) a.push(j);
    else byPitch.set(e.pitch, [j]);
  });
  for (const a of byPitch.values()) a.sort((x, y) => est[x].onset - est[y].onset);
  return ref.map((r) => {
    const cand = byPitch.get(r.pitch);
    const edges: Edge[] = [];
    if (!cand) return edges;
    let lo = 0;
    let hi = cand.length;
    const from = r.onset - onsetTol - 1e-4;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (est[cand[m]].onset < from) lo = m + 1;
      else hi = m;
    }
    for (let k = lo; k < cand.length; k++) {
      const e = est[cand[k]];
      if (e.onset > r.onset + onsetTol + 1e-4) break;
      const d = round4(Math.abs(e.onset - r.onset));
      if (d > onsetTol) continue;
      if (offset && round4(Math.abs(e.offset - r.offset)) > Math.max(offset.ratio * (r.offset - r.onset), offset.min)) continue;
      edges.push({ j: cand[k], d });
    }
    return edges.sort((a, b) => a.d - b.d || a.j - b.j);
  });
}

function maxMatching(adj: Edge[][], nEst: number): Pair[] {
  const matchR = new Int32Array(adj.length).fill(-1);
  const matchE = new Int32Array(nEst).fill(-1);
  const all: { i: number; j: number; d: number }[] = [];
  adj.forEach((edges, i) => edges.forEach((e) => all.push({ i, j: e.j, d: e.d })));
  all.sort((a, b) => a.d - b.d || a.i - b.i || a.j - b.j);
  for (const { i, j } of all) {
    if (matchR[i] < 0 && matchE[j] < 0) {
      matchR[i] = j;
      matchE[j] = i;
    }
  }
  const seen = new Int32Array(nEst).fill(-1);
  const augment = (i: number, stamp: number): boolean => {
    for (const { j } of adj[i]) {
      if (seen[j] === stamp) continue;
      seen[j] = stamp;
      if (matchE[j] < 0 || augment(matchE[j], stamp)) {
        matchR[i] = j;
        matchE[j] = i;
        return true;
      }
    }
    return false;
  };
  for (let i = 0; i < adj.length; i++) if (matchR[i] < 0 && adj[i].length) augment(i, i);
  const pairs: Pair[] = [];
  for (let i = 0; i < adj.length; i++) if (matchR[i] >= 0) pairs.push([i, matchR[i]]);
  return pairs;
}

export function matchPairs(ref: EvalNote[], est: EvalNote[], onsetTol = 0.05, offset?: { ratio: number; min: number }): Pair[] {
  return maxMatching(candidateEdges(ref, est, onsetTol, offset), est.length);
}

const prf = (matched: number, nRef: number, nEst: number) => {
  const p = nEst ? matched / nEst : 0;
  const r = nRef ? matched / nRef : 0;
  return { p, r, f: p + r ? (2 * p * r) / (p + r) : 0 };
};

export interface Confusion {
  ref: number;
  est: number;
  count: number;
}

export function pitchConfusions(ref: EvalNote[], est: EvalNote[], pairs: Pair[], onsetTol = 0.05, maxSemis = 2): Confusion[] {
  const usedR = new Uint8Array(ref.length);
  const usedE = new Uint8Array(est.length);
  for (const [i, j] of pairs) {
    usedR[i] = 1;
    usedE[j] = 1;
  }
  const cand: { i: number; j: number; d: number }[] = [];
  const freeRef = ref.map((r, i) => ({ r, i })).filter((x) => !usedR[x.i]).sort((a, b) => a.r.onset - b.r.onset);
  const freeEst = est.map((e, j) => ({ e, j })).filter((x) => !usedE[x.j]).sort((a, b) => a.e.onset - b.e.onset);
  let lo = 0;
  for (const { e, j } of freeEst) {
    while (lo < freeRef.length && freeRef[lo].r.onset < e.onset - onsetTol) lo++;
    for (let k = lo; k < freeRef.length && freeRef[k].r.onset <= e.onset + onsetTol; k++) {
      const { r, i } = freeRef[k];
      const dp = Math.abs(r.pitch - e.pitch);
      if (dp === 0 || (dp > maxSemis && dp % 12 !== 0) || dp > 24) continue;
      cand.push({ i, j, d: Math.abs(r.onset - e.onset) + dp * 1e-3 });
    }
  }
  cand.sort((a, b) => a.d - b.d);
  const counts = new Map<string, Confusion>();
  for (const { i, j } of cand) {
    if (usedR[i] || usedE[j]) continue;
    usedR[i] = 1;
    usedE[j] = 1;
    const key = `${ref[i].pitch}>${est[j].pitch}`;
    const c = counts.get(key);
    if (c) c.count++;
    else counts.set(key, { ref: ref[i].pitch, est: est[j].pitch, count: 1 });
  }
  return [...counts.values()].sort((a, b) => b.count - a.count || a.ref - b.ref);
}

export interface EvalResult {
  metrics: NoteMetrics;
  pairs: Pair[];
  est: EvalNote[];
  confusions: Confusion[];
}

export function evaluateNotes(ref: EvalNote[], estIn: EvalNote[], opts: MatchOptions = {}): EvalResult {
  const onsetTol = opts.onsetTol ?? 0.05;
  const offsetRatio = opts.offsetRatio ?? 0.2;
  const offsetMin = opts.offsetMin ?? 0.05;
  const shift = opts.alignShift ? estimateShift(ref, estIn, opts.shiftRange ?? 1.0) : 0;
  const est = shift ? estIn.map((n) => ({ ...n, onset: n.onset - shift, offset: n.offset - shift })) : estIn;
  const pairs = matchPairs(ref, est, onsetTol);
  const withOffset = matchPairs(ref, est, onsetTol, { ratio: offsetRatio, min: offsetMin }).length;
  const onErr: number[] = [];
  const signed: number[] = [];
  const offErr: number[] = [];
  let handBoth = 0;
  let handEq = 0;
  for (const [i, j] of pairs) {
    const r = ref[i];
    const e = est[j];
    onErr.push(Math.abs(e.onset - r.onset) * 1000);
    signed.push((e.onset - r.onset) * 1000);
    offErr.push(Math.abs(e.offset - r.offset) * 1000);
    if (r.hand && e.hand) {
      handBoth++;
      if (r.hand === e.hand) handEq++;
    }
  }
  const confusions = pitchConfusions(ref, est, pairs, onsetTol);
  const a = prf(pairs.length, ref.length, est.length);
  const b = prf(withOffset, ref.length, est.length);
  return {
    metrics: {
      ref: ref.length,
      est: est.length,
      matched: pairs.length,
      precision: a.p,
      recall: a.r,
      f1: a.f,
      offsetMatched: withOffset,
      f1WithOffset: b.f,
      onsetErrMedianMs: quantile(onErr, 0.5),
      onsetErrP95Ms: quantile(onErr, 0.95),
      onsetBiasMs: quantile(signed, 0.5),
      offsetErrMedianMs: quantile(offErr, 0.5),
      handAgreement: handBoth ? handEq / handBoth : null,
      handCompared: handBoth,
      octaveErrors: confusions.filter((c) => Math.abs(c.ref - c.est) % 12 === 0).reduce((s, c) => s + c.count, 0),
      timeShift: shift,
    },
    pairs,
    est,
    confusions,
  };
}

export function matchNotes(ref: EvalNote[], est: EvalNote[], opts: MatchOptions = {}): NoteMetrics {
  return evaluateNotes(ref, est, opts).metrics;
}

export function repeatedNotes(ref: EvalNote[], gap = 0.06): number[] {
  const order = ref.map((_, i) => i).sort((a, b) => ref[a].pitch - ref[b].pitch || ref[a].onset - ref[b].onset);
  const out: number[] = [];
  for (let k = 1; k < order.length; k++) {
    const prev = ref[order[k - 1]];
    const cur = ref[order[k]];
    if (prev.pitch === cur.pitch && cur.onset - prev.offset <= gap) out.push(order[k]);
  }
  return out.sort((a, b) => a - b);
}

export function repeatedRecall(ref: EvalNote[], pairs: Pair[], gap = 0.06): { count: number; matched: number; recall: number | null } {
  const rep = repeatedNotes(ref, gap);
  const hit = new Set(pairs.map((p) => p[0]));
  const matched = rep.filter((i) => hit.has(i)).length;
  return { count: rep.length, matched, recall: rep.length ? matched / rep.length : null };
}

export interface KeyStats {
  pitch: number;
  ref: number;
  est: number;
  matched: number;
}

export function perKey(ref: EvalNote[], est: EvalNote[], pairs: Pair[]): KeyStats[] {
  const m = new Map<number, KeyStats>();
  const get = (p: number) => {
    let s = m.get(p);
    if (!s) m.set(p, (s = { pitch: p, ref: 0, est: 0, matched: 0 }));
    return s;
  };
  for (const r of ref) get(r.pitch).ref++;
  for (const e of est) get(e.pitch).est++;
  for (const [i] of pairs) get(ref[i].pitch).matched++;
  const bad = (s: KeyStats) => s.ref + s.est - 2 * s.matched;
  return [...m.values()].sort((a, b) => bad(b) - bad(a) || a.pitch - b.pitch);
}
