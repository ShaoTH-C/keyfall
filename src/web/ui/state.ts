import type { Calibration, ImportHints, LiveState, NoteInput, ScoreResult, VisionResult } from '../../core/contracts.ts';
import type { FromAnalysis, SourceInfo } from '../protocol.ts';
import { NO_CORRECTIONS } from './corrections.ts';
import type { Corrections } from './corrections.ts';
import type { Phase } from './phase.ts';
import { defaultTitle } from './title.ts';

export type Preview = NonNullable<Extract<FromAnalysis, { type: 'calibration' }>['preview']>;

export type SourceKind = 'capture' | 'file' | 'demo';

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

export interface AppState {
  view: 'start' | 'analysis' | 'results';
  kind: SourceKind | null;
  source: SourceInfo | null;
  phase: Phase | null;
  phaseMessage: string | null;
  calibration: Calibration | null;
  preview: Preview | null;
  live: LiveState | null;
  clustered: boolean;
  progress: { done: number; total: number } | null;
  stopping: boolean;
  captureEnded: boolean;
  vision: VisionResult | null;
  imported: { notes: NoteInput[]; hints: ImportHints } | null;
  frame: { bitmap: ImageBitmap; t: number } | null;
  score: ScoreResult | null;
  scoredWith: Corrections;
  pending: Corrections[];
  error: AnalysisError | null;
  interrupted: AnalysisError | null;
  scoreError: AnalysisError | null;
  title: string;
  titleEdited: boolean;
  corrections: Corrections;
  notice: string | null;
}

export const INITIAL: AppState = {
  view: 'start',
  kind: null,
  source: null,
  phase: null,
  phaseMessage: null,
  calibration: null,
  preview: null,
  live: null,
  clustered: false,
  progress: null,
  stopping: false,
  captureEnded: false,
  vision: null,
  imported: null,
  frame: null,
  score: null,
  scoredWith: NO_CORRECTIONS,
  pending: [],
  error: null,
  interrupted: null,
  scoreError: null,
  title: '',
  titleEdited: false,
  corrections: NO_CORRECTIONS,
  notice: null,
};

export type Action =
  | { type: 'begin'; kind: SourceKind; title?: string }
  | { type: 'reset' }
  | { type: 'msg'; msg: FromAnalysis }
  | { type: 'stopping' }
  | { type: 'capture-ended' }
  | { type: 'title'; title: string }
  | { type: 'corrections'; corrections: Corrections }
  | { type: 'request-score'; corrections: Corrections }
  | { type: 'preview'; preview: Preview }
  | { type: 'notice'; notice: string | null };

function hasClusters(lit: Uint8Array): boolean {
  for (let i = 0; i < lit.length; i++) if (lit[i] > 1) return true;
  return false;
}

function fits(p: Preview, c: Calibration): boolean {
  return c.frameHeight > 0 && p.height > 0 && Math.abs(p.width / p.height - c.frameWidth / c.frameHeight) < 0.02;
}

function onMessage(s: AppState, m: FromAnalysis): AppState {
  switch (m.type) {
    case 'source':
      return { ...s, source: m.info, title: s.titleEdited ? s.title : defaultTitle(m.info) };
    case 'phase':
      return { ...s, phase: m.phase, phaseMessage: m.message ?? null };
    case 'calibration': {
      const preview = m.preview ?? (s.preview && fits(s.preview, m.calibration) ? s.preview : null);
      return { ...s, calibration: m.calibration, preview };
    }
    case 'live':
      return { ...s, live: m.state, clustered: s.clustered || hasClusters(m.state.lit) };
    case 'progress':
      return { ...s, progress: { done: m.done, total: m.total } };
    case 'vision':
      return { ...s, vision: m.result, view: 'results', stopping: false, pending: [], scoreError: null, error: null, interrupted: s.error };
    case 'notes':
      return { ...s, imported: { notes: m.notes, hints: m.hints }, view: 'results', stopping: false, pending: [], scoreError: null, error: null };
    case 'frame':
      return { ...s, frame: { bitmap: m.bitmap, t: m.t } };
    case 'score': {
      const [scoredWith = s.corrections, ...pending] = s.pending;
      return { ...s, score: m.result, scoredWith, pending, scoreError: null };
    }
    case 'error': {
      if (s.vision) return { ...s, pending: [], scoreError: { message: m.message, detail: m.detail } };
      return { ...s, error: { message: m.message, detail: m.detail }, stopping: false };
    }
  }
}

export function reduce(s: AppState, a: Action): AppState {
  switch (a.type) {
    case 'begin':
      return { ...INITIAL, view: 'analysis', kind: a.kind, title: a.title ?? '' };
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
    case 'request-score':
      return { ...s, pending: [...s.pending, a.corrections], scoreError: null };
    case 'preview':
      return { ...s, preview: a.preview };
    case 'notice':
      return { ...s, notice: a.notice };
  }
}

export function scoreStatus(s: Pick<AppState, 'score' | 'pending'>, pages: Pages | null, failure: RenderFailure | null): { busy: boolean; renderFailed: string | null } {
  const score = s.score;
  const renderFailed = failure && score && failure.musicxml === score.musicxml ? failure.message : null;
  const stale = !!pages && !!score && pages.musicxml !== score.musicxml && !renderFailed;
  return { busy: s.pending.length > 0 || stale, renderFailed };
}
