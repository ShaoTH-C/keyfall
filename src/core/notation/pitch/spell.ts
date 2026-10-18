import {
  MORPH_INT,
  accidentalCost,
  alterFor,
  diatonicSpelling,
  lof,
  mod,
  pcOf,
  samePc,
  spellAbove,
  spellFromTonic,
  spellingsOf,
} from './theory.ts';
import type { Mode, Pc } from './theory.ts';

const INIT_MORPH = [0, 1, 1, 2, 2, 3, 4, 4, 5, 5, 6, 6];
// ps13 counts letters from A, Pc.step from C
const MORPH_TO_STEP = [5, 6, 0, 1, 2, 3, 4];

// Meredith 2006, K_pre and K_post as in partitura, input sorted by onset, then pitch
export function ps13s1(pitches: number[], kPre = 10, kPost = 40): Pc[] {
  const n = pitches.length;
  if (!n) return [];
  const chroma = pitches.map((p) => mod(p - 21, 12));
  const h = new Int32Array(12);
  for (let i = 0; i < Math.min(n, kPost); i++) h[chroma[i]]++;
  const c0 = chroma[0];
  const m0 = INIT_MORPH[c0];
  const tonicMorph = Array.from({ length: 12 }, (_, ct) => mod(m0 - MORPH_INT[mod(c0 - ct, 12)], 7));
  const out = new Array<Pc>(n);
  const st = new Float64Array(7);
  for (let j = 0; j < n; j++) {
    if (j > 0) {
      if (j + kPost <= n) h[chroma[j + kPost - 1]]++;
      if (j - kPre > 0) h[chroma[j - kPre - 1]]--;
    }
    st.fill(0);
    for (let ct = 0; ct < 12; ct++) if (h[ct]) st[mod(MORPH_INT[mod(chroma[j] - ct, 12)] + tonicMorph[ct], 7)] += h[ct];
    let morph = 0;
    for (let m = 1; m < 7; m++) if (st[m] > st[morph]) morph = m;
    const step = MORPH_TO_STEP[morph];
    out[j] = { step, alter: alterFor(step, mod(pitches[j], 12)) };
  }
  return out;
}

export interface SpellNote {
  pitch: number;
  start: number;
  end: number;
  staff: 1 | 2;
  voice: 1 | 2;
}

export interface LocalKey {
  fifths: number;
  mode: Mode;
  tonic: Pc;
}

export interface SpellParams {
  chord: number;
  chordDim7: number;
  resolveUp: number;
  resolveDown: number;
  passing: number;
  leadingTone: number;
  raisedSixth: number;
  ps13: number;
  tonicDefault: number;
  accidental: number;
  doubleRich: number;
  doublePoor: number;
  minChordFit: number;
}

// Weights follow each cue's precision on 160 Bach chorales and 12 piano scores
export const DEFAULT_SPELL_PARAMS: SpellParams = {
  chord: 1.5,
  chordDim7: 0.5,
  resolveUp: 4,
  resolveDown: 1.5,
  passing: 1,
  leadingTone: 2,
  raisedSixth: 2,
  ps13: 2.5,
  tonicDefault: 0.5,
  accidental: 0.2,
  doubleRich: 2,
  doublePoor: 6,
  minChordFit: 0.8,
};

interface Template {
  iv: number[];
  steps: number[];
}

const TEMPLATES: Template[] = [
  { iv: [0, 4, 7], steps: [0, 2, 4] },
  { iv: [0, 3, 7], steps: [0, 2, 4] },
  { iv: [0, 3, 6], steps: [0, 2, 4] },
  { iv: [0, 4, 8], steps: [0, 2, 4] },
  { iv: [0, 4, 7, 10], steps: [0, 2, 4, 6] },
  { iv: [0, 4, 7, 11], steps: [0, 2, 4, 6] },
  { iv: [0, 3, 7, 10], steps: [0, 2, 4, 6] },
  { iv: [0, 3, 6, 10], steps: [0, 2, 4, 6] },
  { iv: [0, 3, 6, 9], steps: [0, 2, 4, 6] },
];
const DIM7 = 8;

interface ChordFit {
  root: number;
  tpl: Template;
  dim7: boolean;
}

function fitChord(mass: Float64Array, minFit: number): ChordFit | null {
  let total = 0;
  for (let pc = 0; pc < 12; pc++) total += mass[pc];
  if (total <= 0) return null;
  let best: ChordFit | null = null;
  let bestScore = -Infinity;
  for (let ti = 0; ti < TEMPLATES.length; ti++) {
    const tpl = TEMPLATES[ti];
    for (let r = 0; r < 12; r++) {
      if (!mass[r] || !mass[mod(r + tpl.iv[1], 12)]) continue;
      let ex = 0;
      for (const iv of tpl.iv) ex += mass[mod(r + iv, 12)];
      const score = ex / total - 0.02 * tpl.iv.length;
      if (score > bestScore) {
        bestScore = score;
        best = { root: r, tpl, dim7: ti === DIM7 };
      }
    }
  }
  return best && bestScore + 0.02 * best.tpl.iv.length >= minFit ? best : null;
}

