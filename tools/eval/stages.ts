import { TPQ } from '../../src/core/contracts.ts';
import type { AnalyzeRhythm, AssignPitch, CreateSession, NoteInput, RhythmResult, ScoreModel, ScoreOptions, ScoreResult, ToMusicXml, ToRawMidi, ToScoreMidi } from '../../src/core/contracts.ts';
import { codeHashes } from './report.ts';
import { stageError, type StageError } from './session-run.ts';

export type StageState = 'real' | 'stub' | 'error';

export interface StageProbe {
  state: StageState;
  detail?: string;
}

export interface Stages {
  session: StageProbe;
  rhythm: StageProbe;
  pitch: StageProbe;
  musicxml: StageProbe;
  midi: StageProbe;
}

export interface NotationStages {
  analyzeRhythm: AnalyzeRhythm;
  assignPitch: AssignPitch;
  toMusicXml: ToMusicXml;
  toScoreMidi: ToScoreMidi;
  toRawMidi: ToRawMidi;
}

export interface Impl {
  createSession: CreateSession | null;
  buildScore: ((notes: NoteInput[], opts: ScoreOptions) => ScoreResult) | null;
  notation: NotationStages | null;
  importErrors: StageError[];
  code: { vision: string; score: string };
}

export async function loadImpl(): Promise<Impl> {
  const before = codeHashes();
  const importErrors: StageError[] = [];
  let createSession: Impl['createSession'] = null;
  let buildScore: Impl['buildScore'] = null;
  let notation: Impl['notation'] = null;
  try {
    createSession = (await import('../../src/core/vision/session.ts')).createSession;
  } catch (e) {
    importErrors.push(stageError('import vision/session', e));
  }
  try {
    buildScore = (await import('../../src/core/notation/index.ts')).buildScore;
    const [rhythm, pitch, engrave, midi] = await Promise.all([
      import('../../src/core/notation/rhythm/index.ts'),
      import('../../src/core/notation/pitch/index.ts'),
      import('../../src/core/notation/engrave/index.ts'),
      import('../../src/core/midi/index.ts'),
    ]);
    notation = { analyzeRhythm: rhythm.analyzeRhythm, assignPitch: pitch.assignPitch, toMusicXml: engrave.toMusicXml, toScoreMidi: midi.toScoreMidi, toRawMidi: midi.toRawMidi };
  } catch (e) {
    importErrors.push(stageError('import notation', e));
  }
  const after = codeHashes();
  const span = (a: string, b: string) => (a === b ? b : `${a}>${b}`);
  return { createSession, buildScore, notation, importErrors, code: { vision: span(before.vision, after.vision), score: span(before.score, after.score) } };
}

function probe(fn: () => unknown): StageProbe {
  try {
    fn();
    return { state: 'real' };
  } catch (e) {
    const err = stageError('probe', e);
    return err.status === 'not-implemented' ? { state: 'stub', detail: err.message } : { state: 'error', detail: err.message };
  }
}

const SCALE: NoteInput[] = [60, 62, 64, 65, 67, 69, 71, 72].map((p, i) => ({ pitch: p, onset: i * 0.5, offset: i * 0.5 + 0.45, hand: 'R' }));

function tinyModel(): ScoreModel {
  return {
    title: 'probe',
    timeSignature: [4, 4],
    pickupTicks: 0,
    measures: 1,
    tempos: [{ tick: 0, bpm: 120 }],
    keys: [{ tick: 0, fifths: 0, mode: 'major' }],
    notes: [60, 64, 67, 72].map((p, i) => ({
      id: i,
      pitch: p,
      start: i * TPQ,
      end: (i + 1) * TPQ,
      staff: 1 as const,
      voice: 1 as const,
      velocity: 80,
      spelling: { step: (['C', 'E', 'G', 'C'] as const)[i], alter: 0 as const, octave: p === 72 ? 5 : 4 },
    })),
    clefs: [
      { staff: 1, tick: 0, sign: 'G' },
      { staff: 2, tick: 0, sign: 'F' },
    ],
    ottavas: [],
  };
}

function tinyRhythm(): RhythmResult {
  return {
    regime: 'quantised',
    beats: SCALE.map((n) => n.onset),
    beatTicks: TPQ,
    timeSignature: [4, 4],
    pickupTicks: 0,
    tempos: [{ tick: 0, bpm: 120 }],
    notes: SCALE.map((n, i) => ({ id: i, pitch: n.pitch, start: i * TPQ, end: (i + 1) * TPQ, hand: 'R', velocity: 80, srcOnset: n.onset, srcOffset: n.offset })),
    quantizeErrorMs: 0,
    measures: 2,
    alternatives: [],
    warnings: [],
  };
}

export function probeStages(impl: Impl): Stages {
  const imported = (m: string): StageProbe => ({ state: 'error', detail: impl.importErrors.find((e) => e.stage.includes(m))?.message ?? 'not loaded' });
  const session = impl.createSession ? probe(() => (impl.createSession as CreateSession)()) : imported('vision');
  const st = impl.notation;
  if (!st) {
    const n = imported('notation');
    return { session, rhythm: n, pitch: n, musicxml: n, midi: n };
  }
  const opts: ScoreOptions = { title: 'probe' };
  return {
    session,
    rhythm: probe(() => st.analyzeRhythm(SCALE, opts)),
    pitch: probe(() => st.assignPitch(tinyRhythm(), opts)),
    musicxml: probe(() => st.toMusicXml(tinyModel())),
    midi: probe(() => {
      st.toScoreMidi(tinyModel());
      st.toRawMidi(SCALE, 'probe');
    }),
  };
}
