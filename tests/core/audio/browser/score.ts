import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { audioToSource } from '../../../../src/core/audio/transkun/notes.ts';
import type { NoteInput, TranscribedAudio } from '../../../../src/core/contracts.ts';
import { analyzeRhythm } from '../../../../src/core/notation/rhythm/index.ts';
import { estimateAvOffset, scoreAudio } from '../../../../tools/eval/audio-score.ts';
import { loadVision } from '../../../../tools/eval/cli.ts';

interface Saved {
  media: string;
  backend: TranscribedAudio['backend'];
  transcribeMs: number;
  segments: number;
  notes: NoteInput[];
  pedal: TranscribedAudio['pedal'];
  soft: TranscribedAudio['soft'];
}

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const dir = process.argv[2];
if (!dir) throw new Error('usage: node tests/core/audio/browser/score.ts <run.ts --out dir>');
const round = (x: number, digits: number) => Number(x.toFixed(digits));

const runs = readdirSync(dir)
  .filter((f) => f.endsWith('.tk.json'))
  .map((f) => {
    const j = JSON.parse(readFileSync(join(dir, f), 'utf8')) as Saved;
    const name = f.slice(0, -'.tk.json'.length);
    const audio: TranscribedAudio = { notes: j.notes.map((n) => ({ ...n, hand: null })), pedal: j.pedal, soft: j.soft, backend: j.backend, ms: j.transcribeMs, segments: j.segments };
    return { name, audio, vision: loadVision('real-learned', name, resolve(root, j.media)) };
  });

const scored = runs.flatMap((r) => (r.vision ? [{ ...r, vision: r.vision }] : []));
for (const { name } of runs.filter((r) => !r.vision)) console.log(JSON.stringify({ step: 'score', name, error: 'no cached vision notes of this file: node tools/eval/real.ts --learned' }));
for (const { name, audio, vision } of scored) {
  const s = scoreAudio(vision.result.notes, audio.notes);
  console.log(
    JSON.stringify({ step: 'score', name, vision: s.ref, audio: s.est, avOffsetMs: round(s.estimatedOffsetMs, 1), f1: round(s.f1, 4), precision: round(s.precision, 4), recall: round(s.recall, 4), onsetMedMs: round(s.onsetMedMs, 1), sustain: audio.pedal.length, soft: audio.soft.length }),
  );
}

const ref = [...scored].sort((a, b) => b.vision.result.timeline.medianFps - a.vision.result.timeline.medianFps)[0];
if (ref) {
  const keys = [...ref.vision.result.notes].sort((a, b) => a.pitch - b.pitch || a.onset - b.onset);
  const quick = keys.filter((n, i) => i > 0 && keys[i - 1].pitch === n.pitch && n.onset >= keys[i - 1].offset && n.onset - keys[i - 1].offset < 0.04);
  const heard = runs.map(({ name, audio }) => {
    const shift = estimateAvOffset(ref.vision.result.notes, audio.notes).seconds;
    return [name, quick.filter((q) => audio.notes.some((n) => n.pitch === q.pitch && Math.abs(n.onset - shift - q.onset) <= 0.05)).length];
  });
  console.log(JSON.stringify({ step: 'restrikes', vision: ref.name, fps: round(ref.vision.result.timeline.medianFps, 2), count: quick.length, heard: Object.fromEntries(heard) }));
}

for (const { name, audio } of runs) {
  const src = audioToSource(audio);
  const held = src.notes.filter((n, i) => n.offset > audio.notes[i].offset).length;
  for (const [ends, notes] of [['key release', audio.notes], ['audioToSource', src.notes]] as const) {
    const r = analyzeRhythm([...notes], { title: name });
    console.log(JSON.stringify({ step: 'rhythm', name, ends, bpm: r.tempos.map((t) => round(t.bpm, 1)), timeSignature: r.timeSignature, measures: r.measures, regime: r.regime, ...(ends === 'audioToSource' ? { held } : {}) }));
  }
}
