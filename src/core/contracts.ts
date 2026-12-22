export type { FrameView, Plane, PixelFormat, Rect, RgbaImage } from './frame.ts';
export type { Calibration, KeyGeom, DetectOptions, DetectResult } from './vision/keyboard.ts';
import type { Calibration } from './vision/keyboard.ts';
import type { FrameView, Rect } from './frame.ts';
import type { RollSegmenter } from './vision/types.ts';
export type { RollImage, RollSegmenter } from './vision/types.ts';

export type Hand = 'L' | 'R';

export interface VisionConfig {
  calibrationFrames: number;
  calibrationSeconds: number;
  learnSeconds: number;
  maxSeconds: number;
  playbackRate: number;
  lowestKey?: number;
  calibration?: Calibration;
  source?: 'capture' | 'file';
  segmenter?: RollSegmenter;
  learned?: { modelUrl: string; wasmBase: string };
}

export const DEFAULT_VISION_CONFIG: VisionConfig = {
  calibrationFrames: 15,
  calibrationSeconds: 3,
  learnSeconds: 8,
  maxSeconds: 1800,
  playbackRate: 1,
};

export type SessionPhase =
  | 'calibrating'
  | 'learning'
  | 'tracking'
  | 'paused'
  | 'away'
  | 'ended';

export interface LiveState {
  phase: SessionPhase;
  t: number;
  // seconds, pauses taken out
  videoTime: number;
  // per key: 0 off, else 1 + colour cluster
  lit: Uint8Array;
  frames: number;
  fps: number;
  // px/s, 0 until known
  speed: number;
  calibration: Calibration | null;
  recalibrated: boolean;
  warnings: string[];
}

export interface LiveNote {
  key: number;
  onset: number;
  offset: number;
  hand: Hand | null;
  cluster: number;
  confidence: number;
}

export type NoteFlag =
  | 'restrike'
  | 'onset-from-keys'
  | 'offset-from-keys'
  | 'clipped-start'
  | 'clipped-end'
  | 'short-clamp'
  | 'low-coverage'
  | 'audio-split';

export interface DetectedNote {
  pitch: number;
  onset: number;
  offset: number;
  onsetSigma: number;
  offsetSigma: number;
  hand: Hand | null;
  handConfidence: number;
  cluster: number;
  confidence: number;
  velocity: number | null;
  evidence: { bar: boolean; keys: boolean; audio: boolean };
  flags: NoteFlag[];
}

export interface ColorCluster {
  id: number;
  lab: [number, number, number];
  rgb: [number, number, number];
  count: number;
  meanPitch: number;
  hand: Hand | null;
}

export interface VisionResult {
  notes: DetectedNote[];
  clusters: ColorCluster[];
  colorScheme: 'hands' | 'single' | 'tracks' | 'pitch';
  speed: number;
  speedVaries: boolean;
  direction: 1 | -1; // 1 = toward the keyboard
  timeline: {
    frames: number;
    uniqueFrames: number;
    seconds: number;
    pausedSeconds: number;
    seeks: number;
    awaySeconds: number;
    medianFps: number;
  };
  calibration: Calibration;
  warnings: string[];
  audio?: AudioCheck;
}

export interface AnalysisSession {
  readonly config: VisionConfig;
  wants(t: number): boolean;
  wantedRect(frameWidth: number, frameHeight: number): Rect | null;
  push(view: FrameView, t: number): LiveState;
  calibration(): Calibration | null;
  memoryBytes(): number;
  finish(opts?: { pitchShift?: number }): VisionResult;
  finishAsync(opts?: { pitchShift?: number }): Promise<VisionResult>;
  liveNotes?(): LiveNote[] | null;
}

export interface NoteInput {
  pitch: number;
  onset: number;
  offset: number;
  velocity?: number | null;
  hand?: Hand | null;
  onsetSigma?: number;
  confidence?: number;
}

export interface ScoreOptions {
  title: string;
  subtitle?: string;
  composer?: string;
  arranger?: string;
  tempoScale?: 0.5 | 1 | 2;
  timeSignature?: [number, number];
  downbeatShift?: number;
  pickupQuarters?: number;
  keyFifths?: number; // -7..7
  mode?: 'major' | 'minor';
  grid?: 8 | 16 | 32;
  triplets?: 'auto' | 'on' | 'off';
  handSplit?: 'auto' | number;
  swapHands?: boolean;
  maxVoicesPerStaff?: 1 | 2;
  chordSymbols?: 'auto' | 'off';
  dynamics?: 'auto' | 'off';
  marks?: 'auto' | 'off';
  // only for scores that came with their own grid
  tempoBpm?: number;
}

