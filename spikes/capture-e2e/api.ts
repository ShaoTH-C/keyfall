import type { RunStats } from '../../src/web/worker/host.ts';
import type { FakeLog } from '../../tests/web/capture/fake-session.ts';

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface FakePlan {
  calibrateAt: number;
  band: Box | null;
  skipEvery: number;
  probes: Box[];
  probeEvery: number;
  hardwareAcceleration?: 'no-preference' | 'prefer-hardware' | 'prefer-software';
}

export interface SessionPlan {
  ignoreFirst: number;
  skipBlackStart?: boolean | 'log';
}

export interface WorkerReport {
  type: 'worker-report';
  log: FakeLog | null;
  host: RunStats | null;
}

export interface CollectedNote {
  pitch: number;
  onset: number;
  offset: number;
  hand: 'L' | 'R' | null;
}

export interface Collected {
  counts: Record<string, number>;
  phases: { phase: string; message?: string; at: number }[];
  live: { at: number; phase: string; frames: number }[];
  calibrations: { frameWidth: number; frameHeight: number; source: string; keys: number; lowest: number; preview: { width: number; height: number; bytes: number } | null; at: number }[];
  progress: { n: number; first: { done: number; total: number } | null; last: { done: number; total: number } | null; monotonic: boolean; at: number[] };
  sources: unknown[];
  vision: {
    frames: number;
    uniqueFrames: number;
    seconds: number;
    medianFps: number;
    speed: number;
    colorScheme: string;
    notes: CollectedNote[];
    warnings: string[];
  } | null;
  errors: { message: string; detail?: string }[];
  report: WorkerReport | null;
  wallMs: number;
  autoTimedOut?: boolean;
}

export interface CaptureStart {
  label: string;
  surface: string;
  settings: MediaTrackSettings;
  audio: MediaTrackSettings | null;
  pickMs: number;
  box: { width: number; height: number };
  screen: { width: number; height: number; dpr: number };
}

export interface CaptureResult extends Collected {
  captureStats: { delivered: number | null; discarded: number | null; total: number | null };
}

export interface KeyfallE2E {
  startCapture(opts: {
    plan?: FakePlan;
    sessionPlan?: SessionPlan;
    focus?: 'focus-captured-surface' | 'no-focus-change';
    audio?: boolean;
    size?: { width: number; height: number };
  }): Promise<CaptureStart>;
  stopCapture(opts: { via: 'message' | 'track' | 'auto'; timeoutMs: number }): Promise<CaptureResult>;
  runFile(opts: { url: string; name: string; plan?: FakePlan; maxSeconds?: number; timeoutMs: number }): Promise<Collected>;
}
