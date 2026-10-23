import { describe, expect, it } from 'vitest';
import type { ScoreResult, VisionResult } from '../../../src/core/contracts.ts';
import type { FromAnalysis } from '../../../src/web/protocol.ts';
import { PLAIN } from '../../../src/web/ui/arrange.ts';
import type { ArrangeUi } from '../../../src/web/ui/arrange.ts';
import { NO_CORRECTIONS } from '../../../src/web/ui/corrections.ts';
import type { Corrections } from '../../../src/web/ui/corrections.ts';
import { explainError, explainWarning } from '../../../src/web/ui/explain.ts';
import { pickupBeats } from '../../../src/web/ui/music.ts';
import { CLUSTER_COLORS, LIT_UNKNOWN, litColor } from '../../../src/web/ui/overlay.ts';
import { manualCalibration } from '../../../src/web/ui/keys.ts';
import { assumedTempo, INITIAL, noteCount, originalScore, reduce, scoreStatus, shownXml, tempoAssumed } from '../../../src/web/ui/state.ts';
import type { Action, AppState } from '../../../src/web/ui/state.ts';
import { cleanTitle } from '../../../src/web/ui/title.ts';

const vision = { notes: [{ pitch: 60 }], warnings: [] } as unknown as VisionResult;
const score = (musicxml: string, tempo = 96) => ({ musicxml, summary: { tempo }, alternatives: [], warnings: [] }) as unknown as ScoreResult;
const msg = (m: FromAnalysis): Action => ({ type: 'msg', msg: m });
const run = (actions: Action[], from: AppState = reduce(INITIAL, { type: 'begin', kind: 'capture' })) => actions.reduce(reduce, from);
const doubled: Corrections = { ...NO_CORRECTIONS, tempoScale: 2 };
const swapped: Corrections = { ...NO_CORRECTIONS, swapHands: true };
const ask = (corrections: Corrections, arrange: ArrangeUi = PLAIN, base?: true): Action => ({ type: 'request-score', request: { corrections, arrange, title: '', ...(base ? { base } : {}) } });

describe('reducer', () => {
  it('keeps a fatal error that came before the result as a note on the results', () => {
    const s = run([msg({ type: 'error', message: 'capture stream failed: gone', detail: 'stack' }), msg({ type: 'vision', result: vision })]);
    expect(s.view).toBe('results');
    expect(s.error).toBeNull();
    expect(s.interrupted).toEqual({ message: 'capture stream failed: gone', detail: 'stack' });
  });

  it('keeps the latest live notes for the strip and drops them on reset', () => {
    const n = { key: 40, onset: 1, offset: 1.5, hand: 'L' as const, cluster: 0, confidence: 0.8 };
    let s = run([msg({ type: 'live-notes', notes: [n], t: 2 })]);
    expect(s.liveNotes).toEqual({ notes: [n], t: 2 });
    s = reduce(s, msg({ type: 'live-notes', notes: [], t: 2.5 }));
    expect(s.liveNotes).toEqual({ notes: [], t: 2.5 });
    expect(reduce(s, { type: 'reset' }).liveNotes).toBeNull();
  });

  it('stays busy until every score request has been answered, in order', () => {
    let s = run([msg({ type: 'vision', result: vision }), ask(doubled), ask(swapped)]);
    s = reduce(s, msg({ type: 'score', result: score('A', 192) }));
    expect(s.pending.map((p) => p.corrections)).toEqual([swapped]);
    expect(s.scoredWith.corrections).toEqual(doubled);
    expect(scoreStatus(s, null, null).busy).toBe(true);
    s = reduce(s, msg({ type: 'score', result: score('B') }));
    expect(s.pending).toEqual([]);
    expect(s.scoredWith.corrections).toEqual(swapped);
  });

  it('a failed score request drops only itself; the host goes on with the next one', () => {
    let s = run([msg({ type: 'vision', result: vision }), ask(doubled), ask(swapped)]);
    s = reduce(s, msg({ type: 'error', message: 'score: boom', detail: 'Error: boom\n    at x' }));
    expect(s.pending.map((p) => p.corrections)).toEqual([swapped]);
    expect(s.scoreError).toEqual({ message: 'score: boom', detail: 'Error: boom\n    at x' });
    expect(s.error).toBeNull();
    s = reduce(s, msg({ type: 'score', result: score('B') }));
    expect(s.scoredWith.corrections).toEqual(swapped);
    expect(s.pending).toEqual([]);
  });

  it('a crashed worker answers none of the pending requests', () => {
    let s = run([msg({ type: 'vision', result: vision }), ask(doubled), ask(swapped)]);
    s = reduce(s, msg({ type: 'error', message: '分析线程出错' }));
    expect(s.pending).toEqual([]);
    expect(scoreStatus(s, null, null).busy).toBe(false);
  });

  it('keeps the frame a manual calibration was placed on when the worker sends no preview', () => {
    const preview = { width: 640, height: 360, data: new Uint8ClampedArray(640 * 360 * 4) };
    const cal = { keys: [], frameWidth: 2560, frameHeight: 1440 } as unknown as Extract<FromAnalysis, { type: 'calibration' }>['calibration'];
    const s = run([{ type: 'preview', preview }, msg({ type: 'calibration', calibration: cal, preview: null })]);
    expect(s.preview).toBe(preview);
    expect(s.calibration).toBe(cal);
  });

  it('drops a preview of a differently shaped frame instead of drawing the overlay over it', () => {
    const preview = { width: 640, height: 360, data: new Uint8ClampedArray(640 * 360 * 4) };
    const cal = { keys: [], frameWidth: 1080, frameHeight: 1920 } as unknown as Extract<FromAnalysis, { type: 'calibration' }>['calibration'];
    expect(run([{ type: 'preview', preview }, msg({ type: 'calibration', calibration: cal, preview: null })]).preview).toBeNull();
  });
});

