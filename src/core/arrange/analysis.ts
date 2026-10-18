import { TPQ } from '../contracts.ts';
import type { ArrangeNote } from '../contracts.ts';
import { bottom, byTime, eventsOf, top } from './events.ts';
import type { Event } from './events.ts';
import { mod } from './grid.ts';
import type { Grid } from './grid.ts';

// 32nd note
export const SHORT = TPQ / 8;
const TOL = TPQ / 8;

const CHORDS: number[][] = [
  [0, 4, 7],
  [0, 3, 7],
  [0, 3, 6],
  [0, 4, 8],
  [0, 4, 7, 10],
  [0, 4, 7, 11],
  [0, 3, 7, 10],
  [0, 3, 6, 10],
  [0, 5, 7],
];
// root, third, fifth, seventh
const ROLE_SCORE = [1, 0.8, 0.3, 0.6];
const SUS = CHORDS.length - 1;

export interface Fit {
  root: number;
  tones: number[];
  fit: number;
}

export function fitChord(w: number[], bassPc: number | null): Fit | null {
  const total = w.reduce((a, b) => a + b, 0);
  if (total <= 0 || w.filter((x) => x > 0).length < 2) return null;
  let best = { score: -Infinity, root: 0, t: 0 };
  for (let root = 0; root < 12; root++) {
    for (let t = 0; t < CHORDS.length; t++) {
      const tpl = CHORDS[t];
      let on = 0;
      for (const i of tpl) on += w[(root + i) % 12];
      let score = on - 0.6 * (total - on);
      if (tpl.length === 4) score -= 0.15 * total;
      if (t === SUS) score -= 0.1 * total;
      if (root === bassPc) score += 0.2 * total;
      if (score > best.score + 1e-9) best = { score, root, t };
    }
  }
  const b = best;
  const tones = CHORDS[b.t].map((i) => (b.root + i) % 12);
  const on = tones.reduce((a, pc) => a + w[pc], 0);
  return { root: b.root, tones: b.t === SUS ? [tones[0], -1, tones[2]] : tones, fit: on / total };
}

export interface Figure {
  start: number;
  end: number;
  spanEnd: number;
  bass: number;
  bassShift: number;
  tone: number | null;
  rate: number;
  ids: number[];
}

export interface Roles {
  melody: Set<number>;
  bass: Set<number>;
  ornament: Set<number>;
  trills: Map<number, number>;
  importance: Map<number, number>;
  role: Map<number, number>;
  figures: Figure[];
  secondVoice: Set<number>;
  heldUnder: Map<number, number>;
  passing: Set<number>;
  line: number[];
}

export function findOrnaments(notes: ArrangeNote[], grid: Grid): { ornament: Set<number>; trills: Map<number, number> } {
  const ornament = new Set<number>();
  const trills = new Map<number, number>();
  for (const staff of [1, 2] as const) {
    const evs = eventsOf(notes, staff);
    const single = evs.map((e) => e.notes.length === 1);
    for (let i = 0; i < evs.length; ) {
      let j = i;
      while (
        j + 1 < evs.length &&
        single[j] &&
        single[j + 1] &&
        evs[j + 1].start - evs[j].start <= SHORT &&
        dur(evs[j].notes[0]) <= SHORT &&
        Math.abs(evs[j + 1].notes[0].pitch - evs[j].notes[0].pitch) <= 2 &&
        evs[j + 1].notes[0].pitch !== evs[j].notes[0].pitch &&
        (j === i || evs[j + 1].notes[0].pitch === evs[j - 1].notes[0].pitch)
      )
        j++;
      if (j - i + 1 >= 4) {
        trills.set(evs[i].notes[0].id, evs[j].notes[0].end);
        for (let k = i + 1; k <= j; k++) ornament.add(evs[k].notes[0].id);
        i = j + 1;
      } else i++;
    }
    // grace notes
    const at = new Map(evs.map((e) => [e.start, e]));
    for (const e of evs) {
      for (const n of e.notes) {
        if (ornament.has(n.id) || trills.has(n.id) || dur(n) > SHORT) continue;
        const next = at.get(n.end);
        if (!next || grid.weight(next.start) <= grid.weight(n.start)) continue;
        const d = Math.abs((staff === 1 ? top(next) : bottom(next)).pitch - n.pitch);
        if (d >= 1 && d <= 2) ornament.add(n.id);
      }
    }
  }
  return { ornament, trills };
}

const dur = (n: ArrangeNote): number => n.end - n.start;

export function findMelody(notes: ArrangeNote[], ornament: Set<number>): number[] {
  const line: ArrangeNote[] = [];
  let held: ArrangeNote[] = [];
  for (const e of eventsOf(notes.filter((n) => !ornament.has(n.id)), 1)) {
    const t = top(e);
    held = held.filter((m) => m.end > e.start + TOL);
    if (held.some((m) => m.pitch > t.pitch)) continue;
    line.push(t);
    held.push(t);
  }
  return line.map((n) => n.id);
}

