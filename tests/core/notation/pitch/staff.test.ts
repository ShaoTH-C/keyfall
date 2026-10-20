import { describe, expect, it } from 'vitest';
import { assignPitchDetailed } from '../../../../src/core/notation/pitch/index.ts';
import { lookbackTicks } from '../../../../src/core/notation/pitch/index.ts';
import { DEFAULT_STAFF_PARAMS, adaptPriors, assignStaves, handsUsable } from '../../../../src/core/notation/pitch/staff.ts';
import type { StaffNote, StaffParams } from '../../../../src/core/notation/pitch/staff.ts';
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

const BARE: StaffParams = { ...DEFAULT_STAFF_PARAMS, busy: 1, reach: 0, fingers: 0, step: 0, figure: 0, pulse: 0, adapt: 0 };
const split = (ns: StaffNote[], over: Partial<StaffParams>, lookback = 960) => assignStaves(ns, { beatTicks: 960, lookback }, { ...BARE, ...over }).staff;

describe('window costs', () => {
  it('reach: inner notes stay with the hand that can hold them, not with the one still holding a bass octave', () => {
    // Schubert op. 90/3
    const ns = [note(42, 0, null, 2), note(49, 0, null, 2), note(70, 0, null, 2)];
    [58, 61, 66, 61, 58, 61, 66, 61].forEach((p, i) => ns.push(note(p, 0.25 + i * 0.25, null, 0.25)));
    expect(split(ns, { reach: 1 }).slice(3)).toEqual([1, 1, 1, 1, 1, 1, 1, 1]);
    expect(split(ns, { reach: 0 }).slice(3)).toContain(2);
    const close = [note(42, 0, null, 2), note(84, 0, null, 2)];
    [48, 52, 55, 52, 48, 52, 55, 52].forEach((p, i) => close.push(note(p, 0.25 + i * 0.25, null, 0.25)));
    expect(split(close, { reach: 1 }).slice(2)).toEqual([2, 2, 2, 2, 2, 2, 2, 2]);
  });

  it('fingers: a sixth key while five are held goes to the other hand', () => {
    const chord = [40, 43, 47, 50, 52].map((p) => note(p, 0, null, 2));
    const ns = [...chord, note(72, 0, null, 2), note(56, 1, null, 1)];
    expect(split(ns, { fingers: 3 })[6]).toBe(1);
    expect(split(ns, { fingers: 0 })[6]).toBe(2);
    const four = [...chord.slice(1), note(72, 0, null, 2), note(56, 1, null, 1)];
    expect(split(four, { fingers: 3 })[5]).toBe(2);
  });

  it('step: a note a step from a hand\'s recent note follows that hand when the positions lean the other way', () => {
    const ns = [note(48, 0, null, 0.5), note(60, 0.5, null, 0.5), note(67, 0, null, 1), note(62, 1, null, 1)];
    expect(split(ns, { busy: 2, step: 0 })).toEqual([2, 2, 1, 1]);
    expect(split(ns, { busy: 2, step: 0.6 })).toEqual([2, 2, 1, 2]);
    const far = ns.map((n, i) => (i === 3 ? note(65, 1, null, 1) : n));
    expect(split(far, { busy: 2, step: 0.6 })[3]).toBe(1);
  });

  it('figure: the hand that just played a pitch keeps it; after the window the other hand may take it', () => {
    const ns = [note(54, 0, null, 0.5), note(66, 0.5, null, 0.5), note(57, 1, null, 0.5), note(66, 1.5, null, 0.5), note(72, 0, null, 2), note(66, 2, null, 1)];
    const off = split(ns, { busy: 3, figure: 0 });
    expect([off[1], off[3], off[5]]).toEqual([2, 2, 1]);
    const on = split(ns, { busy: 3, figure: 1 });
    expect([on[1], on[3], on[5]]).toEqual([2, 2, 2]);
    const late = ns.map((n, i) => (i === 5 ? note(66, 4, null, 1) : n));
    expect(split(late, { busy: 3, figure: 1 })[5]).toBe(1);
  });

  it('pulse: an onset on a hand\'s steady pulse stays with that hand', () => {
    const ns = [note(48, 0, null, 0.5), note(48, 0.5, null, 0.5), note(70, 0, null, 0.75), note(70, 0.75, null, 0.25), note(60, 1, null, 0.5)];
    expect(split(ns, { pulse: 0 })[4]).toBe(1);
    expect(split(ns, { pulse: 0.5 })[4]).toBe(2);
  });

  function high(): StaffNote[] {
    const ns: StaffNote[] = [];
    for (let bar = 0; bar < 40; bar++) {
      [60, 64, 67, 72, 67, 64, 60, 64].forEach((p, i) => ns.push(note(p, bar * 4 + i / 2, null, 0.5)));
      [79, 81, 83, 84].forEach((p, i) => ns.push(note(p, bar * 4 + i, null, 1)));
    }
    return ns;
  }

  it('adapt: the priors follow a piece whose hands both sit high, and stay put for a single line', () => {
    const pr = adaptPriors(high().map((n) => n.pitch), { ...BARE, adapt: 20 });
    expect(pr.muL).toBeGreaterThan(60);
    expect(pr.muR).toBeGreaterThan(76);
    expect(pr.gain).toBeGreaterThan(0.08);
    const line = Array.from({ length: 96 }, (_, i) => note(60 + ((i * 7) % 25), i, null, 1));
    const one = adaptPriors(line.map((n) => n.pitch), { ...BARE, adapt: 20 });
    expect([one.muL, one.muR]).toEqual([54, 70]);
    expect(one.gain).toBeLessThan(0);
    expect(adaptPriors([60, 72], { ...BARE, adapt: 20 }).muL).toBe(54);
  });

  it('adapt: a note between two high hands goes with the hand its register belongs to', () => {
    const ns = high();
    ns.push(note(70, 160, null, 1), note(60, 160, null, 1), note(82, 160, null, 1));
    const i = ns.length - 3;
    expect(split(ns, { adapt: 0 })[i]).toBe(1);
    expect(split(ns, { adapt: 20 })[i]).toBe(2);
  });

  it('handPrior: a confident outside prior moves notes, an even one changes nothing', () => {
    const ns = [note(48, 0, null, 1), note(72, 0, null, 1), note(62, 1, null, 1), note(64, 2, null, 1)];
    const base = split(ns, {});
    expect(base).toEqual([2, 1, 1, 1]);
    const left = new Float32Array([0.5, 0.5, 0.02, 0.02]);
    expect(assignStaves(ns, { beatTicks: 960, handPrior: left }, { ...BARE, handPrior: 1 }).staff).toEqual([2, 1, 2, 2]);
    const even = new Float32Array([0.5, 0.5, 0.5, 0.5]);
    expect(assignStaves(ns, { beatTicks: 960, handPrior: even }, { ...BARE, handPrior: 1 }).staff).toEqual(base);
    expect(assignStaves(ns, { beatTicks: 960, handPrior: left }, { ...BARE, handPrior: 0 }).staff).toEqual(base);
  });

  it('handPriorPin: a confident prior decides the note, an unsure one leaves it to the costs', () => {
    const ns = [note(48, 0, null, 1), note(72, 0, null, 1), note(62, 1, null, 1), note(64, 2, null, 1)];
    const prior = new Float32Array([0.5, 0.5, 0.1, 0.6]);
    expect(assignStaves(ns, { beatTicks: 960, handPrior: prior }, { ...BARE, handPrior: 0, handPriorPin: 0.3 }).staff).toEqual([2, 1, 2, 1]);
    expect(assignStaves(ns, { beatTicks: 960, handPrior: prior }, { ...BARE, handPrior: 0, handPriorPin: 0 }).staff).toEqual([2, 1, 1, 1]);
    const lean = new Float32Array([0.5, 0.5, 0.35, 0.6]);
    expect(assignStaves(ns, { beatTicks: 960, handPrior: lean }, { ...BARE, handPrior: 0, handPriorPin: 0.3 }).staff).toEqual([2, 1, 1, 1]);
  });

  it('handPriorLabelled: colours are facts, so the prior does not move a labelled note unless asked to', () => {
    const ns = [note(48, 0, 'L', 1), note(72, 0, 'R', 1), note(50, 1, 'L', 1), note(74, 1, 'R', 1), note(62, 2, 'R', 1), note(64, 3, null, 1)];
    const prior = new Float32Array([0.5, 0.5, 0.5, 0.5, 0.02, 0.02]);
    const strong = { ...BARE, handPrior: 8 };
    expect(assignStaves(ns, { beatTicks: 960, handPrior: prior }, strong).staff).toEqual([2, 1, 2, 1, 1, 2]);
    expect(assignStaves(ns, { beatTicks: 960, handPrior: prior }, { ...strong, handPriorLabelled: 1 }).staff).toEqual([2, 1, 2, 1, 2, 2]);
  });

  it('shipped defaults: the prior decides a line around middle C that the costs cannot place, never a coloured note', () => {
    const line = [60, 62, 64, 62, 60, 59, 60, 62].map((p, i) => note(p, i / 2, null, 0.5));
    const up = assignStaves(line, { beatTicks: 960, handPrior: new Float32Array(line.length).fill(0.98) }).staff;
    const down = assignStaves(line, { beatTicks: 960, handPrior: new Float32Array(line.length).fill(0.02) }).staff;
    expect(up.every((s) => s === 1)).toBe(true);
    expect(down.every((s) => s === 2)).toBe(true);
    const coloured = [note(48, 0, 'L', 1), note(72, 0, 'R', 1), note(50, 1, 'L', 1), note(74, 1, 'R', 1), note(62, 2, 'R', 1), note(64, 3, null, 1)];
    const prior = new Float32Array([0.5, 0.5, 0.5, 0.5, 0.02, 0.02]);
    expect(assignStaves(coloured, { beatTicks: 960, handPrior: prior }).staff).toEqual([2, 1, 2, 1, 1, 2]);
  });

  it('lookback: 0.4 s at the opening tempo, within a quarter beat and two beats', () => {
    expect(lookbackTicks({ tempos: [{ tick: 0, bpm: 120 }], beatTicks: 960 })).toBe(768);
    expect(lookbackTicks({ tempos: [{ tick: 0, bpm: 30 }], beatTicks: 960 })).toBe(240);
    expect(lookbackTicks({ tempos: [{ tick: 0, bpm: 400 }], beatTicks: 960 })).toBe(1920);
    expect(lookbackTicks({ tempos: [], beatTicks: 480 })).toBe(480);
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