describe('octave set while the notes are read', () => {
  const keyboard = (lowest: number, highest: number) => manualCalibration({ frameWidth: 1280, frameHeight: 720, left: 0, right: 1280, top: 600, bottom: 700, lowest, highest });
  const piano = keyboard(21, 108);
  const result = (calibration: typeof piano) => ({ ...vision, calibration }) as VisionResult;
  const tracked = (actions: Action[]) => run([msg({ type: 'calibration', calibration: piano, preview: null }), ...actions]);

  it('becomes the 整体八度 of the result read on that keyboard, for the first score as well', () => {
    const s = tracked([{ type: 'octave', lowest: 33 }, msg({ type: 'vision', result: result(piano) })]);
    expect(s.octave).toEqual({ lowest: 33, keys: 88 });
    expect(s.corrections.pitchShift).toBe(12);
    expect(s.scoredWith.corrections.pitchShift).toBe(12);
    expect(tracked([{ type: 'octave', lowest: 33 }, msg({ type: 'vision', result: result(keyboard(33, 120)) })]).corrections.pitchShift).toBe(0);
    expect(tracked([{ type: 'octave', lowest: 9 }, msg({ type: 'vision', result: result(piano) })]).corrections.pitchShift).toBe(-12);
  });

  it('is left out when the session read another keyboard size, and forgotten for a keyboard placed by hand', () => {
    expect(tracked([{ type: 'octave', lowest: 33 }, msg({ type: 'vision', result: result(keyboard(36, 96)) })]).corrections.pitchShift).toBe(0);
    const manual = tracked([{ type: 'octave', lowest: 33 }, { type: 'octave', lowest: null }]);
    expect(manual.octave).toBeNull();
    expect(reduce(manual, msg({ type: 'vision', result: result(piano) })).corrections.pitchShift).toBe(0);
  });

  it('needs a keyboard to set it on, and a new run starts without it', () => {
    expect(run([{ type: 'octave', lowest: 33 }]).octave).toBeNull();
    const s = tracked([{ type: 'octave', lowest: 33 }]);
    expect(reduce(s, { type: 'begin', kind: 'capture' }).octave).toBeNull();
  });
});

