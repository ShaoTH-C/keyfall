import { TPQ } from '../../contracts.ts';
import type { AssignPitch, ChordSymbol, QNote, RhythmResult, ScoreModel, ScoreOptions, StaffedNote, TimedNote } from '../../contracts.ts';
import { clefPath, ottavas } from './clef.ts';
import type { ClefNote, Sign } from './clef.ts';
import { DEFAULT_KEY_PARAMS, barCount, barOf, estimateKeys, signaturesOf } from './key.ts';
import type { BarGrid, KeyParams } from './key.ts';
import { DEFAULT_SPELL_PARAMS, spellNotes } from './spell.ts';
import type { LocalKey, SpellParams } from './spell.ts';
import { DEFAULT_STAFF_PARAMS, assignStaves } from './staff.ts';
import type { StaffParams, StaffSource } from './staff.ts';
import { diatonic, mod, pcOf, tonicOf, toSpelling } from './theory.ts';
import type { Mode, Pc } from './theory.ts';
import { DEFAULT_VOICE_PARAMS, assignVoices } from './voices.ts';
import type { VoiceParams } from './voices.ts';

export interface PitchParams {
  key: KeyParams;
  spell: SpellParams;
  staff: StaffParams;
  voice: VoiceParams;
}

export const DEFAULT_PITCH_PARAMS: PitchParams = {
  key: DEFAULT_KEY_PARAMS,
  spell: DEFAULT_SPELL_PARAMS,
  staff: DEFAULT_STAFF_PARAMS,
  voice: DEFAULT_VOICE_PARAMS,
};

export interface PitchDetails {
  model: ScoreModel;
  warnings: string[];
  staffSource: StaffSource;
  dropped: number[];
}

export interface StaffSplit {
  notes: StaffedNote[];
  source: StaffSource;
  warnings: string[];
}

export interface FinishExtras {
  colors?: Map<number, string>;
  harmony?: ChordSymbol[];
  detectChords?: (notes: StaffedNote[], key: { fifths: number; mode: Mode }) => ChordSymbol[];
}

export function barGrid(rhythm: Pick<RhythmResult, 'timeSignature' | 'pickupTicks' | 'measures'>, lastTick: number): BarGrid {
  const [num, den] = rhythm.timeSignature;
  const bar = Math.round((num * 4 * TPQ) / den);
  if (!(bar >= 1)) throw new Error(`bad time signature ${num}/${den}`);
  const pickup = Math.max(0, Math.round(rhythm.pickupTicks));
  const part = pickup % bar;
  const full = Math.max(1, rhythm.measures - Math.ceil(pickup / bar), Math.ceil(lastTick / bar));
  const starts = part ? [-pickup] : [];
  for (let t = part - pickup; t <= full * bar; t += bar) starts.push(t);
  return { starts };
}

function usable(rhythm: RhythmResult, warnings: string[]): TimedNote[] {
  const first = barGrid(rhythm, 0).starts[0];
  const early = rhythm.notes.filter((n) => n.start < first).length;
  if (early) warnings.push(`${early} notes start before the first bar; moved to its start`);
  const src = rhythm.notes.map((n) => ({ ...n, start: Math.max(n.start, first) })).filter((n) => n.end > n.start);
  if (src.length < rhythm.notes.length) warnings.push(`${rhythm.notes.length - src.length} notes without duration ignored`);
  return src;
}

export function lookbackTicks(rhythm: Pick<RhythmResult, 'tempos' | 'beatTicks'>): number {
  const beatTicks = rhythm.beatTicks > 0 ? rhythm.beatTicks : TPQ;
  const bpm = rhythm.tempos[0]?.bpm;
  if (!(bpm > 0)) return beatTicks;
  return Math.round(Math.min(2 * beatTicks, Math.max(beatTicks / 4, (0.4 * bpm * TPQ) / 60)));
}

export function splitStaves(rhythm: RhythmResult, opts: ScoreOptions, params: PitchParams = DEFAULT_PITCH_PARAMS, handPrior?: Float32Array): StaffSplit {
  const warnings: string[] = [];
  const src = usable(rhythm, warnings);
  const beatTicks = rhythm.beatTicks > 0 ? rhythm.beatTicks : TPQ;
  const prior = handPrior ? Float32Array.from(src, (n) => (n.id < handPrior.length ? handPrior[n.id] : 0.5)) : undefined;
  const st = assignStaves(src, { split: opts.handSplit, beatTicks, lookback: lookbackTicks(rhythm), handPrior: prior }, params.staff);
  warnings.push(...st.warnings);
  const notes = src.map((n, i): StaffedNote => {
    const s = st.staff[i];
    return { ...n, staff: opts.swapHands ? (s === 1 ? 2 : 1) : s };
  });
  return { notes, source: st.source, warnings };
}

