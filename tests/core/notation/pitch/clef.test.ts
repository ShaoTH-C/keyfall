import { describe, expect, it } from 'vitest';
import { assignPitch } from '../../../../src/core/notation/pitch/index.ts';
import { ledgerLines, ottavas } from '../../../../src/core/notation/pitch/clef.ts';
import type { ClefNote, Sign } from '../../../../src/core/notation/pitch/clef.ts';
import { rhythm } from './build.ts';
import type { N } from './build.ts';
import { REAL, realModel } from './real-bars.ts';

const BAR = 3840;

function piece(bars: number, rh: (bar: number) => number[], lhPitches = [36, 43, 48]): N[] {
  const out: N[] = [];
  for (let b = 0; b < bars; b++) {
    for (const p of lhPitches) out.push([p, b * 4, 4, 'L']);
    rh(b).forEach((p, i) => out.push([p, b * 4 + i, 1, 'R']));
  }
  return out;
}

describe('ledgerLines', () => {
  it('counts ledger lines from the staff position', () => {
    expect(ledgerLines(28, 'G')).toBe(1); // C4
    expect(ledgerLines(26, 'G')).toBe(2); // A3
    expect(ledgerLines(40, 'G')).toBe(1); // A5
    expect(ledgerLines(28, 'F')).toBe(1); // C4
    expect(ledgerLines(14, 'F')).toBe(2); // C2
    expect(ledgerLines(33, 'G')).toBe(0);
  });
});

describe('clefs', () => {
  it('starts both staves with their home clef at the first bar', () => {
    const m = assignPitch(rhythm(piece(4, () => [72, 74, 76, 77])), { title: 't' });
    expect(m.clefs).toEqual([
      { staff: 1, tick: 0, sign: 'G' },
      { staff: 2, tick: 0, sign: 'F' },
    ]);
  });

  it('keeps the home clef on a staff with no notes', () => {
    const melody: N[] = [72, 74, 76, 77, 79, 77, 76, 74].map((p, i) => [p, i, 1, 'R']);
    for (const hands of [true, false]) {
      expect(assignPitch(rhythm(melody, { hands }), { title: 't' }).clefs).toEqual([
        { staff: 1, tick: 0, sign: 'G' },
        { staff: 2, tick: 0, sign: 'F' },
      ]);
    }
    const bass: N[] = [36, 38, 40, 41].map((p, i) => [p, i, 1, null]);
    expect(assignPitch(rhythm(bass), { title: 't' }).clefs.map((c) => c.sign)).toEqual(['G', 'F']);
  });

  it('switches the right hand to bass clef at a bar start for a low passage and back', () => {
    const low = [45, 43, 41, 40];
    const m = assignPitch(rhythm(piece(8, (b) => (b >= 3 && b < 6 ? low : [72, 74, 76, 77]), [24, 31])), { title: 't' });
    const rh = m.clefs.filter((c) => c.staff === 1);
    expect(rh).toEqual([
      { staff: 1, tick: 0, sign: 'G' },
      { staff: 1, tick: 3 * BAR, sign: 'F' },
      { staff: 1, tick: 6 * BAR, sign: 'G' },
    ]);
  });

  it('keeps ledger lines for one moderately low bar instead of churning', () => {
    const m = assignPitch(rhythm(piece(6, (b) => (b === 2 ? [57, 55, 57, 59] : [72, 74, 76, 77]))), { title: 't' });
    expect(m.clefs.filter((c) => c.staff === 1)).toEqual([{ staff: 1, tick: 0, sign: 'G' }]);
  });

  it('starts the clef at the pickup bar', () => {
    const ns = piece(4, () => [72, 74, 76, 77]);
    ns.push([71, -1, 1, 'R']);
    const m = assignPitch(rhythm(ns, { pickupQ: 1 }), { title: 't' });
    expect(m.clefs.every((c) => c.tick === -960)).toBe(true);
    expect(m.pickupTicks).toBe(960);
  });
});

