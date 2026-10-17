export interface VoiceNote {
  pitch: number;
  start: number;
  end: number;
}

export interface VoiceParams {
  unify: number;
  trunc: number;
  relative: number;
  second: number;
  secondStart: number;
  cross: number;
  beam: number;
}

export const DEFAULT_VOICE_PARAMS: VoiceParams = {
  unify: 1,
  trunc: 1,
  relative: 1,
  second: 0.3,
  secondStart: 0.5,
  cross: 3,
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
  rec: Rec | null;
}

function endChoices(ends: number[], max: number): number[] {
  const counts = new Map<number, number>();
  for (const e of ends) if (e <= max) counts.set(e, (counts.get(e) ?? 0) + 1);
  const uniq = [...counts.keys()].sort((a, b) => a - b);
  if (uniq.length <= 3) return uniq;
  const common = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
  return [...new Set([uniq[0], common, uniq[uniq.length - 1]])];
}

export function assignVoices(notesIn: VoiceNote[], maxVoices: 1 | 2, tpq: number, p: VoiceParams = DEFAULT_VOICE_PARAMS): VoiceResult {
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

  let beam: State[] = [{ cost: 0, v: [null, null], rec: null }];
  groups.forEach((g, gi) => {
    const s = notesIn[g[0]].start;
    const m = g.length;
    const cap = (idx: number[]) => Math.min(...idx.map((i) => limit[i]));
    const splits = [];
    for (let k = maxVoices === 1 ? m : 0; k <= m; k++) {
      const top = g.slice(0, k);
      const low = g.slice(k);
      splits.push({
        k,
        top,
        low,
        opts1: top.length ? endChoices(top.map((i) => end[i]), cap(top)) : [0],
        opts2: low.length ? endChoices(low.map((i) => end[i]), cap(low)) : [0],
      });
    }
    const next: State[] = [];
    for (const st of beam) {
      const busy = st.v.map((x) => (x && x.end > s ? x : null));
      for (const { k, top, low, opts1, opts2 } of splits) {
        for (const e1 of opts1) {
          for (const e2 of opts2) {
            let c = st.cost;
            const v: [Slot | null, Slot | null] = [busy[0], busy[1]];
            const place = (vi: 0 | 1, idx: number[], e: number) => {
              if (!idx.length) return;
              const b = busy[vi];
              if (b) c += b.count * ((p.trunc * (b.end - s)) / tpq + (p.relative * (b.end - s)) / (b.end - b.start));
              for (const i of idx) {
                const d = Math.abs(end[i] - e);
                c += (p.unify * d) / tpq + (p.relative * d) / (end[i] - s);
              }
              v[vi] = { start: s, end: e, lo: notesIn[idx[idx.length - 1]].pitch, hi: notesIn[idx[0]].pitch, count: idx.length };
            };
            place(0, top, e1);
            place(1, low, e2);
            if (low.length) {
              c += p.second;
              const prev2 = st.v[1];
              if (!prev2 || prev2.end < s) c += p.secondStart;
            }
            const a = v[0];
            const b = v[1];
            if (a && b && b.hi > a.lo) c += p.cross * (1 + (b.hi - a.lo) / 12);
            next.push({ cost: c, v, rec: { g: gi, k, e1, e2, prev: st.rec } });
          }
        }
      }
    }
    next.sort((x, y) => x.cost - y.cost);
    const seen = new Set<string>();
    beam = [];
    for (const st of next) {
      const key = st.v.map((x) => (x ? `${x.end},${x.lo},${x.hi}` : '-')).join('|');
      if (seen.has(key)) continue;
      seen.add(key);
      beam.push(st);
      if (beam.length >= p.beam) break;
    }
  });

  const recs: Rec[] = [];
  for (let r = beam[0]?.rec ?? null; r; r = r.prev) recs.push(r);
  recs.reverse();
  const cur: [number[], number[]] = [[], []];
  for (const r of recs) {
    const g = groups[r.g];
    const s = notesIn[g[0]].start;
    const parts: [number[], number[]] = [g.slice(0, r.k), g.slice(r.k)];
    for (const vi of [0, 1] as const) {
      if (!parts[vi].length) continue;
      for (const i of cur[vi]) if (end[i] > s) end[i] = s;
      const e = vi === 0 ? r.e1 : r.e2;
      for (const i of parts[vi]) {
        end[i] = e;
        voice[i] = vi === 0 ? 1 : 2;
      }
      cur[vi] = parts[vi];
    }
  }
  return { voice, end, dropped };
}