export function analyze(notes: ArrangeNote[], grid: Grid): Roles {
  const { ornament, trills } = findOrnaments(notes, grid);
  const line = findMelody(notes, ornament);
  const melody = new Set(line);
  const plain = notes.filter((n) => !ornament.has(n.id));
  const rh = eventsOf(plain, 1);
  const lh = eventsOf(plain, 2);

  const bass = new Set<number>();
  let held: ArrangeNote[] = [];
  for (const e of lh) {
    const b = bottom(e);
    held = held.filter((m) => m.end > e.start + TOL);
    if (!held.some((m) => m.pitch < b.pitch)) bass.add(b.id);
    held.push(...e.notes);
  }

  const win = grid.strongUnit;
  const sorted = [...plain].sort(byTime);
  const role = new Map<number, number>();
  const fits = new Map<number, Fit | null>();
  const fitAt = (k: number): Fit | null => {
    if (fits.has(k)) return fits.get(k)!;
    const ws = grid.origin + k * win;
    const we = ws + win;
    const w = new Array<number>(12).fill(0);
    let low: ArrangeNote | null = null;
    for (const n of sorted) {
      if (n.start >= we) break;
      if (n.end <= ws) continue;
      const ov = (Math.min(n.end, we) - Math.max(n.start, ws)) / TPQ;
      w[mod(n.pitch, 12)] += ov * (n.start >= ws ? 1.25 : 1);
      if (!low || n.pitch < low.pitch) low = n;
    }
    if (low) w[mod(low.pitch, 12)] *= 1.5;
    const f = fitChord(w, low ? mod(low.pitch, 12) : null);
    fits.set(k, f);
    return f;
  };
  for (const n of plain) {
    const f = fitAt(Math.floor((n.start - grid.origin) / win));
    const i = f ? f.tones.indexOf(mod(n.pitch, 12)) : -2;
    role.set(n.id, i >= 0 ? ROLE_SCORE[i] : i === -2 ? 0.5 : 0.1);
  }

  const importance = new Map<number, number>();
  const rhStart = new Map<number, Set<number>>();
  const lhStart = new Map<number, Set<number>>();
  for (const [evs, map] of [
    [rh, rhStart],
    [lh, lhStart],
  ] as const) {
    for (const e of evs) map.set(e.start, new Set(e.notes.map((n) => mod(n.pitch, 12))));
  }
  for (const evs of [rh, lh]) evs.forEach((e, i) => {
    const keep = keepersByPc(e, (n) => role.get(n.id) ?? 0);
    const other = (e.staff === 1 ? lhStart : rhStart).get(e.start);
    const prev = i > 0 && e.start - evs[i - 1].start <= grid.beat ? new Set(evs[i - 1].notes.map((n) => n.pitch)) : null;
    for (const n of e.notes) {
      const d = n.end - n.start;
      const dup = keep.has(n.id) ? (other?.has(mod(n.pitch, 12)) ? 0.5 : 0) : 1;
      const vel = Math.max(-1, Math.min(1, (n.velocity - 64) / 64));
      const value =
        3 * (bass.has(n.id) ? 1 : 0) +
        1.5 * grid.weight(n.start) +
        Math.max(0, Math.min(1, Math.log2(d / (TPQ / 4)) / 4)) +
        (role.get(n.id) ?? 0.5) -
        1.5 * dup -
        (prev?.has(n.pitch) ? 0.5 : 0) -
        ((n.confidence ?? 1) < 0.5 ? 0.5 : 0) +
        0.3 * vel +
        (melody.has(n.id) ? 100 : 0);
      importance.set(n.id, value);
    }
  });
  for (const n of notes) if (ornament.has(n.id)) importance.set(n.id, -1);

  return {
    melody,
    bass,
    ornament,
    trills,
    importance,
    role,
    figures: findFigures(lh, grid, role),
    ...findSecondVoice(rh, melody, line, notes),
    passing: findPassing(line, notes, grid),
    line,
  };
}

export function keepersByPc(e: Event, score: (n: ArrangeNote) => number): Set<number> {
  const anchor = e.staff === 1 ? top(e) : bottom(e);
  const groups = new Map<number, ArrangeNote[]>();
  for (const n of e.notes) {
    const pc = mod(n.pitch, 12);
    groups.set(pc, [...(groups.get(pc) ?? []), n]);
  }
  const keep = new Set<number>();
  for (const g of groups.values()) {
    if (g.includes(anchor)) {
      keep.add(anchor.id);
      continue;
    }
    const best = [...g].sort((a, b) => score(b) - score(a) || (e.staff === 1 ? b.pitch - a.pitch : a.pitch - b.pitch))[0];
    keep.add(best.id);
  }
  return keep;
}

