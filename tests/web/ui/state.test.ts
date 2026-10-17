import { describe, expect, it } from 'vitest';
import type { ScoreResult, VisionResult } from '../../../src/core/contracts.ts';
import type { FromAnalysis } from '../../../src/web/protocol.ts';
import { NO_CORRECTIONS } from '../../../src/web/ui/corrections.ts';
import type { Corrections } from '../../../src/web/ui/corrections.ts';
import { explainError, explainWarning } from '../../../src/web/ui/explain.ts';
import { pickupBeats } from '../../../src/web/ui/music.ts';
import { CLUSTER_COLORS, LIT_UNKNOWN, litColor } from '../../../src/web/ui/overlay.ts';
import { INITIAL, reduce, scoreStatus } from '../../../src/web/ui/state.ts';
import type { Action, AppState } from '../../../src/web/ui/state.ts';
import { cleanTitle } from '../../../src/web/ui/title.ts';

const vision = { notes: [{ pitch: 60 }], warnings: [] } as unknown as VisionResult;
const score = (musicxml: string, tempo = 96) => ({ musicxml, summary: { tempo }, alternatives: [], warnings: [] }) as unknown as ScoreResult;
const msg = (m: FromAnalysis): Action => ({ type: 'msg', msg: m });
const run = (actions: Action[], from: AppState = reduce(INITIAL, { type: 'begin', kind: 'capture' })) => actions.reduce(reduce, from);
const doubled: Corrections = { ...NO_CORRECTIONS, tempoScale: 2 };
const swapped: Corrections = { ...NO_CORRECTIONS, swapHands: true };

describe('reducer', () => {
  it('keeps a fatal error that came before the result as a note on the results', () => {
    const s = run([msg({ type: 'error', message: 'capture stream failed: gone', detail: 'stack' }), msg({ type: 'vision', result: vision })]);
    expect(s.view).toBe('results');
    expect(s.error).toBeNull();
    expect(s.interrupted).toEqual({ message: 'capture stream failed: gone', detail: 'stack' });
  });

  it('stays busy until every score request has been answered, in order', () => {
    let s = run([msg({ type: 'vision', result: vision }), { type: 'request-score', corrections: doubled }, { type: 'request-score', corrections: swapped }]);
    s = reduce(s, msg({ type: 'score', result: score('A', 192) }));
    expect(s.pending).toEqual([swapped]);
    expect(s.scoredWith).toEqual(doubled);
    expect(scoreStatus(s, null, null).busy).toBe(true);
    s = reduce(s, msg({ type: 'score', result: score('B') }));
    expect(s.pending).toEqual([]);
    expect(s.scoredWith).toEqual(swapped);
  });

  it('drops every pending request on a score error and keeps the stack out of the message', () => {
    let s = run([msg({ type: 'vision', result: vision }), { type: 'request-score', corrections: doubled }, { type: 'request-score', corrections: swapped }]);
    s = reduce(s, msg({ type: 'error', message: 'score: boom', detail: 'Error: boom\n    at x' }));
    expect(s.pending).toEqual([]);
    expect(s.scoreError).toEqual({ message: 'score: boom', detail: 'Error: boom\n    at x' });
    expect(s.error).toBeNull();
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
