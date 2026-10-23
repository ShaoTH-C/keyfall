import { describe, expect, it } from 'vitest';
import { LADDER, needsEncode, scaleTruth, type RungEntry } from '../../tools/eval/ladder.ts';

describe('ladder', () => {
  const truth = {
    notes: [{ pitch: 60, onset: 2, offset: 2.5 }],
    style: { width: 1280, height: 720, speed: 260, fps: 60, lowest: 21 },
    geometry: { width: 1280, height: 720, hit_y: 598, keyboard_height: 122, black_height: 76, white_width: 24.615, keys: { '60': [100, 124.6] as [number, number] } },
  };

  it('scales geometry and speed with the picture, never the note times', () => {
    const t = scaleTruth(truth, [640, 360], null);
    expect(t.geometry.hit_y).toBe(299);
    expect(t.geometry.white_width).toBeCloseTo(12.3075, 6);
    expect(t.geometry.keys['60']).toEqual([50, 62.3]);
    expect(t.style.speed).toBe(130);
    expect(t.style.width).toBe(640);
    expect(t.style.fps).toBe(60);
    expect(t.notes).toEqual(truth.notes);
  });

  it('records a new frame rate', () => {
    expect(scaleTruth(truth, null, 30000 / 1001).style.fps).toBeCloseTo(29.97, 2);
    expect(scaleTruth(truth, null, null).geometry).toEqual(truth.geometry);
  });

  it('encodes a rung again when its source video changed', () => {
    const e: RungEntry = { name: 'bili-E', piece: 'E', style: 'bili', video: 'bili-E.mp4', truth: 'bili-E.truth.json', score: 'piece-E.json', musicxml: 'piece-E.musicxml', source: 'aa' };
    expect(needsEncode(e, true, 'aa', false)).toBe(false);
    expect(needsEncode(e, true, 'bb', false)).toBe(true);
    expect(needsEncode(e, false, 'aa', false)).toBe(true);
    expect(needsEncode(e, true, 'aa', true)).toBe(true);
    expect(needsEncode({ ...e, source: undefined }, true, 'aa', false)).toBe(true);
    expect(needsEncode(undefined, true, 'aa', false)).toBe(true);
  });

  it('has the platform rungs', () => {
    expect(Object.keys(LADDER)).toEqual(expect.arrayContaining(['avc-bili', 'av1-bili', 'avc-480p', 'avc-360p', 'page-840', 'flat-300k', 'ntsc-30']));
  });
});