function spellRoot(pc: number, key: LocalKey): Pc {
  return diatonicSpelling(pc, key.fifths) ?? spellFromTonic(pc, key.tonic);
}

// Any note of a diminished seventh can be its root
function dim7Root(fit: ChordFit, key: LocalKey): Pc {
  let best: Pc = spellRoot(fit.root, key);
  let bestCost = Infinity;
  for (const iv of fit.tpl.iv) {
    const r = mod(fit.root + iv, 12);
    for (const cand of spellingsOf(r)) {
      if (Math.abs(cand.alter) > 1) continue;
      let cost = diatonicSpelling(mod(r + 1, 12), key.fifths) ? 0 : 0.5;
      for (let i = 0; i < 4; i++) cost += accidentalCost(spellAbove(cand, fit.tpl.steps[i], mod(r + fit.tpl.iv[i], 12)), key.fifths);
      if (cost < bestCost) {
        bestCost = cost;
        best = cand;
      }
    }
  }
  return best;
}

function chordToneSpelling(fit: ChordFit, pc: number, key: LocalKey): Pc | null {
  if (!fit.tpl.iv.some((iv) => mod(fit.root + iv, 12) === pc)) return null;
  const root = fit.dim7 ? dim7Root(fit, key) : spellRoot(fit.root, key);
  const rootPc = pcOf(root);
  const k = fit.tpl.iv.findIndex((iv) => mod(rootPc + iv, 12) === pc);
  return spellAbove(root, fit.tpl.steps[k], pc);
}

export interface SpellContext {
  keyOf: (i: number) => LocalKey;
  beatTicks: number;
  origin: number;
  explain?: (i: number, cands: Pc[], score: number[], votes: string[]) => void;
}

export function spellNotes(notes: SpellNote[], ctx: SpellContext, p: SpellParams = DEFAULT_SPELL_PARAMS): Pc[] {
  const n = notes.length;
  const order = notes.map((_, i) => i).sort((a, b) => notes[a].start - notes[b].start || notes[a].pitch - notes[b].pitch);
  const base = new Array<Pc>(n);
  const ps = ps13s1(order.map((i) => notes[i].pitch));
  order.forEach((i, j) => (base[i] = ps[j]));

  const out = new Array<Pc>(n);
  const chromatic: number[] = [];
  for (let i = 0; i < n; i++) {
    const d = diatonicSpelling(mod(notes[i].pitch, 12), ctx.keyOf(i).fifths);
    if (d) out[i] = d;
    else chromatic.push(i);
  }
  if (chromatic.length) {
    const lines = voiceLines(notes, order);
    const beatOf = (t: number) => Math.floor((t - ctx.origin) / ctx.beatTicks);
    let maxDur = 0;
    for (const q of notes) maxDur = Math.max(maxDur, q.end - q.start);
    const window = (t0: number, t1: number) => {
      const m = new Float64Array(12);
      let lo = 0;
      let hi = n;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (notes[order[mid]].start < t1) lo = mid + 1;
        else hi = mid;
      }
      for (let k = lo - 1; k >= 0 && notes[order[k]].start > t0 - maxDur; k--) {
        const q = notes[order[k]];
        const ov = Math.min(q.end, t1) - Math.max(q.start, t0);
        if (ov > 0) m[mod(q.pitch, 12)] += ov;
      }
      return m;
    };
    // Later notes first, a chromatic note resolving to another one needs its spelling
    chromatic.sort((a, b) => notes[b].start - notes[a].start || notes[a].pitch - notes[b].pitch);
    for (const i of chromatic) {
      const q = notes[i];
      const key = ctx.keyOf(i);
      const pc = mod(q.pitch, 12);
      const cands = spellingsOf(pc);
      const score = new Array<number>(cands.length).fill(0);
      const votes: string[] = [];
      const vote = (s: Pc | null, w: number, why = '') => {
        if (!s) return;
        const k = cands.findIndex((c) => samePc(c, s));
        if (k >= 0) score[k] += w;
        if (ctx.explain) votes.push(`${why}:${s.step}${s.alter}`);
      };
      const b0 = ctx.origin + beatOf(q.start) * ctx.beatTicks;
      const fit = fitChord(window(q.start, q.start + 1), p.minChordFit) ?? fitChord(window(b0, b0 + ctx.beatTicks), p.minChordFit);
      if (fit) vote(chordToneSpelling(fit, pc, key), fit.dim7 ? p.chordDim7 : p.chord, 'chord');
      const next = lines.near(i, 1);
      if (next !== null) {
        const d = notes[next].pitch - q.pitch;
        const prev = lines.near(i, -1);
        const pass = prev !== null && q.pitch - notes[prev].pitch === d ? p.passing : 0;
        const ts = out[next] ?? base[next];
        if (d === 1) vote(spellAbove(ts, -1, pc), p.resolveUp + pass, 'up');
        else if (d === -1) vote(spellAbove(ts, 1, pc), p.resolveDown + pass, 'down');
      }
      if (key.mode === 'minor') {
        const iv = mod(pc - pcOf(key.tonic), 12);
        if (iv === 11) vote(spellAbove(key.tonic, 6, pc), p.leadingTone, 'lt');
        if (iv === 9) vote(spellAbove(key.tonic, 5, pc), p.raisedSixth, 'r6');
      }
      vote(base[i], p.ps13, 'ps13');
      vote(spellFromTonic(pc, key.tonic), p.tonicDefault, 'tonic');
      let best = 0;
      for (let k = 0; k < cands.length; k++) {
        const c = cands[k];
        score[k] -= p.accidental * accidentalCost(c, key.fifths);
        if (Math.abs(c.alter) === 2) score[k] -= Math.abs(key.fifths) >= 5 ? p.doubleRich : p.doublePoor;
        score[k] -= 0.01 * Math.abs(lof(c) - lof(key.tonic));
        if (score[k] > score[best]) best = k;
      }
      ctx.explain?.(i, cands, score, votes);
      out[i] = cands[best];
    }
    unify(notes, out, (i) => `${notes[i].start}|${mod(notes[i].pitch, 12)}`);
    unify(notes, out, (i) => `${notes[i].staff}|${beatOf(notes[i].start)}|${mod(notes[i].pitch, 12)}`);
    const inKey = (i: number) => `${ctx.keyOf(i).fifths}|${ctx.keyOf(i).mode}|${mod(notes[i].pitch, 12)}`;
    const doubled = new Set<string>();
    for (let i = 0; i < n; i++) if (Math.abs(out[i].alter) === 2) doubled.add(inKey(i));
    unify(notes, out, (i) => (doubled.has(inKey(i)) ? inKey(i) : `#${i}`), (s) => (Math.abs(s.alter) === 2 ? 0.5 : 1));
  }
  return out;
}