export function findFigures(lh: Event[], grid: Grid, role: Map<number, number>): Figure[] {
  const out: Figure[] = [];
  const byWin = new Map<number, Event[]>();
  for (const e of lh) {
    const k = Math.floor((e.start - grid.origin) / grid.strongUnit);
    byWin.set(k, [...(byWin.get(k) ?? []), e]);
  }
  const visit = (ws: number, we: number, evs: Event[]) => {
    const f = figureIn(ws, we, evs, grid, role);
    if (f) {
      out.push(f);
      return;
    }
    const beats = Math.round((we - ws) / grid.beat);
    if (beats < 2) return;
    const parts = beats % 2 === 0 ? 2 : beats;
    const step = (we - ws) / parts;
    for (let i = 0; i < parts; i++) {
      const a = ws + i * step;
      visit(a, a + step, evs.filter((e) => e.start >= a && e.start < a + step));
    }
  };
  for (const [k, evs] of byWin) visit(grid.origin + k * grid.strongUnit, grid.origin + (k + 1) * grid.strongUnit, evs);
  return out.sort((a, b) => a.start - b.start);
}

function figureIn(ws: number, we: number, evs: Event[], grid: Grid, role: Map<number, number>): Figure | null {
  if (evs.length < (we - ws >= 2 * grid.beat ? 2 : 3)) return null;
  const ns = evs.flatMap((e) => e.notes);
  const w = new Array<number>(12).fill(0);
  for (const n of ns) w[mod(n.pitch, 12)] += 1;
  const pcs = w.filter((x) => x > 0).length;
  if (pcs > 5) return null;
  if (pcs > 1) {
    const fit = fitChord(w, mod(bottom(evs[0]).pitch, 12));
    if (!fit || fit.fit < 0.75) return null;
  }
  let steps = 0;
  for (let i = 1; i < evs.length; i++) {
    const d = Math.abs(bottom(evs[i]).pitch - bottom(evs[i - 1]).pitch);
    if (d >= 1 && d <= 2) steps++;
  }
  if (steps * 2 > evs.length - 1) return null;
  const b = bottom(evs[0]);
  const pc = mod(b.pitch, 12);
  const low = Math.min(...ns.filter((n) => mod(n.pitch, 12) === pc).map((n) => n.pitch));
  const bottoms = evs.slice(1).map(bottom);
  const score = (n: ArrangeNote) => (role.get(n.id) ?? 0) + grid.weight(n.start) - 0.15 * Math.abs(n.pitch - low);
  const pool = bottoms.some((n) => mod(n.pitch, 12) !== pc) ? bottoms.filter((n) => mod(n.pitch, 12) !== pc) : bottoms;
  const tone = pool.sort((x, y) => score(y) - score(x) || x.start - y.start)[0];
  return {
    start: ws,
    end: we,
    spanEnd: Math.min(we, Math.max(...ns.map((n) => n.end))),
    bass: b.id,
    bassShift: low - b.pitch,
    tone: tone ? tone.id : null,
    rate: evs.length / Math.max(1e-6, grid.seconds(we) - grid.seconds(ws)),
    ids: ns.map((n) => n.id),
  };
}

function findSecondVoice(rh: Event[], melody: Set<number>, line: number[], notes: ArrangeNote[]): Pick<Roles, 'secondVoice' | 'heldUnder'> {
  const byId = new Map(notes.map((n) => [n.id, n]));
  const onsets = line.map((id) => byId.get(id)!.start);
  const after = (t: number, strict: boolean) => {
    let lo = 0;
    let hi = onsets.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (strict ? onsets[m] <= t : onsets[m] < t) lo = m + 1;
      else hi = m;
    }
    return lo;
  };
  const secondVoice = new Set<number>();
  const heldUnder = new Map<number, number>();
  for (const e of rh) {
    const lead = e.notes.find((n) => melody.has(n.id));
    for (const n of e.notes) {
      if (n === lead) continue;
      if (!lead) secondVoice.add(n.id);
      else if (after(n.end - TOL, false) - after(n.start, true) >= 2) heldUnder.set(n.id, Math.max(lead.end, n.start + 1));
    }
  }
  return { secondVoice, heldUnder };
}

function findPassing(line: number[], notes: ArrangeNote[], grid: Grid): Set<number> {
  const byId = new Map(notes.map((n) => [n.id, n]));
  const m = line.map((id) => byId.get(id)!);
  const cand = m.map((c, i) => {
    if (i === 0 || i + 1 >= m.length) return false;
    const [a, b] = [m[i - 1], m[i + 1]];
    if (c.end - c.start >= TPQ / 2 || grid.weight(c.start) >= 0.6) return false;
    const d1 = c.pitch - a.pitch;
    const d2 = b.pitch - c.pitch;
    if (Math.abs(d1) < 1 || Math.abs(d1) > 2 || Math.abs(d2) < 1 || Math.abs(d2) > 2 || Math.sign(d1) !== Math.sign(d2)) return false;
    return a.end >= c.start - TOL && b.start <= c.end + TOL;
  });
  const out = new Set<number>();
  for (let i = 0; i < m.length; ) {
    if (!cand[i]) {
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < m.length && cand[j + 1]) j++;
    for (let k = i; k < j; k += 2) out.add(m[k].id);
    i = j + 1;
  }
  return out;
}
