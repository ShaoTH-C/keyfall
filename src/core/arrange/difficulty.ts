import { TPQ } from '../contracts.ts';
import type { ArrangeContext, ArrangeNote, BarFlag, DifficultyComponent, DifficultyFeatures, DifficultyReport } from '../contracts.ts';
import { eventsOf } from './events.ts';
import type { Event } from './events.ts';
import { makeGrid, mod } from './grid.ts';
import type { Grid } from './grid.ts';
import { estimateKey, keyName } from './key.ts';
import type { KeyGuess } from './key.ts';
import { tr } from '../lang.ts';

// calibrated on Mikrokosmos
export const WEIGHTS: Record<DifficultyComponent, number> = { speed: 0.3, chord: 0.15, span: 0.15, leap: 0.15, reading: 0.1, indep: 0.1, rhythm: 0.05 };
type Component = DifficultyComponent;
export const COMPONENTS = Object.keys(WEIGHTS) as Component[];
export const CUTS = [15, 30, 45, 60];
export const DIFFICULTY_LABELS = ['入门', '初级', '中级', '高级', '专业'] as const;
const DECAY = 0.9;
const PEAK_BARS = 4;
// seconds
export const LOOKBACK = 0.5;
const BLACK = new Set([1, 3, 6, 8, 10]);
const hand = (h: number): string => (h ? tr('左手', 'Left hand') : tr('右手', 'Right hand'));
const VALUES = [60, 80, 120, 160, 240, 320, 480, 640, 960, 1280, 1920, 3840];

const clamp = (x: number): number => Math.max(0, Math.min(1, x));

function ramp(x: number, pts: [number, number][]): number {
  if (x <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    if (x <= x1) {
      const [x0, y0] = pts[i - 1];
      return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
    }
  }
  return pts[pts.length - 1][1];
}

export const levelOf = (score: number): DifficultyReport['level'] => (1 + CUTS.filter((c) => score >= c).length) as DifficultyReport['level'];

interface BarStat {
  events: [number, number];
  maxChord: [number, number];
  chordEvents: [number, number];
  span: [number, number];
  disp: [number, number];
  black: [number, number];
  ook: [number, number];
  tuplets: number;
  sync: number;
  indep: number;
  under: [number, number];
  wide: boolean;
}

const emptyBar = (): BarStat => ({
  events: [0, 0],
  maxChord: [0, 0],
  chordEvents: [0, 0],
  span: [0, 0],
  disp: [0, 0],
  black: [0, 0],
  ook: [0, 0],
  tuplets: 0,
  sync: 0,
  indep: 0,
  under: [0, 0],
  wide: false,
});

export interface Analysis {
  grid: Grid;
  key: KeyGuess;
  bars: number;
  stats: BarStat[];
  comps: Record<Component, number>[];
  barScores: number[];
  contrib: Record<Component, number>;
  components: Record<Component, number>;
  flags: { bar: number; code: BarFlag }[];
  score: number;
  features: DifficultyFeatures;
  peakHandRate: [number, number];
}

export interface DifficultyOptions {
  key?: KeyGuess;
  readingWeight?: number;
}

const weightOf = (n: ArrangeNote): number => ((n.confidence ?? 1) < 0.5 ? 0.5 : 1);