// ticks per quarter note
export const TPQ = 960;

export type Regime = 'quantised' | 'performance';

// ticks from the first full bar, the pickup is negative
export interface TimedNote {
  id: number; // index into the input array
  pitch: number;
  start: number;
  end: number;
  hand: Hand | null;
  velocity: number;
  srcOnset: number;
  srcOffset: number;
  fermata?: { seconds: number };
}

export interface RhythmResult {
  halfValues?: boolean;
  regime: Regime;
  beats: number[];
  beatTicks: number;
  timeSignature: [number, number];
  pickupTicks: number;
  // quarter-note bpm
  tempos: { tick: number; bpm: number }[];
  notes: TimedNote[];
  quantizeErrorMs: number;
  // counts the pickup bar
  measures: number;
  alternatives: { tempoScale: 0.5 | 1 | 2; timeSignature: [number, number]; score: number }[];
  warnings: string[];
}

export interface Spelling {
  step: 'C' | 'D' | 'E' | 'F' | 'G' | 'A' | 'B';
  alter: -2 | -1 | 0 | 1 | 2;
  octave: number;
}

export interface QNote {
  id: number;
  pitch: number;
  start: number;
  end: number;
  staff: 1 | 2;
  voice: 1 | 2; // MusicXML voice is voice + 4 on staff 2
  velocity: number;
  spelling: Spelling;
  color?: string;
  fermata?: { seconds: number };
  // written as a grace note but keeps the sounding ticks
  grace?: true;
}

export type ChordKind =
  | 'major'
  | 'minor'
  | 'augmented'
  | 'diminished'
  | 'dominant'
  | 'major-seventh'
  | 'minor-seventh'
  | 'diminished-seventh'
  | 'half-diminished'
  | 'major-sixth'
  | 'minor-sixth'
  | 'dominant-ninth'
  | 'major-ninth'
  | 'minor-ninth'
  | 'suspended-second'
  | 'suspended-fourth'
  | 'power';

export interface ChordSymbol {
  tick: number;
  root: { step: Spelling['step']; alter: -1 | 0 | 1 };
  kind: ChordKind;
  bass?: { step: Spelling['step']; alter: -1 | 0 | 1 };
  confidence: number;
}

// the writer relies on this (Verovio importer bugs):
// clef and key changes only at bar starts
// ottavas run note to note, no note of that staff sounds across either end,
// and one ends inside a bar only where the staff has a single voice
export interface ScoreModel {
  title: string;
  subtitle?: string;
  composer?: string;
  arranger?: string;
  timeSignature: [number, number];
  pickupTicks: number;
  measures: number;
  tempos: { tick: number; bpm: number }[];
  keys: { tick: number; fifths: number; mode: 'major' | 'minor' }[];
  notes: QNote[];
  clefs: { staff: 1 | 2; tick: number; sign: 'G' | 'F' }[];
  ottavas: { staff: 1 | 2; start: number; end: number; shift: 8 | -8 }[];
  harmony?: ChordSymbol[];
  dynamics?: DynamicMark[];
  wedges?: Wedge[];
  slurs?: Slur[];
  articulations?: ArticulationMark[];
  arpeggios?: Arpeggio[];
  sections?: Section[];
  pedals?: PedalSpan[];
}

export interface Slur {
  from: number;
  to: number;
}

export type Articulation = 'staccato' | 'accent' | 'tenuto';

export interface ArticulationMark {
  id: number;
  kind: Articulation;
}

export interface Arpeggio {
  ids: number[];
}

export interface Section {
  tick: number;
  label: string;
}

export interface PedalSpan {
  start: number;
  end: number;
}

export interface PhrasingResult {
  slurs: Slur[];
  articulations: ArticulationMark[];
  arpeggios: Arpeggio[];
  warnings: string[];
}

export type AnalyzePhrasing = (
  notes: QNote[],
  timed: TimedNote[],
  grid: { beatTicks: number; barTicks: number; pickupTicks: number },
  pedal?: { on: number; off: number }[],
) => PhrasingResult;

export type AnalyzeSections = (notes: QNote[], grid: { beatTicks: number; barTicks: number; pickupTicks: number; measures: number }) => { sections: Section[]; warnings: string[] };

