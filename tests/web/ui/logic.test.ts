import { describe, expect, it } from 'vitest';
import { detectKeyboard } from '../../../src/core/vision/keyboard.ts';
import { isUncorrected, NO_CORRECTIONS, scaleTempo, toScoreOptions } from '../../../src/web/ui/corrections.ts';
import { calibrationRange, canShift, manualCalibration, PRESETS, shiftCalibration } from '../../../src/web/ui/keys.ts';
import { keyName, signatureText } from '../../../src/web/ui/music.ts';
import { clock, shownPhase } from '../../../src/web/ui/phase.ts';
import { LitHistory } from '../../../src/web/ui/roll.ts';
import { cleanTitle, defaultTitle, fileStem, UNTITLED } from '../../../src/web/ui/title.ts';
import { drawKeyboard } from '../../helpers/images.ts';

describe('cleanTitle', () => {
  it.each([
    ['【钢琴】青夏轨迹 ED「Blue, Summertime Blue.」_哔哩哔哩_bilibili', '青夏轨迹 ED「Blue, Summertime Blue.」'],
    ['夜に駆ける_哔哩哔哩 (゜-゜)つロ 干杯~-bilibili', '夜に駆ける'],
    ['(3) Unravel - Tokyo Ghoul [Piano Tutorial] - YouTube', 'Unravel - Tokyo Ghoul'],
    ['【Synthesia】千本桜（附谱） - 个人 - Microsoft​ Edge', '千本桜'],
    ['Lemon 和另外 2 个页面 - 个人 - Microsoft​ Edge', 'Lemon'],
    ['A - B - Google Chrome', 'A - B'],
    ['yt-kzVKNVEeu7k.mp4', 'yt-kzVKNVEeu7k'],
    ['Gurenge [kzVKNVEeu7k].webm', 'Gurenge'],
    ['\u{1F3B9}钢琴版 小星星✨', '钢琴版 小星星'],
    ['【钢琴】【附谱】', ''],
    ['web-contents-media-stream://12:3', ''],
  ])('%s', (raw, want) => {
    expect(cleanTitle(raw)).toBe(want);
  });

  it('keeps bracketed text that names the piece', () => {
    expect(cleanTitle('【鬼灭之刃】红莲华')).toBe('【鬼灭之刃】红莲华');
  });

  it('falls back to a placeholder', () => {
    expect(defaultTitle(null)).toBe(UNTITLED);
    expect(defaultTitle({ kind: 'capture', label: 'screen:0:0', surface: 'monitor' })).toBe(UNTITLED);
    expect(defaultTitle({ kind: 'file', name: 'demo.mp4', size: 1, duration: 3 })).toBe('demo');
  });

  it('makes Windows-safe file names', () => {
    expect(fileStem('a/b: c?')).toBe('a_b_ c_');
    expect(fileStem(' ... ')).toBe('keyfall');
  });
});

describe('manualCalibration', () => {
  it('matches the auto calibration of a drawn 88-key keyboard', () => {
    const { image, hitY } = drawKeyboard({ width: 1280, height: 720, lowest: 21, highest: 108 });
    const auto = detectKeyboard([image]);
    expect(auto.ok).toBe(true);
    if (!auto.ok) return;
    const man = manualCalibration({ frameWidth: 1280, frameHeight: 720, left: 0, right: 1280, top: hitY, bottom: 720, lowest: 21, highest: 108 });
    expect(man.keys).toHaveLength(88);
    expect(man.keys.map((k) => k.midi)).toEqual(auto.calibration.keys.map((k) => k.midi));
    const ww = man.whiteWidth;
    for (let i = 0; i < 88; i++) {
      const a = auto.calibration.keys[i];
      const m = man.keys[i];
      expect(m.black).toBe(a.black);
      expect(Math.abs((m.x0 + m.x1) / 2 - (a.x0 + a.x1) / 2)).toBeLessThan(0.12 * ww);
      expect(m.lane.x1).toBeGreaterThan(m.lane.x0);
      expect(m.roi.w).toBeGreaterThan(0);
    }
    expect(man.source).toBe('manual');
    expect(man.blackBottomY).toBeGreaterThan(man.hitY);
    expect(man.waterfall.y + man.waterfall.h).toBe(man.hitY);
  });

  it('accepts the corners in either order', () => {
    const a = manualCalibration({ frameWidth: 100, frameHeight: 100, left: 10, right: 90, top: 60, bottom: 90, lowest: 48, highest: 72 });
    const b = manualCalibration({ frameWidth: 100, frameHeight: 100, left: 90, right: 10, top: 90, bottom: 60, lowest: 48, highest: 72 });
    expect(b).toEqual(a);
    expect(calibrationRange(a)).toBe('25 键 C3–C5');
  });

  it('builds every preset', () => {
    for (const p of PRESETS) {
      const c = manualCalibration({ frameWidth: 1920, frameHeight: 1080, left: 0, right: 1920, top: 800, bottom: 1080, lowest: p.lowest, highest: p.highest });
      expect(c.keys).toHaveLength(p.keys);
    }
  });
});

