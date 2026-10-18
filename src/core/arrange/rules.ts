import type { ArrangeNote, ArrangeRules } from '../contracts.ts';
import { findFigures, keepersByPc } from './analysis.ts';
import type { Figure } from './analysis.ts';
import { bottom, eventsOf, spanOf, top } from './events.ts';
import { mod } from './grid.ts';
import type { Grid } from './grid.ts';
import type { Work } from './work.ts';

export type AutoLevel = 1 | 2 | 3 | 4;

export interface LevelRules {
  // [right, left], each [on a bar or half bar, elsewhere]
  chord: [[number, number], [number, number]];
  span: number;
  // onsets per second and hand, melody not counted
  rate: number;
  figureRate: number;
  accompaniment: 'thin' | 'bass';
  melodyRate: number;
  range: [number, number] | null;
  doublings: boolean;
  ornaments: boolean;
  secondVoice: boolean;
  passing: boolean;
}

export const LEVEL_RULES: Record<AutoLevel, LevelRules> = {
  1: { chord: [[5, 5], [5, 5]], span: 12, rate: 6, figureRate: 6, accompaniment: 'thin', melodyRate: 9, range: null, doublings: false, ornaments: false, secondVoice: false, passing: false },
  2: { chord: [[3, 3], [3, 3]], span: 12, rate: 4, figureRate: 4, accompaniment: 'thin', melodyRate: 6, range: null, doublings: false, ornaments: false, secondVoice: false, passing: false },
  3: { chord: [[2, 1], [3, 3]], span: 9, rate: 3, figureRate: 3, accompaniment: 'bass', melodyRate: 4, range: [33, 88], doublings: true, ornaments: true, secondVoice: true, passing: false },
  4: { chord: [[1, 1], [2, 1]], span: 7, rate: 2, figureRate: 0, accompaniment: 'bass', melodyRate: 2.5, range: [43, 74], doublings: true, ornaments: true, secondVoice: true, passing: true },
};

export const HAND_SIZE_SHIFT = { small: -2, medium: 0, large: 2 } as const;
const WINDOW = 2;
const STEP = 0.5;

export const capAt = (lim: LevelRules, staff: 1 | 2, strong: boolean): number => lim.chord[staff - 1][strong ? 0 : 1];

export function capViolations(notes: ArrangeNote[], grid: Grid, level: AutoLevel, spanShift = 0): { ids: number[]; start: number }[] {
  const lim = LEVEL_RULES[level];
  const out: { ids: number[]; start: number }[] = [];
  const live = notes.filter((n) => n.end > n.start);
  for (const staff of [1, 2] as const) {
    for (const e of eventsOf(live, staff)) {
      if (e.notes.length > capAt(lim, staff, grid.weight(e.start) >= 0.8) || spanOf(e) > lim.span + spanShift) out.push({ ids: e.notes.map((n) => n.id), start: e.start });
    }
  }
  return out;
}

const imp = (w: Work, n: ArrangeNote): number => w.roles.importance.get(n.id) ?? 0;

function chordAnchors(kept: ArrangeNote[]): Set<number> {
  const out = new Set<number>();
  for (const staff of [1, 2] as const) for (const e of eventsOf(kept, staff)) if (e.notes.length > 1) out.add((staff === 1 ? top(e) : bottom(e)).id);
  return out;
}

export function ornaments(w: Work): void {
  w.omit(w.roles.ornament, 'ornament');
  for (const [id, end] of w.roles.trills) w.extendTo(id, end, 'ornament');
}