export function finishPitch(
  staffed: StaffedNote[],
  rhythm: RhythmResult,
  opts: ScoreOptions,
  params: PitchParams = DEFAULT_PITCH_PARAMS,
  extras: FinishExtras = {},
): PitchDetails {
  const warnings: string[] = [];
  const first = barGrid(rhythm, 0).starts[0];
  const src = staffed.map((n) => ({ ...n, start: Math.max(n.start, first) })).filter((n) => n.end > n.start);
  const grid = barGrid(rhythm, src.reduce((m, n) => Math.max(m, n.end), 0));
  const beatTicks = rhythm.beatTicks > 0 ? rhythm.beatTicks : TPQ;

  const maxVoices = opts.maxVoicesPerStaff ?? 2;
  const voice = new Array<1 | 2>(src.length).fill(1);
  const end = src.map((n) => n.end);
  const keep = new Array<boolean>(src.length).fill(true);
  for (const s of [1, 2] as const) {
    const idx = src.map((_, i) => i).filter((i) => src[i].staff === s);
    const v = assignVoices(idx.map((i) => src[i]), maxVoices, TPQ, params.voice, (t) => barOf(grid, t), { melody: s === 2 ? 'bottom' : 'top' });
    idx.forEach((i, j) => {
      voice[i] = v.voice[j];
      end[i] = v.end[j];
      keep[i] = !v.dropped[j];
    });
  }
  const live = src.map((_, i) => i).filter((i) => keep[i]);
  const notes = live.map((i) => ({ src: src[i], pitch: src[i].pitch, start: src[i].start, end: end[i], staff: src[i].staff, voice: voice[i] }));

  const keys = estimateSignatures(notes, grid, opts, params, beatTicks);
  const pcs = spellWith(notes, grid, keys, beatTicks, params.spell);

  const q: QNote[] = notes.map((n, i) => {
    const color = extras.colors?.get(n.src.id);
    return {
      id: n.src.id,
      pitch: n.pitch,
      start: n.start,
      end: n.end,
      staff: n.staff,
      voice: n.voice,
      velocity: n.src.velocity,
      spelling: toSpelling(n.pitch, pcs[i]),
      ...(color ? { color } : {}),
      ...(n.src.fermata ? { fermata: n.src.fermata } : {}),
    };
  });
  q.sort((a, b) => a.start - b.start || a.staff - b.staff || a.voice - b.voice || a.pitch - b.pitch);

  const clefNotes: ClefNote[] = q.map((n) => ({ staff: n.staff, voice: n.voice, pitch: n.pitch, start: n.start, end: n.end, pos: diatonic(n.spelling) }));
  const path: Record<1 | 2, Sign[]> = { 1: clefPath(clefNotes, grid, 1), 2: clefPath(clefNotes, grid, 2) };
  const clefs: ScoreModel['clefs'] = [];
  for (const s of [1, 2] as const) {
    path[s].forEach((sign, b) => {
      if (b === 0 || sign !== path[s][b - 1]) clefs.push({ staff: s, tick: grid.starts[b], sign });
    });
    if (!path[s].length) clefs.push({ staff: s, tick: grid.starts[0], sign: s === 1 ? 'G' : 'F' });
  }
  clefs.sort((a, b) => a.tick - b.tick || a.staff - b.staff);

  const pickup = grid.starts[0] < 0 ? -grid.starts[0] : 0;
  const model: ScoreModel = {
    title: opts.title,
    timeSignature: rhythm.timeSignature,
    pickupTicks: pickup,
    measures: barCount(grid),
    tempos: rhythm.tempos.length ? rhythm.tempos : [{ tick: grid.starts[0], bpm: fallbackBpm(rhythm, beatTicks) }],
    keys: keys.map((k) => ({ tick: grid.starts[k.bar], fifths: k.fifths, mode: k.mode })),
    notes: q,
    clefs,
    ottavas: ottavas(clefNotes, grid, path),
  };
  if (opts.subtitle) model.subtitle = opts.subtitle;
  if (opts.composer) model.composer = opts.composer;
  if (opts.arranger) model.arranger = opts.arranger;
  if (opts.chordSymbols !== 'off') {
    const harmony = extras.harmony ?? extras.detectChords?.(live.map((i) => src[i]), { fifths: keys[0].fifths, mode: keys[0].mode });
    if (harmony?.length) model.harmony = harmony;
  }
  return { model, warnings, staffSource: 'hands', dropped: src.filter((_, i) => !keep[i]).map((n) => n.id) };
}