export function analyzeDifficulty(notes: ArrangeNote[], ctx: ArrangeContext, opts: DifficultyOptions = {}): Analysis {
  const grid = makeGrid(ctx);
  const k = opts.key ?? estimateKey(notes);
  const W = { ...WEIGHTS, reading: opts.readingWeight ?? WEIGHTS.reading };
  const live = notes.filter((n) => n.end > n.start);
  const maxEnd = live.reduce((m, n) => Math.max(m, n.end), -Infinity);
  const bars = live.length ? grid.barOf(Math.max(...live.map((n) => n.start))) + 1 : 1;
  const stats = Array.from({ length: bars }, emptyBar);
  const hands: Event[][] = [eventsOf(live, 1), eventsOf(live, 2)];
  const quarters = (b: number) => Math.max(1, (grid.barStart(b + 1) - grid.barStart(b)) / TPQ);
  const leaps: [number, number] = [0, 0];
  const iois: [number[], number[]] = [[], []];
  let syncTotal = 0;

  hands.forEach((evs, h) => {
    evs.forEach((e, i) => {
      const s = stats[grid.barOf(e.start)];
      const ws = e.notes.map(weightOf);
      const size = ws.reduce((x, y) => x + y, 0);
      s.events[h] += Math.max(...ws);
      s.maxChord[h] = Math.max(s.maxChord[h], size);
      if (size > 1) s.chordEvents[h]++;
      const sure = e.notes.filter((n) => weightOf(n) === 1);
      const width = sure.length ? sure[sure.length - 1].pitch - sure[0].pitch : 0;
      s.span[h] = Math.max(s.span[h], width);
      if (width > 15) s.wide = true;
      for (const n of e.notes) {
        const pc = mod(n.pitch, 12);
        if (BLACK.has(pc)) s.black[h]++;
        if (!k.scale.has(pc)) s.ook[h]++;
      }
      const q = mod(e.start - grid.origin, TPQ);
      if (!grid.compound && q % 160 === 0 && q % 120 !== 0) s.tuplets++;
      const next = grid.syncEnd(e.start);
      if (e.notes.some((n) => n.end > next)) {
        s.sync++;
        syncTotal++;
      }
      if (i > 0) iois[h].push(e.start - evs[i - 1].start);
      if (!sure.length) return;
      // a time window, so dropping notes never adds reach
      const t = grid.seconds(e.start);
      const a = (h === 0 ? sure[sure.length - 1] : sure[0]).pitch;
      let lo = sure[0].pitch;
      let hi = sure[sure.length - 1].pitch;
      let move = 0;
      for (let j = i - 1; j >= 0 && t - grid.seconds(evs[j].start) <= LOOKBACK + 1e-9; j--) {
        const x = evs[j].notes.filter((n) => weightOf(n) === 1);
        if (!x.length) continue;
        lo = Math.min(lo, x[0].pitch);
        hi = Math.max(hi, x[x.length - 1].pitch);
        move = Math.max(move, Math.abs(a - (h === 0 ? x[x.length - 1] : x[0]).pitch));
      }
      const d = hi - lo - 12;
      s.disp[h] += d >= 12 ? 2 : d >= 7 ? 1 : 0;
      if (move > 12) leaps[h]++;
    });
    let held = -Infinity;
    for (const e of evs) {
      if (held >= e.start + TPQ / 4) stats[grid.barOf(e.start)].under[h]++;
      for (const n of e.notes) held = Math.max(held, n.end);
    }
  });

  const pos: Map<number, Set<number>>[] = [new Map(), new Map()];
  hands.forEach((evs, h) => {
    for (const e of evs) {
      const bi = Math.floor((e.start - grid.origin) / grid.beat);
      const p = Math.round((e.start - grid.origin - bi * grid.beat) / (grid.beat / 12));
      if (!p) continue;
      const set = pos[h].get(bi) ?? new Set<number>();
      set.add(p);
      pos[h].set(bi, set);
    }
  });
  for (const [bi, r] of pos[0]) {
    const l = pos[1].get(bi);
    if (l && (r.size > 1 || l.size > 1 || [...r][0] !== [...l][0])) stats[grid.barOf(grid.origin + bi * grid.beat)].indep++;
  }

  const comps = stats.map((s, b): Record<Component, number> => {
    const T = Math.max(1, grid.seconds(grid.barStart(b + 1)) - grid.seconds(grid.barStart(b)));
    const Q = quarters(b);
    const B = Math.max(1, (grid.barStart(b + 1) - grid.barStart(b)) / grid.beat);
    const mx = (v: [number, number]) => Math.max(v[0], v[1]);
    return {
      speed: clamp(Math.log(Math.max(1, mx(s.events) / T)) / Math.log(12)),
      chord: 0.5 * clamp((mx(s.maxChord) - 1) / 4) + 0.5 * clamp(mx(s.chordEvents) / (2 * Q) / 0.5),
      span: ramp(mx(s.span), [
        [4, 0],
        [7, 0.3],
        [12, 0.7],
        [14, 1],
      ]),
      leap: clamp(mx(s.disp) / (4 * Q) / 0.3),
      reading: 0.5 * clamp(mx(s.black) / (2 * Q) / 0.4) + 0.5 * clamp(mx(s.ook) / (2 * Q) / 0.3),
      indep: clamp(s.indep / B / 0.5),
      rhythm: Math.max(clamp(s.tuplets / (2 * Q) / 0.1), clamp(s.sync / Q / 0.5)),
    };
  });
  const barScores = comps.map((c) => 100 * COMPONENTS.reduce((acc, x) => acc + W[x] * c[x], 0));

  const order = barScores.map((_, b) => b).sort((a, b) => barScores[b] - barScores[a] || a - b);
  let wsum = 0;
  const components = Object.fromEntries(COMPONENTS.map((c) => [c, 0])) as Record<Component, number>;
  order.forEach((b, i) => {
    const w = DECAY ** i;
    wsum += w;
    for (const c of COMPONENTS) components[c] += w * comps[b][c];
  });
  for (const c of COMPONENTS) components[c] /= wsum;
  const contrib = Object.fromEntries(COMPONENTS.map((c) => [c, 100 * W[c] * components[c]])) as Record<Component, number>;
  const score = COMPONENTS.reduce((acc, c) => acc + contrib[c], 0);

  const first = live.reduce((m, n) => Math.min(m, n.start), Infinity);
  const sec = live.length ? Math.max(1, grid.seconds(maxEnd) - grid.seconds(first)) : 1;
  let peak = 0;
  const starts = live.map((n) => n.start).sort((a, b) => a - b);
  const w4 = Math.min(4, bars);
  for (let b = 0; b + w4 <= bars; b++) {
    const a = grid.barStart(b);
    const z = grid.barStart(b + w4);
    const count = countIn(starts, a, z);
    peak = Math.max(peak, count / Math.max(1, grid.seconds(z) - grid.seconds(a)));
  }
  const peakHandRate: [number, number] = [0, 0];
  const span = Math.min(PEAK_BARS, stats.length);
  for (let b = 0; b + span <= stats.length; b++) {
    const T = Math.max(1, grid.seconds(grid.barStart(b + span)) - grid.seconds(grid.barStart(b)));
    for (const h of [0, 1]) {
      let n = 0;
      for (let i = b; i < b + span; i++) n += stats[i].events[h];
      peakHandRate[h] = Math.max(peakHandRate[h], n / T);
    }
  }
  const polyBars = stats.filter((s) => s.under[0] >= 2 || s.under[1] >= 2).length;
  const fullBars = stats.filter((s) => s.events[0] + s.events[1] > 0).length;

  const features: DifficultyFeatures = {
    notesPerSecond: live.length / sec,
    peakNotesPerSecond: peak,
    maxChord: [Math.max(0, ...stats.map((s) => s.maxChord[0])), Math.max(0, ...stats.map((s) => s.maxChord[1]))],
    maxSpan: [Math.max(0, ...stats.map((s) => s.span[0])), Math.max(0, ...stats.map((s) => s.span[1]))],
    leapsPerBar: [leaps[0] / bars, leaps[1] / bars],
    polyphony: fullBars ? polyBars / fullBars : 0,
    fastestValue: fastestValue(iois, bars),
    accidentalsPerBar: stats.reduce((acc, s) => acc + s.ook[0] + s.ook[1], 0) / bars,
    syncopation: clamp(syncTotal / (2 * bars)),
    tempoBpm: live.length ? grid.bpm(first, maxEnd) : grid.bpm(0, 0),
    bars,
  };
  const flags: Analysis['flags'] = [];
  if (!ctx.tempos.length) flags.push({ bar: 0, code: 'tempo-unknown' });
  if (ctx.staffSource === 'model' || ctx.staffSource === 'split') stats.forEach((s, b) => s.wide && flags.push({ bar: b, code: 'hand-split-suspect' }));
  return { grid, key: k, bars, stats, comps, barScores, contrib, components, flags, score, features, peakHandRate };
}

