import type { Calibration, ColorCluster, DetectedNote, VisionResult } from '../contracts.ts';

export interface KeySeries {
  nKeys: number;
  n: number;
  times: Float64Array;
  // OKLab at (frame * nKeys + key) * 3
  lab: Float32Array;
  invalid: Uint8Array;
}

export interface BarRun {
  key: number;
  onset: number;
  offset: number;
  onsetSigma: number;
  offsetSigma: number;
  lab: [number, number, number];
  coverage: number;
  observations: number;
  junctionBefore: boolean;
  clippedStart: boolean;
  clippedEnd: boolean;
  dips?: { t: number; depth: number; obs: number }[];
}

export interface RollSummary {
  speed: number;
  speedVaries: boolean;
  direction: 1 | -1;
  // px above the hit line where glow washes out the hue
  guardBand: number;
  cleanZone: { y0: number; y1: number };
  bars: BarRun[];
  laneOccluded: Uint8Array;
}

export interface RollImage {
  nKeys: number;
  bins: number;
  t0: number;
  dt: number;
  // OKLab at (bin * nKeys + key) * 3
  lab: Float32Array;
  observed: Float32Array;
  // NaN where no frame was stored
  keyLab: Float32Array;
  laneOccluded: Uint8Array;
}

export interface NoteBuildInput {
  calibration: Calibration;
  keys: KeySeries;
  roll: RollSummary;
}

export type RollSegmenter = (input: NoteBuildInput & { image: RollImage }) => Promise<NoteBuildOutput>;

export interface NoteBuildOutput {
  notes: DetectedNote[];
  clusters: ColorCluster[];
  colorScheme: VisionResult['colorScheme'];
  warnings: string[];
}

export type BuildNotes = (input: NoteBuildInput) => NoteBuildOutput;

export interface LiveKeyTracker {
  update(lab: Float32Array, invalid: boolean): Uint8Array;
}
export type CreateLiveKeyTracker = (calibration: Calibration) => LiveKeyTracker;