describe('tempo of a file that wrote none', () => {
  const opened = (trusted: boolean, assumed?: true) =>
    reduce(
      reduce(INITIAL, { type: 'begin', kind: 'score', title: 't', scoreFile: { format: 'musicxml', trusted, base: NO_CORRECTIONS } }),
      msg({ type: 'notes', notes: [{ pitch: 60, onset: 0, offset: 1 }], hints: { hands: 'staves', warnings: [], tempoBpm: 120, ...(assumed ? { tempoAssumed: assumed } : {}) } }),
    );

  it('can be typed in only for a file whose own grid is used', () => {
    expect(tempoAssumed(opened(true, true))).toBe(true);
    expect(tempoAssumed(opened(true))).toBe(false);
    expect(tempoAssumed(opened(false, true))).toBe(false);
    expect(tempoAssumed(run([msg({ type: 'vision', result: vision })]))).toBe(false);
  });

  it('is said as the tempo the grade assumes until the shown score was built with a typed one', () => {
    const asked = reduce(opened(true, true), ask({ ...NO_CORRECTIONS, tempoBpm: 60 }));
    expect(assumedTempo(asked)).toBe(120);
    expect(assumedTempo(reduce(asked, msg({ type: 'score', result: score('A', 60) })))).toBeNull();
    expect(assumedTempo(opened(true))).toBeNull();
    expect(assumedTempo(run([msg({ type: 'vision', result: vision })]))).toBeNull();
  });
});

describe('lit key colours', () => {
  const live = (lit: number[]) => msg({ type: 'live', state: { lit: Uint8Array.from(lit) } as unknown as Extract<FromAnalysis, { type: 'live' }>['state'] });

  it('treats 1 as "colour unknown" until a live state names a cluster', () => {
    let s = run([live([0, 1, 1])]);
    expect(s.clustered).toBe(false);
    expect(litColor(1, s.clustered)).toBe(LIT_UNKNOWN);
    s = run([live([0, 2, 1]), live([0, 1, 0])], s);
    expect(s.clustered).toBe(true);
    expect(litColor(1, s.clustered)).toBe(CLUSTER_COLORS[0]);
    expect(litColor(2, s.clustered)).toBe(CLUSTER_COLORS[1]);
  });
});

describe('scoreStatus', () => {
  const pages = (musicxml: string) => ({ musicxml, svgs: ['<svg/>'] });

  it('is busy while the pages show an older score', () => {
    expect(scoreStatus({ score: score('B'), pending: [] }, pages('A'), null)).toEqual({ busy: true, renderFailed: null });
    expect(scoreStatus({ score: score('B'), pending: [] }, pages('B'), null)).toEqual({ busy: false, renderFailed: null });
  });

  it('stops waiting when the current score failed to render', () => {
    expect(scoreStatus({ score: score('B'), pending: [] }, pages('A'), { musicxml: 'B', message: 'no measures' })).toEqual({ busy: false, renderFailed: 'no measures' });
  });

  it('ignores a failure of an older score', () => {
    expect(scoreStatus({ score: score('C'), pending: [] }, pages('A'), { musicxml: 'B', message: 'no measures' })).toEqual({ busy: true, renderFailed: null });
  });
});

describe('explain', () => {
  it('words known worker errors in Chinese and leaves others alone', () => {
    expect(explainError('no frames were analysed')).toContain('一帧画面也没有分析到');
    expect(explainError('decoding failed: this browser cannot decode hevc video')).toContain('hevc');
    expect(explainError('30 frames in a row failed; first: x')).toContain('连续 30 帧');
    expect(explainError('something new')).toBeNull();
  });

  it('words known warnings and keeps numbers', () => {
    expect(explainWarning('12 notes are far from the rhythm grid')).toBe('12 个音离节拍网格较远，这些地方的节奏可能不准。');
    expect(explainWarning('frame size changed 1 times (last 2560x1440)')).toBe('画面尺寸变了 1 次（最后是 2560×1440）。');
    expect(explainWarning('timing looks like a human performance: check the beats and bar lines')).toContain('真人演奏');
    expect(explainWarning('a brand new warning')).toBe('a brand new warning');
  });
});

describe('pickup length', () => {
  it('counts beats of the metre, not quarters', () => {
    expect(pickupBeats(1, [4, 4])).toBe(1);
    expect(pickupBeats(1.5, [6, 8])).toBe(1);
    expect(pickupBeats(0.5, [3, 8])).toBe(1);
    expect(pickupBeats(1, [2, 2])).toBe(0.5);
  });
});

describe('cleanTitle tags', () => {
  it('drops a 〔谱〕 tag', () => {
    expect(cleanTitle('〔谱〕青夏轨迹 ED - Blue, Summertime Blue._哔哩哔哩_bilibili')).toBe('青夏轨迹 ED - Blue, Summertime Blue.');
  });
});

