// S[(e * T + b) * K + k] scores a note on track k over frames [b, e]
// Float32 sums and first-maximum ties, as in the reference

export type Interval = [begin: number, end: number];

export function decodeIntervals(S: Float32Array, T: number, K: number, forcedStart?: ArrayLike<number>): Interval[][] {
  if (S.length !== T * T * K) throw new Error(`S has ${S.length} values, expected ${T} x ${T} x ${K}`);
  const f = Math.fround;
  const q = new Float32Array(T * K);
  // -1 skips frame j, else e - j - 1 for the interval [j, e]
  const ptr = new Int32Array(Math.max(T - 1, 0) * K);
  const best = new Float32Array(K);
  const sel = new Int32Array(K);
  const last = (T - 1) * T * K + (T - 1) * K;
  for (let k = 0; k < K; k++) q[(T - 1) * K + k] = Math.max(S[last + k], 0);
  for (let i = 1; i < T; i++) {
    const begin = T - i - 1;
    for (let k = 0; k < K; k++) {
      best[k] = q[(T - i) * K + k];
      sel[k] = 0;
    }
    for (let e = T - i; e < T; e++) {
      const row = (e * T + begin) * K;
      const qe = e * K;
      const s = e - (T - i) + 1;
      for (let k = 0; k < K; k++) {
        const c = f(q[qe + k] + S[row + k]);
        if (c > best[k]) {
          best[k] = c;
          sel[k] = s;
        }
      }
    }
    const diag = (begin * T + begin) * K;
    for (let k = 0; k < K; k++) {
      ptr[(i - 1) * K + k] = sel[k] - 1;
      q[begin * K + k] = f(best[k] + Math.max(S[diag + k], 0));
    }
  }

  const out: Interval[][] = [];
  for (let k = 0; k < K; k++) {
    const iv: Interval[] = [];
    let j = forcedStart ? forcedStart[k] : 0;
    while (j < T - 1) {
      const cur = ptr[(T - j - 2) * K + k];
      if (S[(j * T + j) * K + k] > 0) iv.push([j, j]);
      if (cur < 0) {
        j++;
      } else {
        const e = cur + j + 1;
        iv.push([j, e]);
        j = e;
      }
    }
    if (S[last + k] > 0) iv.push([T - 1, T - 1]);
    out.push(iv);
  }
  return out;
}