export function duplicates(w: Work): void {
  const kept = w.kept();
  const anchors = chordAnchors(kept);
  const groups = new Map<string, ArrangeNote[]>();
  for (const n of kept) {
    const k = `${n.start}:${n.pitch}`;
    groups.set(k, [...(groups.get(k) ?? []), n]);
  }
  const drop: number[] = [];
  const grow: [number, number][] = [];
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    const keep =
      g.find((n) => w.roles.melody.has(n.id)) ?? [...g].sort((a, b) => Number(anchors.has(b.id)) - Number(anchors.has(a.id)) || b.end - a.end || a.staff - b.staff)[0];
    for (const n of g) if (n !== keep && !anchors.has(n.id)) drop.push(n.id);
    grow.push([keep.id, Math.max(...g.map((n) => n.end))]);
  }
  if (!w.omit(drop, 'duplicate').length) return;
  for (const [id, end] of grow) w.extendTo(id, end, 'duplicate');
}

export function doublings(w: Work): void {
  const drop: number[] = [];
  for (const staff of [1, 2] as const) {
    for (const e of eventsOf(w.kept(), staff)) {
      if (e.notes.length < 2) continue;
      const keep = keepersByPc(e, (n) => imp(w, n));
      for (const n of e.notes) if (!keep.has(n.id)) drop.push(n.id);
    }
  }
  w.omit(drop, 'doubling');
}

export function chords(w: Work, lim: LevelRules): void {
  const drop: number[] = [];
  for (const staff of [1, 2] as const) {
    for (const e of eventsOf(w.kept(), staff)) {
      const max = capAt(lim, staff, w.grid.weight(e.start) >= 0.8);
      if (e.notes.length <= max) continue;
      const anchor = staff === 1 ? top(e) : bottom(e);
      const rest = e.notes.filter((n) => n !== anchor).sort((a, b) => imp(w, b) - imp(w, a) || (staff === 1 ? b.pitch - a.pitch : a.pitch - b.pitch));
      for (const n of rest.slice(max - 1)) drop.push(n.id);
    }
  }
  w.omit(drop, 'chord');
}

export function span(w: Work, cap: number): void {
  const kept = w.kept();
  const drop: number[] = [];
  for (const staff of [1, 2] as const) {
    const other = kept.filter((n) => n.staff !== staff);
    for (const e of eventsOf(kept, staff)) {
      if (spanOf(e) <= cap) continue;
      const anchor = staff === 1 ? top(e) : bottom(e);
      const live = e.notes.filter((n) => n !== anchor);
      const pitches = new Map(e.notes.map((n) => [n.id, n.pitch]));
      live.sort((a, b) => Math.abs(b.pitch - anchor.pitch) - Math.abs(a.pitch - anchor.pitch));
      const sounding = other.filter((m) => m.start <= e.start && m.end > e.start).map((m) => m.pitch);
      let held: number[] | null = null;
      for (const n of live) {
        if (Math.abs(n.pitch - anchor.pitch) <= cap) continue;
        held ??= kept.filter((m) => m.staff === staff && m.start < e.start && m.end > e.start).map((m) => m.pitch);
        const pcTaken = [...pitches].some(([id, p]) => id !== n.id && mod(p, 12) === mod(n.pitch, 12));
        const to = n.pitch + 12 * Math.sign(anchor.pitch - n.pitch);
        const fits =
          !pcTaken &&
          Math.abs(to - anchor.pitch) <= cap &&
          (staff === 1 ? to < anchor.pitch : to > anchor.pitch) &&
          ![...pitches.values()].includes(to) &&
          !held.includes(to) &&
          (staff === 1 ? sounding.every((p) => to > p) : sounding.every((p) => to < p));
        if (fits) {
          w.shift(n.id, to - n.pitch, 'span');
          pitches.set(n.id, to);
        } else {
          drop.push(n.id);
          pitches.delete(n.id);
        }
      }
    }
  }
  w.omit(drop, 'span');
}

export function accompaniment(w: Work, lim: LevelRules, fromSource = true): void {
  let figs = fromSource ? w.roles.figures : findFigures(eventsOf(w.kept(), 2), w.grid, w.roles.role);
  for (let round = 0; round < 4 && figs.length; round++) {
    if (!reduceFigures(w, lim, figs)) break;
    figs = findFigures(eventsOf(w.kept(), 2), w.grid, w.roles.role);
  }
}

