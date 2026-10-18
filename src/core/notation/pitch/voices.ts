export interface VoiceNote {
  pitch: number;
  start: number;
  end: number;
}

export interface VoiceParams {
  unify: number;
  trunc: number;
  relative: number;
  deep: number;
  deepShare: number;
  // per note whose new value needs a tie
  ugly: number;
  second: number;
  secondStart: number;
  // one voice-2 chord flips the stems of the whole bar
  secondBar: number;
  fold: number;
  foldUnder: number;
  idle: number;
  idleGap: number;
  stay: number;
  cross: number;
  inside: number;
  beam: number;
}

export const DEFAULT_VOICE_PARAMS: VoiceParams = {
  unify: 1,
  trunc: 1,
  relative: 1,
  deep: 2,
  deepShare: 0.6,
  ugly: 1,
  second: 0.3,
  secondStart: 0.5,
  secondBar: 1.5,
  fold: 2,
  foldUnder: 3,
  idle: 1,
  idleGap: 0,
  stay: 0.35,
  cross: 3,
  inside: 0.5,
  beam: 16,
};

export interface VoiceResult {
  voice: (1 | 2)[];
  end: number[];
  dropped: boolean[];
}

interface Slot {
  start: number;
  end: number;
  lo: number;
  hi: number;
  count: number;
  ends: number[];
}

interface Rec {
  g: number;
  k: number;
  e1: number;
  e2: number;
  prev: Rec | null;
}

interface State {
  cost: number;
  v: [Slot | null, Slot | null];
  last2: Slot | null;
  bar2: number;
  rec: Rec | null;
}

// sixteenths one note can write, plain or dotted
const PLAIN = new Set([1, 2, 3, 4, 6, 8, 12, 16, 24, 32]);

function endChoices(ends: number[], max: number): number[] {
  const counts = new Map<number, number>();
  for (const e of ends) if (e <= max) counts.set(e, (counts.get(e) ?? 0) + 1);
  const uniq = [...counts.keys()].sort((a, b) => a - b);
  if (uniq.length <= 3) return uniq;
  const common = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
  return [...new Set([uniq[0], common, uniq[uniq.length - 1]])];
}

