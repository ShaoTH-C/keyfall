import { describe, expect, it } from 'vitest';
import { assignPitchDetailed } from '../../../../src/core/notation/pitch/index.ts';
import { assignStaves, handsUsable } from '../../../../src/core/notation/pitch/staff.ts';
import type { StaffNote } from '../../../../src/core/notation/pitch/staff.ts';
import { rhythm } from './build.ts';
import type { N } from './build.ts';

const note = (pitch: number, beat: number, hand: 'L' | 'R' | null = null, dur = 1): StaffNote => ({ pitch, start: beat * 960, end: (beat + dur) * 960, hand });

function twoHands(): N[] {
  const out: N[] = [];
  for (let bar = 0; bar < 8; bar++) {
    [48, 55, 60, 64, 60, 55, 52, 55].forEach((p, i) => out.push([p, bar * 4 + i / 2, 0.5, 'L']));
    [72, 74, 76, 67].forEach((p, i) => out.push([p - (bar % 2) * 2, bar * 4 + i, 1, 'R']));
  }
  return out;
}

describe('assignStaves', () => {
  it('puts right-hand notes on staff 1 and left-hand notes on staff 2', () => {
    const r = assignStaves([note(72, 0, 'R'), note(48, 0, 'L'), note(62, 1, 'R'), note(57, 1, 'L'), note(76, 2, 'R'), note(43, 2, 'L')], { beatTicks: 960 });
    expect(r.source).toBe('hands');
    expect(r.staff).toEqual([1, 2, 1, 2, 1, 2]);
  });

  it('overrides colours only where they ask too much: both hands leaping an octave or more to cross', () => {
    const r = assignStaves([note(72, 0, 'R'), note(48, 0, 'L'), note(55, 1, 'R'), note(60, 1, 'L'), note(76, 2, 'R'), note(43, 2, 'L')], { beatTicks: 960 });
    expect(r.staff).toEqual([1, 2, 2, 2, 1, 2]);
  });

  it('separates two hands without labels, including a left hand that reaches E4', () => {
    const ns = twoHands();
    const r = rhythm(ns, { hands: false });
    const st = assignStaves(r.notes, { beatTicks: 960 });
    expect(st.source).toBe('model');
    const ok = st.staff.filter((s, i) => s === (ns[i][3] === 'R' ? 1 : 2)).length;
    expect(ok / ns.length).toBeGreaterThan(0.95);
  });

  it('undoes a colour cluster that holds notes of both hands', () => {
    const ns: N[] = [];
    for (let bar = 0; bar < 8; bar++) {
      for (const p of [[48, 52, 55], [41, 48, 53], [43, 47, 50], [48, 52, 55]][bar % 4]) ns.push([p, bar * 4, 2, 'L'], [p, bar * 4 + 2, 2, 'L']);
      [76, 74, 72, 74].forEach((p, i) => ns.push([p + (bar % 2), bar * 4 + i, 1, 'R']));
    }
    const seen = ns.map(([p, s, d, h]): N => [p, s, d, h === 'L' && s >= 8 && s < 24 ? 'R' : h]);
    const st = assignStaves(rhythm(seen).notes, { beatTicks: 960 });
    expect(st.source).toBe('hands');
    expect(st.staff).toEqual(ns.map((n) => (n[3] === 'R' ? 1 : 2)));
  });

  it('keeps a left-hand tenth and a crossing that the colours support', () => {
    const tenth = [note(40, 0, 'L'), note(47, 0, 'L'), note(52, 0, 'L'), note(56, 0, 'L'), note(68, 0, 'R'), note(71, 1, 'R'), note(76, 2, 'R')];
    expect(assignStaves(tenth, { beatTicks: 960 }).staff).toEqual([2, 2, 2, 2, 1, 1, 1]);
    const crossed = [note(55, 0, 'L'), note(64, 0, 'R'), note(60, 1, 'R'), note(64, 1, 'L'), note(55, 2, 'L'), note(64, 2, 'R')];
    expect(assignStaves(crossed, { beatTicks: 960 }).staff).toEqual([2, 1, 1, 2, 2, 1]);
  });

  it('uses a fixed split point when one is given', () => {
    const r = assignStaves([note(59, 0), note(60, 0), note(61, 1)], { split: 60, beatTicks: 960 });
    expect(r.source).toBe('split');
    expect(r.staff).toEqual([2, 1, 1]);
  });

  it('labels unlabelled notes from their neighbours when most notes have hands', () => {
    const ns = [note(48, 0, 'L'), note(72, 0, 'R'), note(50, 1, 'L'), note(74, 1, 'R'), note(52, 2, null), note(76, 2, 'R'), note(53, 3, 'L'), note(77, 3, null)];
    expect(assignStaves(ns, { beatTicks: 960 }).staff).toEqual([2, 1, 2, 1, 2, 1, 2, 1]);
  });

  it('distrusts labels with the left hand above the right or a single colour', () => {
    expect(handsUsable([note(72, 0, 'L'), note(74, 1, 'L'), note(48, 0, 'R'), note(50, 1, 'R')]).ok).toBe(false);
    expect(handsUsable([note(72, 0, 'R'), note(74, 1, 'R'), note(48, 0, 'R')]).ok).toBe(false);
    const r = assignStaves([note(72, 0, 'L'), note(74, 1, 'L'), note(48, 0, 'R'), note(50, 1, 'R')], { beatTicks: 960 });
    expect(r.staff).toEqual([1, 1, 2, 2]);
    expect(r.warnings.length).toBe(1);
  });
});

describe('staves in the score model', () => {
  it('swaps the staves on request', () => {
    const r = rhythm([[48, 0, 4, 'L'], [72, 0, 4, 'R']]);
    const m = assignPitchDetailed(r, { title: 't', swapHands: true }).model;
    expect(m.notes.map((q) => [q.pitch, q.staff]).sort((a, b) => a[0] - b[0])).toEqual([
      [48, 1],
      [72, 2],
    ]);
  });
});