export interface ScoreSummary {
  tempo: number;
  timeSignature: [number, number];
  keyFifths: number;
  mode: 'major' | 'minor';
  pickupQuarters: number;
  measures: number;
  notes: number;
  regime: Regime;
  quantizeErrorMs: number;
  dynamics?: 'audio' | 'velocity' | 'none';
}

export interface ScoreResult {
  model: ScoreModel;
  musicxml: string;
  midi: Uint8Array;
  midiRaw: Uint8Array;
  summary: ScoreSummary;
  alternatives: RhythmResult['alternatives'];
  warnings: string[];
  arrangement?: ArrangementReport;
}

// dB full scale per bin, silence reads -100, NaN = no audio
export interface Loudness {
  t0: number;
  dt: number;
  db: Float32Array;
  source?: 'audio' | 'velocity';
}

export interface ScoreSource {
  notes: NoteInput[];
  rhythm?: RhythmResult;
  loudness?: Loudness;
  pedal?: { on: number; off: number }[];
  // P(right hand) per note
  handPrior?: Float32Array;
}

export type DynamicLevel = 'pp' | 'p' | 'mp' | 'mf' | 'f' | 'ff';

export interface DynamicMark {
  tick: number;
  level: DynamicLevel;
}

export interface Wedge {
  start: number;
  end: number;
  kind: 'crescendo' | 'diminuendo';
}

export interface DynamicsResult {
  marks: DynamicMark[];
  wedges: Wedge[];
  velocities: Map<number, number>;
  warnings: string[];
}

export type AnalyzeDynamics = (notes: TimedNote[], loudness: Loudness, grid: { beatTicks: number; barTicks: number; pickupTicks: number; beats: number[] }) => DynamicsResult;

export interface StaffedNote extends TimedNote {
  staff: 1 | 2;
}

export interface ScoreDraft {
  opts: ScoreOptions;
  source: ScoreSource;
  rhythm: RhythmResult;
  notes: StaffedNote[];
  staffSource: 'hands' | 'split' | 'model';
  warnings: string[];
}

// 0 = as written, 4 = easiest
export type ArrangeLevel = 0 | 1 | 2 | 3 | 4;

export interface ArrangeRules {
  doublings: boolean;
  chords: boolean;
  span: boolean;
  accompaniment: boolean;
  ornaments: boolean;
  passing: boolean;
  secondVoice: boolean;
  retime: boolean;
}

export const DEFAULT_ARRANGE_RULES: ArrangeRules = {
  doublings: true,
  chords: true,
  span: true,
  accompaniment: true,
  ornaments: true,
  passing: true,
  secondVoice: true,
  retime: true,
};

// the second half of a split note is SPLIT_ID + its id
export const SPLIT_ID = 1 << 24;

export interface UserEdit {
  id: number;
  // value: semitones for octave, staff for move, the next note's id for merge
  op: 'omit' | 'restore' | 'octave' | 'move' | 'merge' | 'split';
  value?: number;
}

export interface ArrangeOptions {
  level: ArrangeLevel;
  rules?: Partial<ArrangeRules>;
  transpose?: number;
  user?: UserEdit[];
  settings?: {
    handSize?: 'small' | 'medium' | 'large';
    readingWeight?: number;
  };
}

export type EditReason =
  | 'duplicate'
  | 'doubling'
  | 'ornament'
  | 'chord'
  | 'span'
  | 'leap'
  | 'speed'
  | 'restrike'
  | 'accompaniment'
  | 'second-voice'
  | 'passing'
  | 'range'
  | 'user';

export interface ArrangeEdit {
  id: number;
  // value: semitones, staff, new end tick, new start tick or split tick
  op: 'omit' | 'octave' | 'move' | 'extend' | 'retime' | 'split';
  value?: number;
  reason: EditReason;
}

export interface ArrangeNote {
  id: number;
  pitch: number;
  start: number;
  end: number;
  staff: 1 | 2;
  velocity: number;
  confidence?: number;
}

export interface ArrangeContext {
  beatTicks: number;
  barTicks: number;
  pickupTicks: number;
  timeSignature: [number, number];
  tempos: { tick: number; bpm: number }[];
  staffSource?: 'hands' | 'split' | 'model';
}

export type DifficultyComponent = 'speed' | 'chord' | 'span' | 'leap' | 'reading' | 'indep' | 'rhythm';

export type BarFlag = 'melody-exceeds-level' | 'user-override' | 'pulse-gap' | 'hand-split-suspect' | 'tempo-unknown' | 'range';