describe('ottavas', () => {
  it('puts whole bars of a very high single-voice line under 8va', () => {
    const m = assignPitch(rhythm(piece(6, (b) => (b === 2 || b === 3 ? [91, 93, 96, 93] : [72, 74, 76, 77]))), { title: 't' });
    expect(m.ottavas).toEqual([{ staff: 1, start: 2 * BAR, end: 4 * BAR, shift: 8 }]);
  });

  it('extends over neighbouring high bars and leaves moderate passages alone', () => {
    const m = assignPitch(rhythm(piece(6, (b) => (b === 2 ? [86, 88, 89, 88] : b === 3 ? [91, 93, 96, 93] : [72, 74, 76, 77]))), { title: 't' });
    expect(m.ottavas).toEqual([{ staff: 1, start: 2 * BAR, end: 4 * BAR, shift: 8 }]);
    const plain = assignPitch(rhythm(piece(6, () => [84, 86, 88, 89])), { title: 't' });
    expect(plain.ottavas).toEqual([]);
  });

  it('shifts one high bar that reaches C7 even when its lowest note is under G5', () => {
    const m = assignPitch(rhythm(piece(5, (b) => (b === 2 ? [78, 88, 97, 92] : [72, 74, 76, 77]))), { title: 't' });
    expect(m.ottavas).toEqual([{ staff: 1, start: 2 * BAR, end: 3 * BAR, shift: 8 }]);
  });

  it('skips bars with two voices', () => {
    const twoVoices = piece(4, (b) => (b === 1 ? [91, 93, 96, 93] : [72, 74, 76, 77]));
    twoVoices.push([84, 4, 4, 'R']);
    expect(assignPitch(rhythm(twoVoices), { title: 't' }).ottavas).toEqual([]);
  });

  it('extends over the bar a note is tied into when its ledger lines fall too, else drops the span', () => {
    const over = (ns: N[]) => [...ns.filter((n) => !(n[3] === 'R' && (n[1] === 7 || n[1] === 8))), [93, 7, 2, 'R'] as N];
    const tied = over(piece(4, (b) => (b === 1 ? [91, 93, 96, 93] : [72, 74, 76, 77])));
    expect(assignPitch(rhythm(tied), { title: 't' }).ottavas).toEqual([{ staff: 1, start: BAR, end: 3 * BAR, shift: 8 }]);
    const low = over(piece(4, (b) => (b === 1 ? [91, 93, 96, 93] : b === 2 ? [60, 62, 64, 65] : [72, 74, 76, 77])));
    expect(assignPitch(rhythm(low), { title: 't' }).ottavas).toEqual([]);
  });

  it('shifts a bar with two notes four ledger lines out on its own unless another note lands past two on the wrong side', () => {
    const rh: N[] = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => [72 + (i % 4) * 2, i, 1, 'R']);
    const lh: N[] = [[30, 4, 0.5, 'L'], [42, 4, 0.5, 'L'], [30, 4.5, 0.5, 'L'], [32, 5, 1, 'L'], [44, 5, 1, 'L'], [34, 6, 1, 'L'], [46, 6, 1, 'L'], [37, 7, 1, 'L']];
    const first: N[] = [[48, 0, 4, 'L']];
    expect(assignPitch(rhythm([...rh, ...first, ...lh]), { title: 't' }).ottavas).toEqual([{ staff: 2, start: BAR, end: 2 * BAR, shift: -8 }]);
    const chord: N[] = [[56, 6, 1, 'L'], [61, 6, 1, 'L']];
    expect(assignPitch(rhythm([...rh, ...first, ...lh, ...chord]), { title: 't' }).ottavas).toEqual([]);
    const one = lh.filter((n) => n[0] !== 30 || n[1] === 4);
    expect(assignPitch(rhythm([...rh, ...first, ...one]), { title: 't' }).ottavas).toEqual([]);
  });

  it('shifts two-voice bars only with the twoVoices option', () => {
    const at = (b: number, q: number) => b * BAR + q * 960;
    const notes: ClefNote[] = [];
    for (let b = 0; b < 3; b++) {
      const ps = b === 1 ? [91, 93, 96, 93] : [72, 74, 76, 77];
      ps.forEach((p, i) => notes.push({ staff: 1, voice: 1, pitch: p, start: at(b, i), end: at(b, i + 1), pos: 0 }));
    }
    notes.push({ staff: 1, voice: 2, pitch: 84, start: at(1, 0), end: at(1, 2), pos: 0 });
    const grid = { starts: [0, BAR, 2 * BAR, 3 * BAR] };
    const clefs: Record<1 | 2, Sign[]> = { 1: ['G', 'G', 'G'], 2: ['F', 'F', 'F'] };
    expect(ottavas(notes, grid, clefs)).toEqual([]);
    expect(ottavas(notes, grid, clefs, { twoVoices: true })).toEqual([{ staff: 1, start: BAR, end: 2 * BAR, shift: 8 }]);
  });

  describe.skipIf(!REAL.length)('real target (score review 2026-10-18, findings 1 and 11)', () => {
    for (const { name } of REAL) {
      it(`${name}: 8va over bars 94-95, 8vb over bars 22 and 93, nothing else`, () => {
        const m = realModel(name);
        const spans = m.ottavas.map((o) => [o.staff, o.start / BAR + 1, o.end / BAR, o.shift]);
        expect(spans).toEqual([[1, 94, 95, 8], [2, 22, 22, -8], [2, 93, 93, -8]]);
        for (const o of m.ottavas) expect(m.notes.some((n) => n.staff === o.staff && n.voice === 2 && n.start < o.end && n.end > o.start)).toBe(false);
      });
    }
  });

  it('uses 8vb for a very low bass line', () => {
    const ns: N[] = [];
    for (let b = 0; b < 4; b++) {
      [72, 74, 76, 77].forEach((p, i) => ns.push([p, b * 4 + i, 1, 'R']));
      (b === 1 ? [28, 31, 29, 26] : [48, 52, 55, 52]).forEach((p, i) => ns.push([p, b * 4 + i, 1, 'L']));
    }
    expect(assignPitch(rhythm(ns), { title: 't' }).ottavas).toEqual([{ staff: 2, start: BAR, end: 2 * BAR, shift: -8 }]);
  });
});