function reduceFigures(w: Work, lim: LevelRules, figs: Figure[]): boolean {
  let changed = false;
  for (const f of figs) {
    if ((lim.figureRate > 0 && f.rate <= lim.figureRate) || !w.isKept(f.bass)) continue;
    const live = f.ids.filter((id) => w.isKept(id) && w.states.get(id)!.staff === 2);
    const tone = lim.accompaniment === 'thin' && f.tone !== null && live.includes(f.tone) ? f.tone : null;
    const drop = live.filter((id) => id !== f.bass && id !== tone);
    if (!w.omit(drop, 'accompaniment').length) continue;
    changed = true;
    if (f.bassShift && w.states.get(f.bass)!.pitch === w.states.get(f.bass)!.src.pitch) w.shift(f.bass, f.bassShift, 'accompaniment');
    w.extendTo(f.bass, f.spanEnd, 'accompaniment');
    if (tone !== null) w.extendTo(tone, f.spanEnd, 'accompaniment');
  }
  return changed;
}

export function speed(w: Work, cap: number): void {
  const most = Math.floor(cap * WINDOW + 1e-9);
  for (const staff of [1, 2] as const) {
    const evs = eventsOf(w.kept(), staff).filter((e) => !e.notes.some((n) => w.roles.melody.has(n.id)));
    if (evs.length <= most) continue;
    const t = evs.map((e) => w.grid.seconds(e.start));
    const value = evs.map((e) => Math.max(...e.notes.map((n) => imp(w, n))));
    const gone = new Array<boolean>(evs.length).fill(false);
    const stuck = new Array<boolean>(evs.length).fill(false);
    let lo = 0;
    // fixed grid so a second run sees the same windows
    for (let t0 = Math.floor(t[0] / STEP) * STEP; t0 <= t[t.length - 1]; t0 += STEP) {
      while (lo < t.length && t[lo] < t0) lo++;
      const idx: number[] = [];
      for (let i = lo; i < t.length && t[i] < t0 + WINDOW; i++) if (!gone[i]) idx.push(i);
      let excess = idx.length - most;
      if (excess <= 0) continue;
      for (const i of idx.filter((x) => !stuck[x]).sort((a, b) => value[a] - value[b] || t[b] - t[a])) {
        if (excess <= 0) break;
        const ids = evs[i].notes.map((n) => n.id);
        w.omit(ids, 'speed');
        if (ids.every((id) => !w.isKept(id))) {
          gone[i] = true;
          excess--;
        } else stuck[i] = true;
      }
    }
  }
}

export function secondVoice(w: Work): void {
  w.omit(w.roles.secondVoice, 'second-voice');
  for (const [id, end] of w.roles.heldUnder) w.cutTo(id, end, 'second-voice');
}

export function passing(w: Work): void {
  const gone = new Set(w.omit(w.roles.passing, 'passing'));
  if (!gone.size) return;
  const line = w.roles.line;
  for (let i = 0; i < line.length; i++) {
    if (!gone.has(line[i])) continue;
    let p = i - 1;
    while (p >= 0 && !w.isKept(line[p])) p--;
    let q = i + 1;
    while (q < line.length && !w.isKept(line[q])) q++;
    if (p >= 0 && q < line.length) w.extendTo(line[p], w.states.get(line[q])!.src.start, 'passing');
  }
}

export function runLevel(w: Work, level: AutoLevel, rules: ArrangeRules, spanShift = 0): void {
  const lim = LEVEL_RULES[level];
  if (rules.ornaments && lim.ornaments) ornaments(w);
  duplicates(w);
  if (rules.doublings && lim.doublings) doublings(w);
  if (rules.chords) chords(w, lim);
  if (rules.span) span(w, lim.span + spanShift);
  if (rules.accompaniment) accompaniment(w, lim);
  if (rules.secondVoice && lim.secondVoice) secondVoice(w);
  speed(w, lim.rate);
  if (rules.accompaniment) accompaniment(w, lim, false);
  if (rules.passing && lim.passing) passing(w);
}