describe('octave shift', () => {
  const cal = manualCalibration({ frameWidth: 100, frameHeight: 100, left: 0, right: 100, top: 60, bottom: 90, lowest: 36, highest: 96 });
  it('moves every key and records the user choice', () => {
    const up = shiftCalibration(cal, 12);
    expect(up.lowest).toBe(48);
    expect(up.keys[0].midi).toBe(48);
    expect(up.keys[0].x0).toBe(cal.keys[0].x0);
    expect(up.rangeConfidence).toBe(1);
    expect(calibrationRange(up)).toBe('61 键 C3–C8');
  });
  it('stays inside the MIDI range', () => {
    expect(canShift(cal, 12)).toBe(true);
    expect(canShift(cal, -36)).toBe(true);
    expect(canShift(cal, -48)).toBe(false);
  });
});

describe('corrections', () => {
  it('sends only what the user changed', () => {
    expect(toScoreOptions('t', NO_CORRECTIONS)).toEqual({ title: 't' });
    expect(isUncorrected(NO_CORRECTIONS)).toBe(true);
    const c = { ...NO_CORRECTIONS, tempoScale: 2 as const, key: { fifths: 6, mode: 'major' as const }, swapHands: true, triplets: 'off' as const };
    expect(toScoreOptions('t', c)).toEqual({ title: 't', tempoScale: 2, keyFifths: 6, mode: 'major', swapHands: true, triplets: 'off' });
    expect(isUncorrected(c)).toBe(false);
  });
  it('steps the tempo scale between 0.5 and 2', () => {
    expect(scaleTempo(1, 'double')).toBe(2);
    expect(scaleTempo(2, 'double')).toBeNull();
    expect(scaleTempo(2, 'halve')).toBe(1);
    expect(scaleTempo(0.5, 'halve')).toBeNull();
  });
});

describe('labels', () => {
  it('names keys', () => {
    expect(keyName(6, 'major')).toBe('F♯ 大调');
    expect(keyName(-3, 'minor')).toBe('c 小调');
    expect(signatureText(6)).toBe('6 个升号');
    expect(signatureText(0)).toBe('无升降号');
  });
  it('shows the live session phase until frames stop', () => {
    expect(shownPhase('decoding', 'tracking')).toBe('tracking');
    expect(shownPhase('decoding', null)).toBe('decoding');
    expect(shownPhase('analyzing', 'tracking')).toBe('analyzing');
    expect(shownPhase(null, null)).toBeNull();
  });
  it('formats clock time', () => {
    expect(clock(0)).toBe('0:00');
    expect(clock(83.9)).toBe('1:23');
  });
});

describe('LitHistory', () => {
  it('keeps the newest rows and resets on a new key count', () => {
    const h = new LitHistory(3);
    for (let i = 1; i <= 5; i++) h.push(Uint8Array.of(i, 0));
    expect(h.size).toBe(3);
    expect(h.row(0)?.[0]).toBe(5);
    expect(h.row(2)?.[0]).toBe(3);
    expect(h.row(3)).toBeNull();
    h.push(Uint8Array.of(9, 9, 9));
    expect(h.size).toBe(1);
    expect(h.row(0)?.length).toBe(3);
  });
});