function countIn(sorted: number[], a: number, z: number): number {
  const lower = (x: number) => {
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (sorted[m] < x) lo = m + 1;
      else hi = m;
    }
    return lo;
  };
  return lower(z) - lower(a);
}

function fastestValue(iois: [number[], number[]], bars: number): number {
  const need = Math.max(4, Math.ceil(bars / 4));
  let best = 0;
  let shortest = Infinity;
  for (const xs of iois) {
    for (const v of VALUES) {
      if (xs.filter((x) => x <= v * 1.02).length >= need) {
        best = Math.max(best, 3840 / v);
        break;
      }
    }
    for (const x of xs) shortest = Math.min(shortest, x);
  }
  if (best) return best;
  if (!Number.isFinite(shortest)) return 4;
  return 3840 / (VALUES.find((v) => v * 1.02 >= shortest) ?? 3840);
}

const INTERVALS = ['同度', '二度', '二度', '三度', '三度', '四度', '五度', '五度', '六度', '六度', '七度', '七度', '八度', '九度', '九度', '十度', '十度', '十一度', '十二度', '十二度', '十三度', '十三度', '十四度', '十四度', '两个八度'];
const INTERVALS_EN = ['a unison', 'a second', 'a second', 'a third', 'a third', 'a fourth', 'a fifth', 'a fifth', 'a sixth', 'a sixth', 'a seventh', 'a seventh', 'an octave', 'a ninth', 'a ninth', 'a tenth', 'a tenth', 'an eleventh', 'a twelfth', 'a twelfth', 'a thirteenth', 'a thirteenth', 'a fourteenth', 'a fourteenth', 'two octaves'];
export function intervalName(semitones: number): string {
  const octaves = Math.floor(semitones / 12);
  return tr(INTERVALS[semitones] ?? `${octaves} 个八度以上`, INTERVALS_EN[semitones] ?? `more than ${octaves} octaves`);
}

