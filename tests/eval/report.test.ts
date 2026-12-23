import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { AudioCheck } from '../../src/core/contracts.ts';
import type { AudioNotesReport } from '../../tools/eval/audio-score.ts';
import { acceptance, codeHash, ladderSet, parentSet, readReport, renderMarkdown, reportLock, stringifyReport, updateReport, withReportLock, type CorpusAudioReport, type CorpusCaseReport, type RealSection, type RealSourceReport, type Report } from '../../tools/eval/report.ts';
import type { ScoreEval } from '../../tools/eval/score-eval.ts';
import { keyName, renderSummary } from '../../tools/eval/summary.ts';
import type { NotesReport } from '../../tools/eval/vision-eval.ts';

function notes(over: Partial<NotesReport>): NotesReport {
  return {
    ref: 100, est: 100, matched: 99, precision: 0.99, recall: 0.99, f1: 0.99, f1Frame: 0.97, frameTolMs: 33.3, f1Offset: 0.9,
    onsetMedMs: 4, onsetP95Ms: 12, biasMs: 1, offsetMedMs: 10,
    hand: { agreement: 1, compared: 99, coverage: 1 },
    repeated: { count: 10, matched: 10, recall: 1 },
    octaveErrors: 0, semitoneErrors: 1, confusions: [{ ref: 61, est: 62, count: 1 }], worstKeys: [{ pitch: 61, ref: 2, est: 1, matched: 1 }],
    shift: { estimated: 0, f1Shifted: 0.99 }, flags: {}, lowConfidence: 0,
    falsePositives: { count: 1, flags: { 'low-coverage': 1 }, barOnly: 1, keysOnly: 0, insideTrueNote: 0, medianDurMs: 40 },
    misses: { count: 1, repeated: 0, short: 0 },
    ...over,
  };
}

function caseReport(name: string, colorMode: string, n: NotesReport | undefined): CorpusCaseReport {
  return {
    set: 'corpus', name, style: name.split('-')[0], colorMode, piece: 'A',
    video: { width: 1280, height: 720, fps: 30, frames: 900, duration: 30, codec: 'h264', matrix: 'bt601' },
    truth: { notes: 100, speed: 260 },
    ranAt: '2026-10-17T00:00:00Z', commit: 'abc', code: { vision: 'c0de', score: 'c0de' },
    vision: n ? { status: 'ok', notes: n } : { status: 'not-implemented', error: { status: 'not-implemented', stage: 'createSession', message: 'vision session not implemented' } },
    score: { status: 'skipped' },
  };
}

const audioAlone = (f1: number, matched = 9): AudioNotesReport => ({
  ref: 100, est: 100, matched: Math.round(100 * f1), precision: f1, recall: f1, f1, onsetMedMs: 8, onsetP95Ms: 20, biasMs: 6,
  repeated: { count: 10, matched, recall: matched / 10 }, appliedOffsetMs: 0, estimatedOffsetMs: 6, offsetPairs: 99,
});

const evalOk = (allOk: boolean, positionOk: number): ScoreEval => ({
  tempo: { est: 96, main: 96, mainCls: 'exact', truth: 96, truthFit: 96, ratio: 1, cls: 'exact', ok: allOk, okModulo2: true },
  meter: { est: '4/4', truth: '4/4', ok: true },
  key: { est: 0, estMode: 'major', truth: 0, truthMode: 'major', ok: true, modeOk: true },
  pickup: { est: 0, truth: 0, ok: true },
  measures: { est: 16, truth: 16, ok: true },
  allOk,
  notes: { truth: 100, scored: 100, positionOk, inBarOk: positionOk, onsetOk: positionOk, durationOk: 90, staffOk: 100, spellingOk: 100, ioiOk: 95, ioiTotal: 99, ioiScale: 1 },
  regime: 'quantised', quantizeErrorMs: 1, tempoChanges: 0, estNotes: 100, warnings: [],
});