describe('imported score flow', () => {
  const hints = { hands: 'tracks', warnings: ['ignored 2 percussion notes'] } as const;
  const keyed: Corrections = { ...NO_CORRECTIONS, key: { fifths: 6, mode: 'major' } };
  const opened = () => reduce(INITIAL, { type: 'begin', kind: 'score', title: '梨落', scoreFile: { format: 'midi', trusted: true, base: keyed } });

  it('goes straight to the results with the corrections the file gave', () => {
    const s = opened();
    expect(s.view).toBe('results');
    expect(s.corrections).toEqual(keyed);
    expect(s.scoredWith.corrections).toEqual(keyed);
    expect(s.scoreFile?.trusted).toBe(true);
  });

  it('keeps the chosen title when the worker names the file, and takes the notes', () => {
    let s = reduce(opened(), msg({ type: 'source', info: { kind: 'score', name: 'track01.mid', size: 10, format: 'midi' } }));
    expect(s.title).toBe('梨落');
    s = reduce(s, msg({ type: 'notes', notes: [{ pitch: 60, onset: 0, offset: 1 }], hints: { ...hints, warnings: [] } }));
    expect(s.imported?.notes).toHaveLength(1);
    expect(s.view).toBe('results');
    expect(noteCount(s)).toBe(1);
  });

  it('treats an error after the notes as a score error, not a failed analysis', () => {
    let s = reduce(opened(), msg({ type: 'notes', notes: [{ pitch: 60, onset: 0, offset: 1 }], hints: { ...hints, warnings: [] } }));
    s = run([ask(keyed), msg({ type: 'error', message: 'score: boom' })], s);
    expect(s.error).toBeNull();
    expect(s.scoreError?.message).toBe('score: boom');
    expect(s.pending).toEqual([]);
  });

  it('an error before the notes is fatal and shown on the results page', () => {
    const s = reduce(opened(), msg({ type: 'error', message: 'start-notes: bad' }));
    expect(s.error?.message).toBe('start-notes: bad');
    expect(s.view).toBe('results');
  });
});

describe('arrangement in the request queue', () => {
  const easy: ArrangeUi = { ...PLAIN, level: 3 };
  const easier: ArrangeUi = { ...PLAIN, level: 4, user: [{ id: 5, op: 'omit' }] };
  const withNotes = () => run([msg({ type: 'vision', result: vision })]);

  it('a reply carries the arrangement its request was sent with', () => {
    let s = run([{ type: 'arrange', arrange: easy }, ask(NO_CORRECTIONS, easy), { type: 'arrange', arrange: easier }, ask(NO_CORRECTIONS, easier)], withNotes());
    s = reduce(s, msg({ type: 'score', result: score('A') }));
    expect(s.scoredWith.arrange).toBe(easy);
    expect(s.arrange).toBe(easier);
    expect(scoreStatus(s, null, null).busy).toBe(true);
    s = reduce(s, msg({ type: 'score', result: score('B') }));
    expect(s.scoredWith.arrange).toBe(easier);
    expect(s.pending).toEqual([]);
  });

  it('undo and redo walk the arrangement history; a new change drops the redo side', () => {
    let s = run([{ type: 'arrange', arrange: easy }, { type: 'arrange', arrange: easier }], withNotes());
    s = reduce(s, { type: 'undo' });
    expect(s.arrange).toBe(easy);
    s = reduce(s, { type: 'undo' });
    expect(s.arrange).toBe(PLAIN);
    expect(reduce(s, { type: 'undo' })).toBe(s);
    s = reduce(s, { type: 'redo' });
    expect(s.arrange).toBe(easy);
    s = reduce(s, { type: 'arrange', arrange: { ...PLAIN, level: 1 } });
    expect(s.history.future).toEqual([]);
    expect(s.history.past).toEqual([PLAIN, easy]);
  });

  it('a new analysis starts without the previous arrangement', () => {
    const s = run([{ type: 'arrange', arrange: easier }, { type: 'diff', on: true }], withNotes());
    const next = reduce(s, { type: 'begin', kind: 'file' });
    expect(next.arrange).toBe(PLAIN);
    expect(next.history.past).toEqual([]);
    expect(next.diff).toBe(false);
  });
});