function unify(notes: SpellNote[], out: Pc[], keyOf: (i: number) => string, weight: (s: Pc) => number = () => 1): void {
  const groups = new Map<string, number[]>();
  for (let i = 0; i < notes.length; i++) {
    const k = keyOf(i);
    const g = groups.get(k);
    if (g) g.push(i);
    else groups.set(k, [i]);
  }
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    const counts = new Map<string, { s: Pc; c: number; first: number }>();
    for (const i of g) {
      const k = `${out[i].step}${out[i].alter}`;
      const e = counts.get(k);
      if (e) e.c += weight(out[i]);
      else counts.set(k, { s: out[i], c: weight(out[i]), first: notes[i].start });
    }
    if (counts.size < 2) continue;
    let win: { s: Pc; c: number; first: number } | null = null;
    for (const e of counts.values()) if (!win || e.c > win.c || (e.c === win.c && e.first < win.first)) win = e;
    for (const i of g) out[i] = (win as { s: Pc }).s;
  }
}

function voiceLines(notes: SpellNote[], order: number[]) {
  const byLine = new Map<string, number[]>();
  for (const i of order) {
    const k = `${notes[i].staff}|${notes[i].voice}`;
    const a = byLine.get(k);
    if (a) a.push(i);
    else byLine.set(k, [i]);
  }
  const pos = new Map<number, { line: number[]; at: number }>();
  for (const line of byLine.values()) line.forEach((i, at) => pos.set(i, { line, at }));
  return {
    near(i: number, dir: 1 | -1): number | null {
      const e = pos.get(i);
      if (!e) return null;
      const { line } = e;
      const pitch = notes[i].pitch;
      let j = e.at + dir;
      let t0 = notes[i].start;
      for (let hops = 0; hops < 8; hops++) {
        while (j >= 0 && j < line.length && notes[line[j]].start === t0) j += dir;
        if (j < 0 || j >= line.length) return null;
        const t1 = notes[line[j]].start;
        let best: number | null = null;
        for (let k = j; k >= 0 && k < line.length && notes[line[k]].start === t1; k += dir) {
          if (best === null || Math.abs(notes[line[k]].pitch - pitch) < Math.abs(notes[best].pitch - pitch)) best = line[k];
        }
        if (best !== null && notes[best].pitch !== pitch) return best;
        t0 = t1;
      }
      return null;
    },
  };
}
