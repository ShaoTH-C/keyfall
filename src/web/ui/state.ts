import type { Calibration, ImportHints, LiveNote, LiveState, NoteInput, ScoreResult, VisionResult } from '../../core/contracts.ts';
import type { FromAnalysis, SourceInfo } from '../protocol.ts';
import { isSimplified, NO_HISTORY, PLAIN, record } from './arrange.ts';
import type { ArrangeUi, History } from './arrange.ts';
import { NO_CORRECTIONS } from './corrections.ts';
import type { Corrections } from './corrections.ts';
import type { Phase } from './phase.ts';
import { defaultTitle } from './title.ts';

export type Preview = NonNullable<Extract<FromAnalysis, { type: 'calibration' }>['preview']>;

export type SourceKind = 'capture' | 'file' | 'demo' | 'score';

export interface Pages {
  musicxml: string;
  svgs: string[];
}

export interface RenderFailure {
  musicxml: string;
  message: string;
}

export interface AnalysisError {
  message: string;
  detail?: string;
}

export interface ScoreRequest {
  corrections: Corrections;
  arrange: ArrangeUi;
  title: string;
  base?: true;
}

export function baseKey(r: ScoreRequest): string {
  return JSON.stringify([r.title, r.corrections, r.arrange.transpose, r.arrange.chords]);
}

export interface Notice {
  text: string;
  detail?: string;
}

export interface ScoreFile {
  format: 'midi' | 'musicxml';
  trusted: boolean;
  base: Corrections;
}

export interface AppState {
  view: 'start' | 'analysis' | 'results';
  kind: SourceKind | null;
  source: SourceInfo | null;
  phase: Phase | null;
  phaseMessage: string | null;
  calibration: Calibration | null;
  octave: { lowest: number; keys: number } | null;
  preview: Preview | null;
  live: LiveState | null;
  liveNotes: { notes: LiveNote[]; t: number } | null;
  clustered: boolean;
  progress: { done: number; total: number } | null;
  stopping: boolean;
  captureEnded: boolean;
  vision: VisionResult | null;
  imported: { notes: NoteInput[]; hints: ImportHints } | null;
  scoreFile: ScoreFile | null;
  frame: { bitmap: ImageBitmap; t: number } | null;
  score: ScoreResult | null;
  base: { key: string; score: ScoreResult } | null;
  scoredWith: ScoreRequest;
  // oldest first, the worker answers in order
  pending: ScoreRequest[];
  error: AnalysisError | null;
  interrupted: AnalysisError | null;
  scoreError: AnalysisError | null;
  title: string;
  titleEdited: boolean;
  corrections: Corrections;
  arrange: ArrangeUi;
  history: History;
  diff: boolean;
  notice: Notice | null;
}

export const INITIAL: AppState = {
  view: 'start',
  kind: null,
  source: null,
  phase: null,
  phaseMessage: null,
  calibration: null,
  octave: null,
  preview: null,
  live: null,
  liveNotes: null,
  clustered: false,
  progress: null,
  stopping: false,
  captureEnded: false,
  vision: null,
  imported: null,
  scoreFile: null,
  frame: null,
  score: null,
  base: null,
  scoredWith: { corrections: NO_CORRECTIONS, arrange: PLAIN, title: '' },
  pending: [],
  error: null,
  interrupted: null,
  scoreError: null,
  title: '',
  titleEdited: false,
  corrections: NO_CORRECTIONS,
  arrange: PLAIN,
  history: NO_HISTORY,
  diff: false,
  notice: null,
};

export type Action =
  | { type: 'begin'; kind: SourceKind; title?: string; scoreFile?: ScoreFile }
  | { type: 'reset' }
  | { type: 'msg'; msg: FromAnalysis }
  | { type: 'stopping' }
  | { type: 'capture-ended' }
  | { type: 'title'; title: string }
  | { type: 'corrections'; corrections: Corrections }
  | { type: 'arrange'; arrange: ArrangeUi }
  | { type: 'undo' }
  | { type: 'redo' }
  | { type: 'request-score'; request: ScoreRequest }
  | { type: 'diff'; on: boolean }
  | { type: 'preview'; preview: Preview }
  | { type: 'octave'; lowest: number | null }
  | { type: 'notice'; notice: Notice | null };

function hasClusters(lit: Uint8Array): boolean {
  for (let i = 0; i < lit.length; i++) if (lit[i] > 1) return true;
  return false;
}

function fits(p: Preview, c: Calibration): boolean {
  return c.frameHeight > 0 && p.height > 0 && Math.abs(p.width / p.height - c.frameWidth / c.frameHeight) < 0.02;
}