const handBy = (v: [number, number]): number => (v[1] > v[0] ? 1 : 0);

function reasonFor(c: Component, a: Analysis): string {
  const f = a.features;
  switch (c) {
    case 'speed': {
      const h = handBy(a.peakHandRate);
      const rate = Math.round(a.peakHandRate[h]);
      return tr(`${hand(h)}每秒约 ${rate} 个音`, `${hand(h)}: about ${rate} notes a second`);
    }
    case 'chord': {
      const h = handBy(f.maxChord);
      const most = Math.ceil(f.maxChord[h]);
      return most >= 3 ? tr(`${hand(h)}和弦最多 ${most} 个音`, `${hand(h)}: chords of up to ${most} notes`) : tr(`${hand(h)}双音、和弦多`, `${hand(h)}: many double notes and chords`);
    }
    case 'span': {
      const h = handBy(f.maxSpan);
      return tr(`${hand(h)}跨度达${intervalName(f.maxSpan[h])}`, `${hand(h)}: stretches of up to ${intervalName(f.maxSpan[h])}`);
    }
    case 'leap': {
      const h = handBy(f.leapsPerBar);
      if (f.leapsPerBar[h] >= 0.25) return tr(`${hand(h)}常有八度以上的大跳`, `${hand(h)}: frequent leaps of over an octave`);
      const mover = hand(handBy([a.stats.reduce((x, s) => x + s.disp[0], 0), a.stats.reduce((x, s) => x + s.disp[1], 0)]));
      return tr(`${mover}手位移动大`, `${mover}: moves around a lot`);
    }
    case 'reading':
      if (Math.abs(a.key.fifths) >= 3) return tr(`升降号多（${keyName(a.key)}）`, `Many sharps or flats (${keyName(a.key)})`);
      return f.accidentalsPerBar >= 1 ? tr(`临时升降号多（每小节约 ${Math.round(f.accidentalsPerBar)} 个）`, `Many accidentals (about ${Math.round(f.accidentalsPerBar)} a bar)`) : tr('黑键多', 'Many black keys');
    case 'indep':
      return tr('两手节奏独立', 'The hands play different rhythms');
    case 'rhythm': {
      const tup = a.stats.reduce((x, s) => x + s.tuplets, 0);
      return tup > a.stats.reduce((x, s) => x + s.sync, 0) ? tr('三连音等不规则节奏', 'Triplets and other uneven rhythms') : tr('切分节奏多', 'A lot of syncopation');
    }
  }
}

export function reasonsOf(a: Analysis): string[] {
  const ranked = COMPONENTS.filter((c) => a.contrib[c] > 0).sort((x, y) => a.contrib[y] - a.contrib[x]);
  const strong = ranked.filter((c, i) => i === 0 || a.contrib[c] >= Math.max(2, 0.15 * a.score));
  return strong.slice(0, 3).map((c) => reasonFor(c, a));
}

export function reportOf(a: Analysis): DifficultyReport {
  const score = Math.round(a.score * 10) / 10;
  return {
    level: levelOf(score),
    score,
    features: a.features,
    perBar: a.barScores.map((x) => Math.round(x * 10) / 1000),
    reasons: reasonsOf(a),
    components: Object.fromEntries(COMPONENTS.map((c) => [c, Math.round(a.components[c] * 1000) / 1000])) as Record<Component, number>,
    flags: a.flags,
  };
}
