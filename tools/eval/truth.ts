import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Hand } from '../../src/core/contracts.ts';
import type { EvalNote } from './metrics.ts';

export const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
export const repoPath = (...p: string[]): string => path.join(repoRoot, ...p);

export interface TruthNote extends EvalNote {
  hand: Hand;
  velocity: number;
  // quarters from the first full bar, negative in a pickup
  beat: number;
  dur: number;
  name: string;
}

export interface PieceScore {
  tempo: number; // quarter-note BPM
  time: [number, number];
  key: string;
  fifths: number;
  mode: 'major' | 'minor';
  pickup: number; // quarters
  measures: number;
  humanizeMs: number;
  tempoDrift: number;
  legato: number;
}

export interface PieceTruth {
  score: PieceScore;
  notes: TruthNote[];
}

export interface VideoTruth {
  // in video seconds, lead-in included
  notes: TruthNote[];
  fps: number;
  leadIn: number;
  speed: number;
  colorMode: string;
  litKeys: string;
  lowest: number;
  highest: number;
  width: number;
  height: number;
  hitY: number;
  whiteWidth: number;
}

export interface CorpusCase {
  set: string;
  name: string;
  piece: string;
  style: string;
  video: string;
  truth: string;
  score: string;
  musicxml: string;
  audio?: Record<string, string>;
  av?: string;
}

export function parseFraction(s: string | number): number {
  if (typeof s === 'number') return s;
  const m = /^\s*(-?\d+(?:\.\d+)?)(?:\s*\/\s*(\d+))?\s*$/.exec(s);
  if (!m) throw new Error(`bad fraction "${s}"`);
  return m[2] ? Number(m[1]) / Number(m[2]) : Number(m[1]);
}

const readJson = (p: string) => JSON.parse(fs.readFileSync(p, 'utf8'));

interface RawNote {
  pitch: number;
  onset: number;
  offset: number;
  hand?: string;
  velocity?: number;
  beat?: string;
  dur?: string;
  name?: string;
}

function toTruthNote(n: RawNote): TruthNote {
  return {
    pitch: n.pitch,
    onset: n.onset,
    offset: n.offset,
    hand: n.hand === 'L' ? 'L' : 'R',
    velocity: n.velocity ?? 80,
    beat: n.beat === undefined ? NaN : parseFraction(n.beat),
    dur: n.dur === undefined ? NaN : parseFraction(n.dur),
    name: n.name ?? '',
  };
}

export function parsePiece(j: { score: Record<string, unknown>; notes: RawNote[] }): PieceTruth {
  const s = j.score;
  const [num, den] = String(s.time).split('/').map(Number);
  return {
    score: {
      tempo: Number(s.tempo),
      time: [num, den],
      key: String(s.key),
      fifths: Number(s.fifths),
      mode: /minor/i.test(String(s.key)) ? 'minor' : 'major',
      pickup: parseFraction(String(s.pickup_quarters ?? '0')),
      measures: Number(s.measures),
      humanizeMs: Number(s.humanize_ms ?? 0),
      tempoDrift: Number(s.tempo_drift ?? 0),
      legato: Number(s.legato ?? 1),
    },
    notes: j.notes.map(toTruthNote),
  };
}

export function loadPiece(file: string): PieceTruth {
  return parsePiece(readJson(file));
}

export function loadVideoTruth(file: string): VideoTruth {
  const j = readJson(file);
  const st = j.style ?? {};
  const g = j.geometry ?? {};
  return {
    notes: (j.notes as RawNote[]).map(toTruthNote),
    fps: Number(st.fps),
    leadIn: Number(st.lead_in ?? 0),
    speed: Number(st.speed),
    colorMode: String(st.color_mode ?? 'hand'),
    litKeys: String(st.lit_keys ?? 'full'),
    lowest: Number(st.lowest ?? 21),
    highest: Number(st.highest ?? 108),
    width: Number(g.width ?? st.width),
    height: Number(g.height ?? st.height),
    hitY: Number(g.hit_y),
    whiteWidth: Number(g.white_width),
  };
}

export const defaultCorpusDir = (): string => repoPath('tests', 'media', 'corpus');

export function resolveCorpusDir(dirOrSet: string): string {
  return fs.existsSync(path.join(dirOrSet, 'corpus.json')) ? dirOrSet : repoPath('tests', 'media', dirOrSet);
}

export function builtCorpusSets(): string[] {
  const media = repoPath('tests', 'media');
  if (!fs.existsSync(media)) return [];
  return fs
    .readdirSync(media)
    .filter((d) => /^corpus/.test(d) && fs.existsSync(path.join(media, d, 'corpus.json')))
    .sort();
}

export function loadCorpus(dir = defaultCorpusDir()): CorpusCase[] | null {
  const file = path.join(dir, 'corpus.json');
  if (!fs.existsSync(file)) return null;
  return (readJson(file) as Omit<CorpusCase, 'set'>[]).map((c) => ({
    ...c,
    set: path.basename(path.resolve(dir)),
    video: path.join(dir, c.video),
    truth: path.join(dir, c.truth),
    score: path.join(dir, c.score),
    musicxml: path.join(dir, c.musicxml),
    audio: c.audio && Object.fromEntries(Object.entries(c.audio).map(([v, f]) => [v, path.join(dir, f)])),
    av: c.av && path.join(dir, c.av),
  }));
}

const STEPS = 'CDEFGAB';
const ALTERS: Record<string, number> = { bb: -2, b: -1, '': 0, '#': 1, '##': 2 };

export function parseNoteName(name: string): { step: string; alter: number; octave: number } | null {
  const m = /^([A-G])(##|#|bb|b|)(-?\d+)$/.exec(name);
  if (!m || !STEPS.includes(m[1])) return null;
  return { step: m[1], alter: ALTERS[m[2]], octave: Number(m[3]) };
}
