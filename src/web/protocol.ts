import type { ArrangeOptions, Calibration, ImportHints, LiveNote, LiveState, Loudness, NoteInput, RhythmResult, ScoreOptions, ScoreResult, SessionPhase, VisionConfig, VisionResult } from '../core/contracts.ts';
import type { Lang } from '../core/lang.ts';

export type SourceInfo =
  | { kind: 'capture'; label: string; surface: 'browser' | 'window' | 'monitor' | 'unknown'; audio?: boolean }
  | { kind: 'file'; name: string; size: number; duration: number | null; audio?: boolean }
  | { kind: 'score'; name: string; size: number; format: 'midi' | 'musicxml' }
  | { kind: 'audio'; name: string; size: number; duration: number | null };

export interface HandsModelUrls {
  modelUrl: string;
  wasmBase: string;
}

export interface TranskunModelUrls {
  modelUrl: string;
  headsUrl: string;
  buffersBase: string;
  wasmBase: string;
}

export type ToAnalysis =
  | {
      type: 'start-capture';
      readable: ReadableStream<VideoFrame>;
      audio?: ReadableStream<AudioData>;
      label: string;
      surface: 'browser' | 'window' | 'monitor' | 'unknown';
      config: Partial<VisionConfig>;
      audioModels?: TranskunModelUrls;
    }
  | { type: 'start-file'; file: File; config: Partial<VisionConfig>; audioModels?: TranskunModelUrls }
  | { type: 'start-audio'; file: File; models: TranskunModelUrls }
  | {
      type: 'start-notes';
      notes: NoteInput[];
      rhythm?: RhythmResult;
      pedal?: { on: number; off: number }[];
      hints: ImportHints;
      info: Extract<SourceInfo, { kind: 'score' }>;
    }
  | { type: 'set-calibration'; calibration: Calibration }
  | { type: 'stop' }
  | { type: 'score'; options: ScoreOptions; pitchShift?: number; arrange?: ArrangeOptions; hands?: HandsModelUrls; lang?: Lang }
  | { type: 'cancel' };

export type FromAnalysis =
  | { type: 'source'; info: SourceInfo }
  | { type: 'phase'; phase: SessionPhase | 'decoding' | 'analyzing' | 'transcribing' | 'scoring' | 'done'; message?: string }
  | { type: 'calibration'; calibration: Calibration; preview: { width: number; height: number; data: Uint8ClampedArray } | null }
  | { type: 'live'; state: LiveState }
  | { type: 'live-notes'; notes: LiveNote[]; t: number }
  | { type: 'progress'; done: number; total: number }
  | { type: 'vision'; result: VisionResult; loudness?: Loudness }
  | { type: 'notes'; notes: NoteInput[]; hints: ImportHints }
  | { type: 'score'; result: ScoreResult }
  | { type: 'frame'; bitmap: ImageBitmap; t: number }
  | { type: 'error'; message: string; detail?: string };

export interface RenderOptions {
  target: 'screen' | 'print';
  // percent
  scale?: number;
}

export type ToRender =
  | { type: 'render'; id: number; musicxml: string; options: RenderOptions }
  | { type: 'pdf'; id: number; musicxml: string; title: string };

export type FromRender =
  | { type: 'pages'; id: number; svgs: string[] }
  | { type: 'pdf'; id: number; bytes: Uint8Array }
  | { type: 'error'; id: number; message: string };