export function assignPitchDetailed(rhythm: RhythmResult, opts: ScoreOptions, params: PitchParams = DEFAULT_PITCH_PARAMS): PitchDetails {
  const split = splitStaves(rhythm, opts, params);
  const done = finishPitch(split.notes, rhythm, opts, params);
  return { ...done, warnings: [...split.warnings, ...done.warnings], staffSource: split.source };
}

export const assignPitch: AssignPitch = (rhythm, opts) => assignPitchDetailed(rhythm, opts).model;

function fallbackBpm(rhythm: RhythmResult, beatTicks: number): number {
  const b = rhythm.beats;
  if (b.length < 2) return 120;
  const ibi = [];
  for (let i = 1; i < b.length; i++) ibi.push(b[i] - b[i - 1]);
  ibi.sort((x, y) => x - y);
  const med = ibi[ibi.length >> 1];
  return med > 0 ? ((60 / med) * beatTicks) / TPQ : 120;
}

interface SigSegment {
  bar: number;
  fifths: number;
  mode: Mode;
}

interface KeyedNote {
  pitch: number;
  start: number;
  end: number;
  staff: 1 | 2;
  voice: 1 | 2;
}

// 5 accidentals beat 7 (B over Cb), for 6 against 6 the mode decides (F# major, Eb minor)
function estimateSignatures(notes: KeyedNote[], grid: BarGrid, opts: ScoreOptions, params: PitchParams, beatTicks: number): SigSegment[] {
  if (opts.keyFifths !== undefined) {
    const fifths = Math.max(-7, Math.min(7, Math.round(opts.keyFifths)));
    const coll = mod(fifths * 7, 12);
    const est = estimateKeys(notes, grid, TPQ, params.key, { coll, mode: opts.mode });
    return [{ bar: 0, fifths, mode: est[0]?.mode ?? opts.mode ?? 'major' }];
  }
  const est = estimateKeys(notes, grid, TPQ, params.key, { mode: opts.mode });
  if (!est.length) return [{ bar: 0, fifths: 0, mode: opts.mode ?? 'major' }];
  const segs: SigSegment[] = est.map((s) => ({ bar: s.startBar, fifths: signaturesOf(s.coll, s.mode)[0], mode: s.mode }));
  est.forEach((s, i) => {
    const cands = signaturesOf(s.coll, s.mode);
    if (cands.length < 2 || Math.abs(cands[0]) !== 6) return;
    const inSeg = notes.map((_, j) => j).filter((j) => {
      const b = barOf(grid, notes[j].start);
      return b >= s.startBar && b < s.endBar;
    });
    const doubles = cands.map((f) => {
      const trial = segs.map((x, k) => (k === i ? { ...x, fifths: f } : x));
      const pcs = spellWith(notes, grid, trial, beatTicks, params.spell);
      const tonic = pcOf(tonicOf(f, s.mode));
      return inSeg.filter((j) => {
        if (Math.abs(pcs[j].alter) !== 2) return false;
        const iv = mod(notes[j].pitch - tonic, 12);
        return !(s.mode === 'minor' && (iv === 9 || iv === 11));
      }).length;
    });
    if (doubles[0] >= Math.max(4, 0.05 * inSeg.length) && doubles[1] * 4 <= doubles[0]) segs[i].fifths = cands[1];
  });
  return segs;
}

function spellWith(notes: KeyedNote[], grid: BarGrid, segs: SigSegment[], beatTicks: number, p: SpellParams): Pc[] {
  const bars = barCount(grid);
  const barKey = new Array<LocalKey>(bars);
  segs.forEach((k, i) => {
    const to = i + 1 < segs.length ? segs[i + 1].bar : bars;
    for (let b = k.bar; b < to; b++) barKey[b] = { fifths: k.fifths, mode: k.mode, tonic: tonicOf(k.fifths, k.mode) };
  });
  return spellNotes(notes, { keyOf: (i) => barKey[barOf(grid, notes[i].start)], beatTicks, origin: 0 }, p);
}