describe('report', () => {
  const r: Report = {
    generated: '', commit: 'abc',
    corpus: { cases: { 'bili-A': caseReport('bili-A', 'hand', notes({})), 'mono-F': caseReport('mono-F', 'single', notes({ f1: 0.95, matched: 95, hand: { agreement: null, compared: 0, coverage: 0 } })) } },
    notation: {
      ranAt: '', commit: 'abc', code: 'c0de', rungs: ['clean'],
      pieces: [{ id: 'A', source: 'x', notes: 100, score: { tempo: 96, time: [4, 4], key: 'C', fifths: 0, mode: 'major', pickup: 0, measures: 16, humanizeMs: 0, tempoDrift: 0, legato: 0.95 } }],
      runs: [
        { piece: 'A', rung: 'clean', inputNotes: 100, status: 'ok', eval: evalOk(true, 97), ms: 5, xml: { mode: 'xsd', valid: true, errors: [] } },
        { piece: 'B', rung: 'clean', inputNotes: 100, status: 'not-implemented', error: { status: 'not-implemented', stage: 'buildScore', message: 'rhythm analysis not implemented' }, ms: 0 },
      ],
    },
  };

  it('checks the acceptance criteria', () => {
    const rows = acceptance(r);
    const by = (s: string) => rows.find((x) => x.criterion.includes(s));
    expect(by('note F1')?.pass).toBe(false);
    expect(by('note F1')?.measured).toContain('1/2 cases pass');
    expect(by('onset median')?.pass).toBe(true);
    expect(by('repeated')?.pass).toBe(true);
    expect(by('hand agreement')?.pass).toBe(true);
    expect(by('metre + key + tempo')?.measured).toBe('1/2 pieces; wrong: B');
    expect(by('bar + position')?.measured).toContain('(97/200)');
    expect(by('MusicXML')?.pass).toBe(true);
  });

  it('renders every section that has data, and the stage errors', () => {
    const md = renderMarkdown(r);
    expect(md).toContain('## Corpus v1: vision');
    expect(md).toContain('| bili-A | bili | 30 | ok | 0.990 |');
    expect(md).toContain('C#4>D4 x1');
    expect(md).toContain('| bili-A | 1 | 1 | 0 | 0 | 40 | low-coverage 1 | 1 | 0 | 0 |');
    expect(md).toContain('## Notation round trip');
    expect(md).toContain('notation B/clean (first of its kind): not-implemented at buildScore');
    expect(md).not.toContain('## Real videos');
  });

  it('writes the short report from the run on the page path', () => {
    const score: CorpusCaseReport['score'] = { status: 'ok', eval: evalOk(true, 97), xml: { mode: 'xsd', valid: true, errors: [] }, verovio: { ok: true, pages: 1, warnings: [], ms: 1 } };
    const learned = { ...caseReport('bili-A', 'hand', notes({ f1: 0.9, matched: 90, hand: { agreement: 1, compared: 90, coverage: 1 } })), set: 'corpus-learned', score };
    const rung = { ...caseReport('bili-A', 'hand', notes({ f1: 0.5, matched: 50 })), set: 'avc-480p' };
    const md = renderSummary({ ...r, generated: '2026-12-23T06:29:07.066Z', corpus: { cases: { ...r.corpus?.cases, 'corpus-learned/bili-A': learned, 'avc-480p/bili-A': rung } } });
    expect(md).toContain('Measured on 2026-12-23');
    expect(md).toContain('| v1 | 1 | 100 | 0.900 | 0.900 | 4.0 | 100.0 | 10 of 10 |');
    expect(md).toContain('| bili-A | 96 | 4/4 | C major | 97.0 | 90.0 | 100.0 | 100.0 |');
    expect(md).toContain('| exact | 1 of 2 | 97.0 | 90.0 | 100.0 | 100.0 |');
    expect(md).toContain('2 of 2 MusicXML files are valid');
    expect(md).not.toMatch(/480p|not implemented|PASS|FAIL|undefined|NaN/);
  });

  it('gives both values in the short report where they differ', () => {
    const e = evalOk(false, 20);
    const drift = { ...e, tempo: { ...e.tempo, est: 116, truth: 108, truthRange: [83, 183] as [number, number] }, key: { ...e.key, est: -3, estMode: 'minor', ok: false } };
    const md = renderSummary({ generated: '', commit: '', corpus: { cases: { x: { ...caseReport('x', 'single', notes({})), score: { status: 'ok', eval: drift } } } } });
    expect(md).toContain('| x | 116 (83 to 183) | 4/4 | C minor (C major) |');
    expect([keyName(6, 'major'), keyName(0, 'minor'), keyName(-7, 'major'), keyName(7, 'minor')]).toEqual(['F# major', 'A minor', 'Cb major', 'A# minor']);
  });

  it('keeps ladder rungs out of the acceptance rows and compares them with v1', () => {
    const rung = { ...caseReport('bili-A', 'hand', notes({ f1: 0.9, matched: 90 })), set: 'avc-480p' };
    const rr: Report = { ...r, corpus: { cases: { ...r.corpus?.cases, 'avc-480p/bili-A': rung } } };
    expect(acceptance(rr).filter((a) => a.criterion.includes('480p'))).toEqual([]);
    const md = renderMarkdown(rr);
    expect(md).toContain('## Derived runs');
    expect(md).toMatch(/\| avc-480p \| corpus \| 1280x720 30\.00 fps \| 1\/1 \| 0\.900 \| 0\.990 \| -0\.090 \|/);
  });

  it('compares a rung of another corpus set with that set, not with v1', () => {
    expect(ladderSet('avc-480p', 'corpus')).toBe('avc-480p');
    expect(ladderSet('avc-480p', 'corpus-v2')).toBe('avc-480p@corpus-v2');
    const v2 = { ...caseReport('real-P', 'hand', notes({ f1: 0.98, matched: 98 })), set: 'corpus-v2' };
    const rung = { ...caseReport('real-P', 'hand', notes({ f1: 0.88, matched: 88 })), set: 'avc-480p@corpus-v2' };
    const rr: Report = { ...r, corpus: { cases: { ...r.corpus?.cases, 'corpus-v2/real-P': v2, 'avc-480p@corpus-v2/real-P': rung } } };
    expect(acceptance(rr).some((a) => a.criterion.includes('480p'))).toBe(false);
    expect(renderMarkdown(rr)).toMatch(/\| avc-480p@corpus-v2 \| corpus-v2 \| 1280x720 30\.00 fps \| 1\/1 \| 0\.880 \| 0\.980 \| -0\.100 \|/);
  });

  it('keeps --max-seconds / --every / rgba runs out of the acceptance set', () => {
    expect([parentSet('corpus'), parentSet('corpus-v2'), parentSet('corpus-20s'), parentSet('corpus-v2-7.5s-every2'), parentSet('avc-480p'), parentSet('avc-480p-rgba')]).toEqual([null, null, 'corpus', 'corpus-v2-7.5s', 'corpus', 'avc-480p']);
    const quick = { ...caseReport('bili-A', 'hand', notes({ f1: 0.5, matched: 50 })), set: 'corpus-20s' };
    const rr: Report = { ...r, corpus: { cases: { ...r.corpus?.cases, 'corpus-20s/bili-A': quick } } };
    expect(acceptance(rr).find((a) => a.criterion.includes('note F1'))?.measured).toBe(acceptance(r).find((a) => a.criterion.includes('note F1'))?.measured);
    expect(renderMarkdown(rr)).toMatch(/\| corpus-20s \| corpus \| .* \| 0\.500 \| 0\.990 \| -0\.490 \|/);
  });

  it('labels a truth without a single tempo and explains real-pair disagreement', () => {
    const drift = { ...evalOk(false, 20), tempo: { ...evalOk(false, 20).tempo, est: 116, truth: 108, cls: 'other' as const, truthRange: [83, 183] as [number, number] } };
    const steady = { ...evalOk(true, 100), tempo: { ...evalOk(true, 100).tempo, truthRange: [95.8, 96.1] as [number, number] } };
    const rr: Report = {
      ...r,
      notation: { ...(r.notation as NonNullable<Report['notation']>), runs: [{ piece: 'E', rung: 'clean', inputNotes: 100, status: 'ok', eval: drift, ms: 5 }, { piece: 'A', rung: 'clean', inputNotes: 100, status: 'ok', eval: steady, ms: 5 }] },
      real: {
        ranAt: '', commit: 'abc', sources: {},
        pairs: [{ ref: 'yt', est: 'bili', status: 'ok', f1: 0.85, unmatched: { ref: { count: 626, insideOther: 593, flags: { restrike: 394 } }, est: { count: 340, insideOther: 317, flags: {} } } }],
      },
    };
    const md = renderMarkdown(rr);
    expect(md).toContain('116.0 / 108 (other; composed 83-183)');
    expect(md).toContain('96.0 / 96 (exact) |');
    expect(acceptance(rr).find((a) => a.criterion.includes('metre + key + tempo'))?.measured).toBe('1/2 pieces; wrong: E (composed 83-183)');
    expect(acceptance(rr).find((a) => a.criterion.includes('bar + position'))?.measured).toBe('60.0 % (120/200); 100.0 % without E (no single composed tempo)');
    expect(md).toContain('yt 626, of which 593 start inside a same-pitch note of bili (flags: restrike 394)');
  });

  it('merges each runner into the report on disk', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keyfall-report-'));
    try {
      updateReport(dir, (x) => {
        x.corpus = r.corpus;
      });
      updateReport(dir, (x) => {
        x.notation = r.notation;
      });
      const back = readReport(dir);
      expect(Object.keys(back.corpus?.cases ?? {})).toEqual(['bili-A', 'mono-F']);
      expect(back.notation?.runs.length).toBe(2);
      expect(fs.readFileSync(path.join(dir, 'latest.md'), 'utf8')).toContain('## Score written from known notes');
      expect(fs.readFileSync(path.join(dir, 'details.md'), 'utf8')).toContain('## Notation round trip');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('locks the report across processes and breaks a lock left by a dead runner', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keyfall-lock-'));
    const lock = reportLock(dir);
    try {
      expect(withReportLock(dir, () => fs.existsSync(lock))).toBe(true);
      expect(fs.existsSync(lock)).toBe(false);
      expect(() => withReportLock(dir, () => {
        throw new Error('runner failed');
      })).toThrow('runner failed');
      expect(fs.existsSync(lock)).toBe(false);
      fs.writeFileSync(lock, '');
      const old = new Date(Date.now() - 60000);
      fs.utimesSync(lock, old, old);
      expect(withReportLock(dir, () => 42)).toBe(42);
      expect(fs.existsSync(lock)).toBe(false);
    } finally {
      fs.rmSync(lock, { force: true });
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('loses no update when two processes write the same report', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keyfall-race-'));
    const mod = pathToFileURL(fileURLToPath(new URL('../../tools/eval/report.ts', import.meta.url))).href;
    const code = `const { updateReport } = await import(${JSON.stringify(mod)});
for (let i = 0; i < 8; i++) updateReport(${JSON.stringify(dir)}, (r) => { r.n = (r.n ?? 0) + 1; });`;
    const run = () => new Promise<number | null>((res) => spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: 'ignore' }).on('close', res));
    try {
      expect(await Promise.all([run(), run()])).toEqual([0, 0]);
      expect((readReport(dir) as Report & { n?: number }).n).toBe(16);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 180000);

  it('writes one line per case and round-trips through JSON', () => {
    const text = stringifyReport(r);
    expect(JSON.parse(text)).toEqual(JSON.parse(JSON.stringify(r)));
    const lines = text.split('\n');
    expect(lines.filter((l) => l.startsWith('   "bili-A": {')).length).toBe(1);
    expect(stringifyReport({ a: [NaN, undefined], b: undefined })).toBe('{\n "a": [\n  null,\n  null\n ]\n}');
  });

  it('fingerprints a source tree', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keyfall-code-'));
    try {
      fs.mkdirSync(path.join(dir, 'sub'));
      fs.writeFileSync(path.join(dir, 'a.ts'), 'export const a = 1;\n');
      fs.writeFileSync(path.join(dir, 'sub', 'b.ts'), 'export const b = 2;\n');
      const h = codeHash(dir);
      expect(h).toMatch(/^[0-9a-f]{8}$/);
      expect(codeHash(dir)).toBe(h);
      const onlyA = codeHash(dir, (rel) => rel === 'a.ts');
      fs.writeFileSync(path.join(dir, 'sub', 'b.ts'), 'export const b = 3;\n');
      expect(codeHash(dir)).not.toBe(h);
      expect(codeHash(dir, (rel) => rel === 'a.ts')).toBe(onlyA);
      expect(codeHash(dir, (rel) => rel.startsWith('sub/'))).not.toBe(onlyA);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    expect(codeHash()).toMatch(/^[0-9a-f]{8}$/);
  });

  it('compares a --learned run with the classical run of its set', () => {
    expect([parentSet('corpus-learned'), parentSet('corpus-v2-learned'), parentSet('avc-480p-learned')]).toEqual(['corpus', 'corpus-v2', 'avc-480p']);
    const learned = { ...caseReport('bili-A', 'hand', notes({ matched: 100, f1: 1, repeated: { count: 10, matched: 9, recall: 0.9 } })), set: 'corpus-learned' };
    const rr: Report = { ...r, corpus: { cases: { ...r.corpus?.cases, 'corpus-learned/bili-A': learned } } };
    expect(acceptance(rr).map((a) => a.measured)).toEqual(acceptance(r).map((a) => a.measured));
    expect(renderMarkdown(rr)).toMatch(/\| corpus-learned \| corpus \| 1280x720 30\.00 fps \| 1\/1 \| 1\.000 \| 0\.990 \| 0\.010 \| .* \| 0\.900 \/ 1\.000 \| same \|/);
  });

  it('adds rows for the web default path and the sound, and leaves the vision rows as they were', () => {
    const check: AudioCheck = { offsetMs: 6, matched: 95, visualOnly: 5, audioOnly: 3, splits: 2, octaveShift: 0, used: true, warnings: [] };
    const pairOf = (f1: number): RealSection => ({ ranAt: '', commit: 'abc', sources: {}, pairs: [{ ref: 'yt', est: 'bili', status: 'ok', f1, alignment: { a: 1, b: 0.003, pairs: 2000, residualMs: { median: 3, p95: 9 }, support: 0.9 } }] });
    const withAudio = (audio: Record<string, CorpusAudioReport>): Report => ({
      ...r,
      corpus: { cases: { 'bili-A': { ...caseReport('bili-A', 'hand', notes({})), audio }, 'mono-F': caseReport('mono-F', 'single', notes({ f1: 0.95, matched: 95, hand: { agreement: null, compared: 0, coverage: 0 } })) } },
      real: pairOf(0.982),
      realLearned: pairOf(0.988),
    });
    const rr = withAudio({ hall: { status: 'ok', engine: 'py', alone: audioAlone(0.97) }, fluid: { status: 'ok', engine: 'py', alone: audioAlone(0.99) } });
    const rows = acceptance(rr);
    const by = (s: string) => rows.find((x) => x.criterion.includes(s));
    expect(by('web default path')).toMatchObject({ pass: true, measured: '0.988 (offset 0.003 s, rate 1.00000)' });
    expect(by('audio alone (hall')).toMatchObject({ pass: undefined, measured: 'pooled 0.970; min 0.970 (bili-A); repeats 0.900 (9/10); 1/2 cases' });
    expect(rows.some((x) => x.criterion.includes('fluid'))).toBe(false);
    for (const k of ['note F1 (pitch', 'onset median', 'repeated-note recall', 'hand agreement']) expect(by(k)).toEqual(acceptance(r).find((x) => x.criterion.includes(k)));
    const md = renderMarkdown(rr);
    expect(md).toContain('## Real videos, web default path (learned segmenter, hybrid re-strikes)');
    expect(md).toContain('## Audio: Transkun transcription of the sound');
    expect(md).toContain('| corpus | bili-A | hall | py | 100 | 0.970 | 0.970 | 0.970 | 8.0 / 20.0 | 6.0 | 9/10 | - | - | - | - |');
    expect(md).toContain('No fused results');
    const fused = withAudio({ hall: { status: 'ok', engine: 'py', alone: audioAlone(0.97), fused: { notes: notes({ f1: 0.99, repeated: { count: 10, matched: 10, recall: 1 } }), check } } });
    expect(acceptance(fused).find((x) => x.criterion.includes('fused'))).toMatchObject({ pass: false, measured: 'pooled 0.990; min 0.990 (bili-A); repeats 1.000 (10/10); 1/2 cases fused' });
    expect(renderMarkdown(fused)).not.toContain('No fused results');
  });

  it('shows the real sound against both paths without a target', () => {
    const heard = (f1: number): RealSourceReport => ({
      name: 'bili', video: { width: 1920, height: 1080, fps: 30, frames: 300, duration: 10, codec: 'h264', matrix: 'bt709' }, ranAt: '', commit: 'abc', code: { vision: 'c0de', score: 'c0de' },
      vision: { status: 'ok' }, score: { status: 'skipped', expected: { fifths: 6, tempo: 80 } },
      audio: { status: 'ok', engine: 'py', alone: { ...audioAlone(f1), appliedOffsetMs: 75 } },
    });
    const section = (f1: number): RealSection => ({ ranAt: '', commit: 'abc', sources: { bili: heard(f1) }, pairs: [] });
    const row = (x: Report) => acceptance(x).find((a) => a.criterion.includes('own sound'));
    expect(row({ ...r, real: section(0.984), realLearned: section(0.99) })).toEqual({
      criterion: "real target: Transkun on each upload's own sound vs its vision notes: onset F1",
      target: 'none: measured only',
      measured: 'classical path: bili 0.984 (A/V 75 ms); web default path: bili 0.990 (A/V 75 ms)',
      pass: undefined,
    });
    expect(row({ ...r, real: section(0.97) })?.measured).toBe('classical path: bili 0.970 (A/V 75 ms)');
    expect(row(r)).toBeUndefined();
  });

  it('lists a derived run in the sound table only where it differs from its parent', () => {
    const withSound = (set: string, audio: CorpusAudioReport): CorpusCaseReport => ({ ...caseReport('bili-A', 'hand', notes({})), set, audio: { hall: audio } });
    const plain: CorpusAudioReport = { status: 'ok', engine: 'py', alone: audioAlone(0.97) };
    const cases = (learned: CorpusAudioReport): Report => ({ ...r, corpus: { cases: { 'corpus/bili-A': withSound('corpus', plain), 'corpus-learned/bili-A': withSound('corpus-learned', learned) } } });
    const md = renderMarkdown(cases(plain));
    expect(md).toContain('| corpus | bili-A | hall | py |');
    expect(md).not.toContain('| corpus-learned | bili-A | hall |');
    expect(renderMarkdown(cases({ ...plain, fused: { notes: notes({}) } }))).toContain('| corpus-learned | bili-A | hall | py |');
    expect(renderMarkdown(cases({ ...plain, alone: audioAlone(0.9) }))).toContain('| corpus-learned | bili-A | hall | py | 100 | 0.900 |');
  });

  it('marks a stub vision stage as failing the corpus criteria', () => {
    const rows = acceptance({ generated: '', commit: '', corpus: { cases: { x: caseReport('x', 'hand', undefined) } } });
    expect(rows[0]).toMatchObject({ pass: false, measured: 'vision stage produced no notes' });
  });
});