describe('grey view and the original score', () => {
  const easy: ArrangeUi = { ...PLAIN, level: 3 };
  const reply = (musicxml: string) => ({ ...score(musicxml), arrangement: { diffMusicxml: `D-${musicxml}`, omitted: [3], edits: [] } }) as unknown as ScoreResult;
  const withNotes = () => run([msg({ type: 'vision', result: vision })]);

  it('a plain reply is also the original; a simplified one keeps it; a base reply only sets it', () => {
    let s = run([ask(NO_CORRECTIONS), msg({ type: 'score', result: reply('P') })], withNotes());
    expect(s.base?.score.musicxml).toBe('P');
    s = run([ask(NO_CORRECTIONS, easy), msg({ type: 'score', result: reply('E') })], s);
    expect(s.score?.musicxml).toBe('E');
    expect(s.base?.score.musicxml).toBe('P');
    expect(originalScore(s)?.musicxml).toBe('P');
    s = run([ask(doubled, easy), ask(doubled, PLAIN, true), msg({ type: 'score', result: reply('E2') }), msg({ type: 'score', result: reply('B2') })], s);
    expect(s.score?.musicxml).toBe('E2');
    expect(s.scoredWith.corrections).toEqual(doubled);
    expect(s.base?.score.musicxml).toBe('B2');
    expect(originalScore(s)?.musicxml).toBe('B2');
  });

  it('the grey view draws a simplified score on its original, waits for one on its way, else falls back', () => {
    let s = run([ask(NO_CORRECTIONS), msg({ type: 'score', result: reply('P') }), ask(NO_CORRECTIONS, easy), msg({ type: 'score', result: reply('E') })], withNotes());
    expect(shownXml(s)).toBe('E');
    s = reduce(s, { type: 'diff', on: true });
    expect(shownXml(s)).toBe('P');
    s = run([ask(swapped, easy), msg({ type: 'score', result: reply('E3') })], s);
    expect(shownXml(s)).toBe('D-E3');
    s = reduce(s, ask(swapped, PLAIN, true));
    expect(shownXml(s)).toBeNull();
    s = reduce(s, msg({ type: 'score', result: reply('B3') }));
    expect(shownXml(s)).toBe('B3');
  });

  it('a plain score shows as it is in the grey view', () => {
    const s = run([ask(NO_CORRECTIONS), msg({ type: 'score', result: reply('P') }), { type: 'diff', on: true }], withNotes());
    expect(shownXml(s)).toBe('P');
    expect(originalScore(s)).toBeNull();
  });

  it('an original on its way holds up only the grey view', () => {
    const s = run([ask(NO_CORRECTIONS, easy), msg({ type: 'score', result: reply('E') }), ask(NO_CORRECTIONS, PLAIN, true)], withNotes());
    const pages = { musicxml: 'E', svgs: ['<svg/>'] };
    expect(scoreStatus(s, pages, null).busy).toBe(false);
    expect(scoreStatus({ ...s, diff: true }, pages, null).busy).toBe(true);
  });

  it('an original queued after a request that failed still arrives as the original, not as the shown score', () => {
    const up: ArrangeUi = { ...PLAIN, level: 3, transpose: 1 };
    let s = run([ask(NO_CORRECTIONS), msg({ type: 'score', result: reply('P') })], withNotes());
    s = run([{ type: 'arrange', arrange: up }, ask(NO_CORRECTIONS, up), ask(NO_CORRECTIONS, { ...PLAIN, transpose: 1 }, true)], s);
    s = reduce(s, msg({ type: 'error', message: 'score: arrange failed' }));
    s = reduce(s, msg({ type: 'score', result: reply('B1') }));
    expect(s.score?.musicxml).toBe('P');
    expect(s.scoredWith.arrange).toBe(PLAIN);
    expect(s.base?.score.musicxml).toBe('B1');
    expect(s.scoreError?.message).toBe('score: arrange failed');
    expect(s.pending).toEqual([]);
  });

  it('a render failure counts for what the pages should show', () => {
    const s = run([ask(NO_CORRECTIONS), msg({ type: 'score', result: reply('P') })], withNotes());
    expect(scoreStatus(s, { musicxml: 'old', svgs: [] }, { musicxml: 'P', message: 'x' })).toEqual({ busy: false, renderFailed: 'x' });
  });
});