function onMessage(s: AppState, m: FromAnalysis): AppState {
  switch (m.type) {
    case 'source': {
      const keep = s.titleEdited || (m.info.kind === 'score' && !!s.title);
      return { ...s, source: m.info, title: keep ? s.title : defaultTitle(m.info) };
    }
    case 'phase':
      return { ...s, phase: m.phase, phaseMessage: m.message ?? null };
    case 'calibration': {
      const preview = m.preview ?? (s.preview && fits(s.preview, m.calibration) ? s.preview : null);
      return { ...s, calibration: m.calibration, preview };
    }
    case 'live':
      return { ...s, live: m.state, clustered: s.clustered || hasClusters(m.state.lit) };
    case 'live-notes':
      return { ...s, liveNotes: { notes: m.notes, t: m.t } };
    case 'progress':
      return { ...s, progress: { done: m.done, total: m.total } };
    case 'vision': {
      const shift = octaveShift(s.octave, m.result.calibration);
      const corrections = shift ? { ...s.corrections, pitchShift: shift } : s.corrections;
      return { ...s, vision: m.result, corrections, scoredWith: { ...s.scoredWith, corrections }, view: 'results', stopping: false, pending: [], scoreError: null, error: null, interrupted: s.error };
    }
    case 'notes':
      return { ...s, imported: { notes: m.notes, hints: m.hints }, view: 'results', stopping: false, pending: [], scoreError: null, error: null };
    case 'frame':
      return { ...s, frame: { bitmap: m.bitmap, t: m.t } };
    case 'score': {
      const [req = { corrections: s.corrections, arrange: s.arrange, title: s.title }, ...pending] = s.pending;
      if (req.base) return { ...s, base: { key: baseKey(req), score: m.result }, pending };
      const base = isSimplified(req.arrange) ? s.base : { key: baseKey(req), score: m.result };
      return { ...s, score: m.result, base, scoredWith: req, pending, scoreError: null };
    }
    case 'error': {
      // a failed request gets a "score:" error, a crashed worker answers none
      const pending = m.message.startsWith('score:') ? s.pending.slice(1) : [];
      if (s.vision || s.imported) return { ...s, pending, scoreError: { message: m.message, detail: m.detail } };
      return { ...s, error: { message: m.message, detail: m.detail }, stopping: false };
    }
  }
}

export function reduce(s: AppState, a: Action): AppState {
  switch (a.type) {
    case 'begin': {
      const base = a.scoreFile?.base ?? NO_CORRECTIONS;
      const view = a.kind === 'score' ? 'results' : 'analysis';
      const title = a.title ?? '';
      return { ...INITIAL, view, kind: a.kind, title, scoreFile: a.scoreFile ?? null, corrections: base, scoredWith: { corrections: base, arrange: PLAIN, title } };
    }
    case 'reset':
      return INITIAL;
    case 'msg':
      return onMessage(s, a.msg);
    case 'stopping':
      return { ...s, stopping: true };
    case 'capture-ended':
      return { ...s, captureEnded: true };
    case 'title':
      return { ...s, title: a.title, titleEdited: true };
    case 'corrections':
      return { ...s, corrections: a.corrections };
    case 'arrange':
      return { ...s, arrange: a.arrange, history: record(s.history, s.arrange) };
    case 'undo': {
      const prev = s.history.past.at(-1);
      if (!prev) return s;
      return { ...s, arrange: prev, history: { past: s.history.past.slice(0, -1), future: [s.arrange, ...s.history.future] } };
    }
    case 'redo': {
      const [next, ...future] = s.history.future;
      if (!next) return s;
      return { ...s, arrange: next, history: { past: [...s.history.past, s.arrange], future } };
    }
    case 'request-score':
      return { ...s, pending: [...s.pending, a.request], scoreError: null };
    case 'diff':
      return { ...s, diff: a.on };
    case 'preview':
      return { ...s, preview: a.preview };
    case 'octave':
      if (a.lowest === null) return { ...s, octave: null };
      return s.calibration ? { ...s, octave: { lowest: a.lowest, keys: s.calibration.keys.length } } : s;
    case 'notice':
      return { ...s, notice: a.notice };
  }
}

export function octaveShift(octave: AppState['octave'], cal: Calibration): number {
  return octave && octave.keys === cal.keys.length ? octave.lowest - cal.lowest : 0;
}

type ShownInput = Pick<AppState, 'score' | 'pending'> & Partial<Pick<AppState, 'diff' | 'base' | 'scoredWith'>>;

export function shownXml(s: ShownInput): string | null {
  const score = s.score;
  if (!score) return null;
  const req = s.scoredWith;
  if (!s.diff || !req || !isSimplified(req.arrange)) return score.musicxml;
  const key = baseKey(req);
  if (s.base?.key === key) return s.base.score.musicxml;
  if (s.pending.some((p) => p.base && baseKey(p) === key)) return null;
  return score.arrangement?.diffMusicxml || score.musicxml;
}

export function scoreStatus(s: ShownInput, pages: Pages | null, failure: RenderFailure | null): { busy: boolean; renderFailed: string | null } {
  const xml = shownXml(s);
  const renderFailed = failure && xml !== null && failure.musicxml === xml ? failure.message : null;
  const stale = !!pages && xml !== null && pages.musicxml !== xml && !renderFailed;
  const waiting = s.pending.some((p) => !p.base || !!s.diff);
  return { busy: waiting || stale, renderFailed };
}

export function originalScore(s: Pick<AppState, 'base' | 'scoredWith'>): ScoreResult | null {
  if (!isSimplified(s.scoredWith.arrange) || s.base?.key !== baseKey(s.scoredWith)) return null;
  return s.base.score;
}

export function noteCount(s: Pick<AppState, 'vision' | 'imported'>): number {
  return s.vision?.notes.length ?? s.imported?.notes.length ?? 0;
}

export function tempoAssumed(s: Pick<AppState, 'scoreFile' | 'imported'>): boolean {
  return !!s.scoreFile?.trusted && !!s.imported?.hints.tempoAssumed;
}

export function assumedTempo(s: Pick<AppState, 'scoreFile' | 'imported' | 'scoredWith'>): number | null {
  return tempoAssumed(s) && !s.scoredWith.corrections.tempoBpm ? (s.imported?.hints.tempoBpm ?? null) : null;
}
