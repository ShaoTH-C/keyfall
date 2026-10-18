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
  deepInner: number;
  lengthen: number;
  mergeMax: number;
  // per note whose new value needs a tie
  ugly: number;
  second: number;
  secondStart: number;
  // one voice-2 chord flips the stems of the whole bar
  secondBar: number;
  fold: number;
  foldUnder: number;
  lead: number;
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
  deepInner: 1,
  lengthen: 0.25,
  mergeMax: 6,
  ugly: 1,
  second: 0.3,
  secondStart: 0.5,
  secondBar: 1.5,
  fold: 2,
  foldUnder: 3,
  lead: 2,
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
  pitches: number[];
}

export interface VoiceOptions {
  melody?: 'top' | 'bottom';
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
  opts: VoiceOptions = {},
): VoiceResult {
  const n = notesIn.length;
  const bottom = opts.melody === 'bottom';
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
  const uglyCost = (start: number, from: number, to: number) => (p.ugly && to !== from && plain(from - start) && !plain(to - start) ? p.ugly : 0);
  const cutCost = (start: number, from: number, to: number, inner: boolean) => {
    const len = from - start;
    if (!(len > 0) || to === from) return 0;
    const r = (to - start) / len;
    return (r < p.deepShare || r > 1 / p.deepShare ? p.deep * (inner ? p.deepInner : 1) : 0) + uglyCost(start, from, to);
  };

  const firstTick = (x: number, lo: number, hi: number) => {
    while (lo < hi) {
      const m = Math.floor((lo + hi) / 2);
      if (barOf(m) >= x) hi = m;
      else lo = m + 1;
    }
    return hi;
  };

  const search = (forbid: Set<number>, force: Set<number>): Rec[] => {
    const clamp = (s: number, e: number) => {
      let fb = -1;
      for (let b = barOf(s) + 1, z = forbid.size ? barOf(e - 1) : 0; b <= z && fb < 0; b++) if (forbid.has(b)) fb = b;
      return fb < 0 ? e : firstTick(fb, s + 1, e - 1);
    };
    let beam: State[] = [{ cost: 0, v: [null, null], last2: null, bar2: -1, rec: null }];
    groups.forEach((g, gi) => {
      const s = notesIn[g[0]].start;
      const bar = barOf(s);
      const nextStart = gi + 1 < groups.length ? notesIn[groups[gi + 1][0]].start : Infinity;
      const m = g.length;
      const cap = (idx: number[]) => Math.min(...idx.map((i) => limit[i]));
      const splits = [];
      const kMin = maxVoices === 1 || forbid.has(bar) ? m : g.reduce((k, i, j) => (force.has(i) ? j + 1 : k), 0);
      for (let k = kMin; k <= m; k++) {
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
                  const edge = bottom ? b.lo : b.hi;
                  c += b.count * ((p.trunc * (b.end - s)) / tpq + (p.relative * (b.end - s)) / (b.end - b.start));
                  b.ends.forEach((x, j) => (c += cutCost(b.start, x, s, b.pitches[j] !== edge)));
                }
                const edgeIdx = bottom ? idx[idx.length - 1] : idx[0];
                for (const i of idx) {
                  const d = Math.abs(end[i] - e);
                  const change = (p.unify * d) / tpq + (p.relative * d) / (end[i] - s);
                  c += e > end[i] && e <= nextStart ? p.lengthen * (change + uglyCost(s, end[i], e)) : change + cutCost(s, end[i], e, i !== edgeIdx);
                }
                v[vi] = {
                  start: s,
                  end: e,
                  lo: notesIn[idx[idx.length - 1]].pitch,
                  hi: notesIn[idx[0]].pitch,
                  count: idx.length,
                  ends: idx.map((i) => end[i]),
                  pitches: idx.map((i) => notesIn[i].pitch),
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
    const one = live.filter((i) => vc[i] === 1);
    const held = one.filter((i) => ec[i] - notesIn[i].start >= 2 * tpq);
    const bars = new Map<number, { on1: Set<number>; on2: Map<number, number>; long: boolean; from: number; to: number }>();
    for (const i of live) {
      const s = notesIn[i].start;
      const b = barOf(s);
      const x = bars.get(b) ?? { on1: new Set<number>(), on2: new Map<number, number>(), long: false, from: Infinity, to: -Infinity };
      if (vc[i] === 1) x.on1.add(s);
      else {
        x.on2.set(s, Math.max(x.on2.get(s) ?? 0, ec[i]));
        x.long ||= ec[i] - s >= tpq;
        x.from = Math.min(x.from, s);
        x.to = Math.max(x.to, ec[i]);
      }
      bars.set(b, x);
    }
    const openAt = (t: number, e: number) => {
      if (one.some((i) => notesIn[i].start < t && ec[i] > t && !(barOf(notesIn[i].start) < barOf(t) && ec[i] - t < tpq))) return false;
      const next = Math.min(...one.map((i) => notesIn[i].start).filter((s) => s > t));
      return 2 * (next - t) >= e - t;
    };
    const out = new Set<number>();
    for (const [b, x] of bars) {
      if (!x.on2.size || x.on2.size > p.fold || x.on1.size < p.foldUnder) continue;
      if (x.long && ![...x.on2].every(([t, e]) => e - t < 2 * tpq && openAt(t, e))) continue;
      if ([...x.on2.keys()].some((t) => held.some((i) => notesIn[i].start <= t && ec[i] > t))) continue;
      const near = (i: number) => {
        const a = barOf(notesIn[i].start);
        return a !== b && ((ec[i] > x.from - tpq && notesIn[i].start < x.to + tpq) || (a < b && barOf(ec[i] - 1) >= b));
      };
      if (!two.some(near)) out.add(b);
    }
    return out;
  };

  const cutTails = (vc: (1 | 2)[], ec: number[]) => {
    if (!p.fold || maxVoices === 1) return;
    const own = new Set(live.filter((i) => vc[i] === 2).map((i) => barOf(notesIn[i].start)));
    const tails = new Map<number, { ok: boolean; at: number }>();
    for (const i of live) {
      if (vc[i] !== 2) continue;
      const b = barOf(notesIn[i].start);
      const last = barOf(ec[i] - 1);
      for (let x = b + 1; x <= last; x++) {
        const at = firstTick(x, notesIn[i].start, ec[i] - 1);
        const t = tails.get(x) ?? { ok: !own.has(x), at };
        t.ok &&= x === last && ec[i] - at < tpq;
        tails.set(x, t);
      }
    }
    for (const i of live) {
      if (vc[i] !== 2) continue;
      const t = tails.get(barOf(notesIn[i].start) + 1);
      if (t?.ok && ec[i] > t.at) ec[i] = t.at;
    }
  };

  const merge = (vc: (1 | 2)[], ec: number[]) => {
    if (!p.mergeMax || maxVoices === 1) return;
    const at = new Map<number, { one: number[]; two: number[] }>();
    for (const i of live) {
      const x = at.get(notesIn[i].start) ?? { one: [], two: [] };
      (vc[i] === 1 ? x.one : x.two).push(i);
      at.set(notesIn[i].start, x);
    }
    for (const x of at.values()) {
      if (!x.one.length || !x.two.length || ec[x.one[0]] !== ec[x.two[0]] || x.one.length + x.two.length > p.mergeMax) continue;
      for (const i of x.two) vc[i] = 1;
    }
  };

  const leadIns = (vc: (1 | 2)[], ec: number[]): Set<number> => {
    const out = new Set<number>();
    if (!p.lead) return out;
    const two = live.filter((i) => vc[i] === 2);
    const starts1 = new Map<number, number[]>();
    for (const i of live) if (vc[i] === 1) starts1.set(notesIn[i].start, [...(starts1.get(notesIn[i].start) ?? []), notesIn[i].pitch]);
    let run: number[] = [];
    const flush = () => {
      const last = run[run.length - 1];
      if (run.length >= p.lead && starts1.get(ec[last])?.some((pitch) => Math.abs(pitch - notesIn[last].pitch) <= 2)) for (const i of run) out.add(i);
      run = [];
    };
    for (const i of two) {
      const n = notesIn[i];
      if (ec[i] - n.start >= tpq / 2 || two.some((j) => j !== i && notesIn[j].start === n.start)) {
        if (run.length) flush();
        continue;
      }
      const prev = run[run.length - 1];
      if (run.length && !(n.start === ec[prev] && n.pitch !== notesIn[prev].pitch && Math.abs(n.pitch - notesIn[prev].pitch) <= 2)) flush();
      run.push(i);
    }
    if (run.length) flush();
    return out;
  };

  let force = new Set<number>();
  let recs = search(new Set(), force);
  if (maxVoices === 2) {
    const r = apply(recs);
    force = leadIns(r.voice, r.end);
    if (force.size) recs = search(new Set(), force);
  }
  if (p.fold && maxVoices === 2) {
    const forbid = new Set<number>();
    for (let pass = 0; pass < 3; pass++) {
      const r = apply(recs);
      const add = [...fragments(r.voice, r.end)].filter((b) => !forbid.has(b));
      if (!add.length) break;
      for (const b of add) forbid.add(b);
      recs = search(forbid, force);
    }
  }
  const out = apply(recs);
  cutTails(out.voice, out.end);
  merge(out.voice, out.end);
  return { ...out, dropped };
}
