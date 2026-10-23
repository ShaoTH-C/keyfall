import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AudioCheck, DetectedNote, FuseWithAudio, TranscribedAudio, VisionResult } from '../../src/core/contracts.ts';
import { currentModel, fileSha256, loadTranscription, transcriptionFile, type CachedTranscription } from '../../tools/eval/audio.ts';
import { caseAudio } from '../../tools/eval/corpus.ts';
import { sourceAudio } from '../../tools/eval/real.ts';
import type { CorpusCase } from '../../tools/eval/truth.ts';
import { note } from './helpers.ts';

function detected(pitch: number, onset: number, offset: number): DetectedNote {
  return { pitch, onset, offset, onsetSigma: 0.003, offsetSigma: 0.005, hand: 'R', handConfidence: 1, cluster: 0, confidence: 1, velocity: null, evidence: { bar: true, keys: true, audio: false }, flags: [] };
}

const check: AudioCheck = { offsetMs: 0, matched: 2, visualOnly: 0, audioOnly: 1, splits: 1, octaveShift: 0, used: true, warnings: [] };
const heard = (pitch: number, onset: number, offset: number) => ({ pitch, onset, offset, velocity: 70, hand: null });
const transcription: TranscribedAudio = { notes: [heard(60, 1.01, 1.5), heard(60, 1.51, 2), heard(64, 1.0, 2)], pedal: [], soft: [], backend: 'native', ms: 5, segments: 1 };
const vision = { notes: [detected(60, 1, 2), detected(64, 1, 2)] } as VisionResult;
const split: FuseWithAudio = (v) => ({ ...v, notes: [detected(60, 1, 1.5), { ...detected(60, 1.5, 2), flags: ['audio-split'] }, detected(64, 1, 2)], audio: check });

function cache(set: string, name: string, variant: string, file: string): void {
  const c: CachedTranscription = { audio: { file: path.basename(file), sha256: fileSha256(file) }, engines: { py: { savedAt: '', commit: 'test', model: currentModel() ?? 'm', pcm: 'p', threads: 1, result: transcription } } };
  fs.mkdirSync(path.dirname(transcriptionFile(set, name, variant)), { recursive: true });
  fs.writeFileSync(transcriptionFile(set, name, variant), JSON.stringify(c));
}

describe('the runners read the transcription cache', () => {
  it('scores a corpus case alone and fused, says what is missing, and reads only this sound by this model', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keyfall-audio-case-'));
    const set = path.basename(dir);
    try {
      const sound = path.join(dir, 'x.audio-hall.m4a');
      fs.writeFileSync(sound, 'sound bytes');
      const c: CorpusCase = { set, name: 'x', piece: 'A', style: 's', video: '', truth: '', score: '', musicxml: '', audio: { hall: sound } };
      const truth = [note(60, 1, 1.5), note(60, 1.5, 2), note(64, 1, 2)];
      expect(caseAudio(c, 'fluid', vision, truth, 30, Infinity, {})).toMatchObject({ status: 'skipped', note: expect.stringContaining('make_corpus.py --audio fluid') });
      expect(caseAudio(c, 'hall', vision, truth, 30, Infinity, {})).toMatchObject({ status: 'skipped', note: expect.stringContaining('audio.ts') });
      cache(set, 'x', 'hall', sound);
      const alone = caseAudio(c, 'hall', vision, truth, 30, Infinity, {});
      expect(alone).toMatchObject({ status: 'ok', engine: 'py', alone: { f1: 1, repeated: { count: 1, matched: 1 } } });
      expect(alone.fused).toBeUndefined();
      const fused = caseAudio(c, 'hall', vision, truth, 30, Infinity, { fuse: split });
      expect(fused.fused?.notes).toMatchObject({ f1: 1, repeated: { count: 1, matched: 1 }, flags: { 'audio-split': 1 } });
      expect(fused.fused?.check).toEqual(check);
      expect(caseAudio(c, 'hall', vision, truth, 30, Infinity, { fuse: () => { throw new Error('fuse broke'); } }).fused?.error).toMatchObject({ stage: 'fuseWithAudio', message: 'fuse broke' });
      expect(caseAudio(c, 'hall', vision, truth, 30, 1.2, {}).alone).toMatchObject({ est: 2 });
      expect(loadTranscription(set, 'x', 'hall', sound, undefined, 'another model')).toBeNull();
      expect(loadTranscription(set, 'x', 'hall', sound, undefined, null)?.engine).toBe('py');
      expect(loadTranscription(set, 'x', 'hall', sound, 'ts')).toBeNull();
      fs.writeFileSync(sound, 'other sound bytes');
      expect(loadTranscription(set, 'x', 'hall', sound)).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(path.dirname(transcriptionFile(set, 'x', 'hall')), { recursive: true, force: true });
    }
  });

  it('scores a real upload against its own vision notes after the A/V offset', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keyfall-audio-real-'));
    const name = path.basename(dir);
    const file = path.join(dir, 'upload.mp4');
    try {
      fs.writeFileSync(file, 'upload bytes');
      expect(sourceAudio(name, file, vision, undefined, null).report.status).toBe('skipped');
      const late = { ...transcription, notes: [heard(60, 1.08, 2), heard(64, 1.08, 2), heard(67, 3.08, 3.5)] };
      cache('real', name, 'own', file);
      const c = JSON.parse(fs.readFileSync(transcriptionFile('real', name, 'own'), 'utf8')) as CachedTranscription;
      (c.engines.py as NonNullable<CachedTranscription['engines']['py']>).result = late;
      fs.writeFileSync(transcriptionFile('real', name, 'own'), JSON.stringify(c));
      const a = sourceAudio(name, file, vision, 'py', split);
      expect(a.report.alone?.appliedOffsetMs).toBeCloseTo(80, 6);
      expect(a.report.alone).toMatchObject({ matched: 2, precision: 2 / 3, recall: 1 });
      expect(a.fused?.notes.length).toBe(3);
      expect(a.report.fused?.check?.splits).toBe(1);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(transcriptionFile('real', name, 'own'), { force: true });
    }
  });
});