export interface DifficultyFeatures {
  notesPerSecond: number;
  peakNotesPerSecond: number;
  // pairs are [right, left]
  maxChord: [number, number];
  maxSpan: [number, number];
  leapsPerBar: [number, number];
  polyphony: number;
  fastestValue: number;
  accidentalsPerBar: number;
  syncopation: number;
  tempoBpm: number;
  bars: number;
}

export interface GradeEstimate {
  level: number;
  rounded: number;
  low: number;
  high: number;
}

export interface DifficultyReport {
  level: 1 | 2 | 3 | 4 | 5;
  score: number;
  features: DifficultyFeatures;
  perBar: number[];
  reasons: string[];
  components?: Record<DifficultyComponent, number>;
  flags?: { bar: number; code: BarFlag }[];
  grade?: GradeEstimate;
}

export interface ArrangeResult {
  notes: ArrangeNote[];
  edits: ArrangeEdit[];
  before: DifficultyReport;
  after: DifficultyReport;
  kept?: { id: number; tag: 'melody' | 'bass' | 'pinned' | 'downbeat' }[];
}

export interface ArrangementReport {
  options: ArrangeOptions;
  before: DifficultyReport;
  after: DifficultyReport;
  edits: ArrangeEdit[];
  omitted: number[];
  diffMusicxml: string;
}

export interface ImportHints {
  title?: string;
  subtitle?: string;
  composer?: string;
  arranger?: string;
  tempoBpm?: number;
  timeSignature?: [number, number];
  keyFifths?: number;
  mode?: 'major' | 'minor';
  pickupQuarters?: number;
  hands: 'tracks' | 'staves' | 'none';
  warnings: string[];
  tempoAssumed?: boolean;
  omr?: {
    software?: string;
    suspect: OmrSuspect[];
    cut: number;
  };
}

export interface OmrSuspect {
  measure: string;
  page?: number;
  bars: number[];
  reasons: ('overfull' | 'underfull' | 'disagree' | 'metre')[];
}

export interface ImportOptions {
  omr?: { check?: Uint8Array };
}

export interface ImportedScore {
  format: 'midi' | 'musicxml';
  source: ScoreSource;
  hints: ImportHints;
}

export type AnalyzeRhythm = (notes: NoteInput[], opts: ScoreOptions) => RhythmResult;
export type AssignPitch = (rhythm: RhythmResult, opts: ScoreOptions) => ScoreModel;
export type ToMusicXml = (model: ScoreModel) => string;
export type ToScoreMidi = (model: ScoreModel) => Uint8Array;
export type ToRawMidi = (notes: NoteInput[], title: string) => Uint8Array;
export type CreateSession = (config?: Partial<VisionConfig>) => AnalysisSession;
export type PrepareScore = (source: ScoreSource, opts: ScoreOptions) => ScoreDraft;
export type RenderDraft = (draft: ScoreDraft, arrange?: ArrangeOptions) => ScoreResult;
export type Arrange = (notes: ArrangeNote[], ctx: ArrangeContext, opts: ArrangeOptions) => ArrangeResult;
export type AssessDifficulty = (notes: ArrangeNote[], ctx: ArrangeContext) => DifficultyReport;
export type DetectChords = (notes: ArrangeNote[], ctx: ArrangeContext, key?: { fifths: number; mode: 'major' | 'minor' }) => ChordSymbol[];
export type ImportScore = (bytes: Uint8Array, name: string, opts?: ImportOptions) => ImportedScore;

export interface AudioPcm {
  samples: Float32Array;
  sampleRate: number;
  start: number;
}

export interface TranscribedAudio {
  // key press and release, the pedal is not applied
  notes: NoteInput[];
  pedal: { on: number; off: number }[];
  soft: { on: number; off: number }[];
  backend: 'webgpu' | 'wasm' | 'native';
  ms: number;
  segments: number;
}

export type TranscribeAudio = (
  pcm: AudioPcm,
  opts?: { onProgress?: (done: number, total: number) => void; signal?: AbortSignal },
) => Promise<TranscribedAudio>;

export interface AudioCheck {
  // audio time = video time + offset
  offsetMs: number;
  matched: number;
  visualOnly: number;
  audioOnly: number;
  splits: number;
  // semitones
  octaveShift: number;
  used: boolean;
  warnings: string[];
}

export type FuseWithAudio = (vision: VisionResult, audio: TranscribedAudio) => VisionResult;

export type AudioToSource = (audio: TranscribedAudio) => ScoreSource;