export function assignVoices(
  notesIn: VoiceNote[],
  maxVoices: 1 | 2,
  tpq: number,
  p: VoiceParams = DEFAULT_VOICE_PARAMS,
  barOf: (tick: number) => number = () => 0,
): VoiceResult {
  const n = notesIn.length;
  const end = notesIn.map((x) => x.end);
  const dropped = new Array<boolean>(n).fill(false);
  const voice = new Array<1 | 2>(n).fill(1);

  const byPitch = new Map<number, number[]>();
  notesIn.forEach((x, i) => {
    const a = byPitch.get(x.pitch);
    if (a) a.push(i);
    else byPitch.set(x.pitch, [i]);
  });
  const limit = new Array<number>(n).fill(Infinity);
  for (const idx of byPitch.values()) {
    idx.sort((a, b) => notesIn[a].start - notesIn[b].start || end[b] - end[a]);
    let keep = -1;
    for (const i of idx) {
      if (keep >= 0 && notesIn[i].start === notesIn[keep].start) {
        dropped[i] = true;
        continue;
      }
      if (keep >= 0) {
        limit[keep] = notesIn[i].start;
        if (end[keep] > notesIn[i].start) end[keep] = notesIn[i].start;
      }
      keep = i;
    }
  }

  const live = notesIn.map((_, i) => i).filter((i) => !dropped[i]);
  live.sort((a, b) => notesIn[a].start - notesIn[b].start || notesIn[b].pitch - notesIn[a].pitch);
  const groups: number[][] = [];
  for (const i of live) {
    const g = groups[groups.length - 1];
    if (g && notesIn[g[0]].start === notesIn[i].start) g.push(i);
    else groups.push([i]);
  }

  const unit = tpq / 4;
  const plain = (d: number) => d % unit !== 0 || PLAIN.has(d / unit);
  const cutCost = (start: number, from: number, to: number) => {
    const len = from - start;
    if (!(len > 0) || to === from) return 0;
    const r = (to - start) / len;
    let c = r < p.deepShare || r > 1 / p.deepShare ? p.deep : 0;
    if (p.ugly && plain(len) && !plain(to - start)) c += p.ugly;
    return c;
  };

  const search = (forbid: Set<number>): Rec[] => {
    const clamp = (s: number, e: number) => {
      let fb = -1;
      for (let b = barOf(s) + 1, z = forbid.size ? barOf(e - 1) : 0; b <= z && fb < 0; b++) if (forbid.has(b)) fb = b;
      if (fb < 0) return e;
      let lo = s + 1;
      let hi = e - 1;
      while (lo < hi) {
        const m = Math.floor((lo + hi) / 2);
        if (barOf(m) >= fb) hi = m;
        else lo = m + 1;
      }
      return hi;
    };
    let beam: State[] = [{ cost: 0, v: [null, null], last2: null, bar2: -1, rec: null }];
    groups.forEach((g, gi) => {
      const s = notesIn[g[0]].start;
      const bar = barOf(s);
      const nextStart = gi + 1 < groups.length ? notesIn[groups[gi + 1][0]].start : Infinity;
      const m = g.length;
      const cap = (idx: number[]) => Math.min(...idx.map((i) => limit[i]));
      const splits = [];
      for (let k = maxVoices === 1 || forbid.has(bar) ? m : 0; k <= m; k++) {
        const top = g.slice(0, k);
        const low = g.slice(k);
        splits.push({
          k,
          top,
          low,
          opts1: top.length ? endChoices(top.map((i) => end[i]), cap(top)) : [0],
          opts2: low.length ? [...new Set(endChoices(low.map((i) => end[i]), cap(low)).map((e) => clamp(s, e)))] : [0],
        });
      }
      const next: State[] = [];
      for (const st of beam) {
        const busy = st.v.map((x) => (x && x.end > s ? x : null));
        const recent2 = st.last2 && st.last2.end >= s - tpq && st.bar2 === bar ? st.last2 : null;
        for (const { k, top, low, opts1, opts2 } of splits) {
          for (const e1 of opts1) {
            for (const e2 of opts2) {
              let c = st.cost;
              const v: [Slot | null, Slot | null] = [busy[0], busy[1]];
              const place = (vi: 0 | 1, idx: number[], e: number) => {
                if (!idx.length) return;
                const b = busy[vi];
                if (b) {
                  c += b.count * ((p.trunc * (b.end - s)) / tpq + (p.relative * (b.end - s)) / (b.end - b.start));
                  for (const x of b.ends) c += cutCost(b.start, x, s);
                }
                for (const i of idx) {
                  const d = Math.abs(end[i] - e);
                  c += (p.unify * d) / tpq + (p.relative * d) / (end[i] - s);
                  c += cutCost(s, end[i], e);
                }
                v[vi] = {
                  start: s,
                  end: e,
                  lo: notesIn[idx[idx.length - 1]].pitch,
                  hi: notesIn[idx[0]].pitch,
                  count: idx.length,
                  ends: idx.map((i) => end[i]),
                };
              };
              place(0, top, e1);
              place(1, low, e2);
              let bar2 = st.bar2;
              if (low.length) {
                c += p.second;
                const prev2 = st.v[1];
                if (!prev2 || prev2.end < s) c += p.secondStart;
                if (bar2 !== bar) c += p.secondBar;
                bar2 = bar;
                const runsOn = !!st.last2 && st.last2.end >= s - p.idleGap * tpq;
                if (!busy[0] && e2 <= nextStart && (!top.length || (e1 === e2 && !runsOn))) c += p.idle;
              }
              if (recent2 && p.stay) {
                for (const i of top) if (notesIn[i].pitch <= recent2.hi) c += p.stay;
                for (const i of low) if (notesIn[i].pitch > recent2.hi + 4) c += p.stay;
              }
              const a = v[0];
              const b = v[1];
              if (a && b && b.hi > a.lo) c += (b.lo > a.lo && b.hi < a.hi ? p.inside : p.cross) * (1 + (b.hi - a.lo) / 12);
              next.push({ cost: c, v, last2: v[1] ?? st.last2, bar2, rec: { g: gi, k, e1, e2, prev: st.rec } });
            }
          }
        }
      }
      next.sort((x, y) => x.cost - y.cost);
      const seen = new Set<string>();
      beam = [];
      for (const st of next) {
        const l2 = p.stay && st.last2 && st.last2.end >= s - tpq && st.bar2 === bar ? `${st.last2.end},${st.last2.hi}` : '';
        const key = `${st.v.map((x) => (x ? `${x.end},${x.lo},${x.hi}` : '-')).join('|')}|${l2}|${p.secondBar && st.bar2 === bar ? 1 : 0}`;
        if (seen.has(key)) continue;
        seen.add(key);
        beam.push(st);
        if (beam.length >= p.beam) break;
      }
    });
    const recs: Rec[] = [];
    for (let r = beam[0]?.rec ?? null; r; r = r.prev) recs.push(r);
    return recs.reverse();
  };

  const apply = (recs: Rec[]) => {
    const vc = voice.slice();
    const ec = end.slice();
    const cur: [number[], number[]] = [[], []];
    for (const r of recs) {
      const g = groups[r.g];
      const s = notesIn[g[0]].start;
      const parts: [number[], number[]] = [g.slice(0, r.k), g.slice(r.k)];
      for (const vi of [0, 1] as const) {
        if (!parts[vi].length) continue;
        for (const i of cur[vi]) if (ec[i] > s) ec[i] = s;
        const e = vi === 0 ? r.e1 : r.e2;
        for (const i of parts[vi]) {
          ec[i] = e;
          vc[i] = vi === 0 ? 1 : 2;
        }
        cur[vi] = parts[vi];
      }
    }
    return { voice: vc, end: ec };
  };

  const fragments = (vc: (1 | 2)[], ec: number[]) => {
    const two = live.filter((i) => vc[i] === 2);
    const held = live.filter((i) => vc[i] === 1 && ec[i] - notesIn[i].start >= 2 * tpq);
    const bars = new Map<number, { on1: Set<number>; on2: Set<number>; long: boolean; from: number; to: number }>();
    for (const i of live) {
      const s = notesIn[i].start;
      const b = barOf(s);
      const x = bars.get(b) ?? { on1: new Set<number>(), on2: new Set<number>(), long: false, from: Infinity, to: -Infinity };
      if (vc[i] === 1) x.on1.add(s);
      else {
        x.on2.add(s);
        x.long ||= ec[i] - s >= tpq;
        x.from = Math.min(x.from, s);
        x.to = Math.max(x.to, ec[i]);
      }
      bars.set(b, x);
    }
    const out = new Set<number>();
    for (const [b, x] of bars) {
      if (!x.on2.size || x.on2.size > p.fold || x.long || x.on1.size < p.foldUnder) continue;
      if ([...x.on2].some((t) => held.some((i) => notesIn[i].start <= t && ec[i] > t))) continue;
      const near = (i: number) => {
        const a = barOf(notesIn[i].start);
        return a !== b && ((ec[i] > x.from - tpq && notesIn[i].start < x.to + tpq) || (a < b && barOf(ec[i] - 1) >= b));
      };
      if (!two.some(near)) out.add(b);
    }
    return out;
  };

  let recs = search(new Set());
  if (p.fold && maxVoices === 2) {
    const forbid = new Set<number>();
    for (let pass = 0; pass < 3; pass++) {
      const r = apply(recs);
      const add = [...fragments(r.voice, r.end)].filter((b) => !forbid.has(b));
      if (!add.length) break;
      for (const b of add) forbid.add(b);
      recs = search(forbid);
    }
  }
  return { ...apply(recs), dropped };
}
