import { TPQ, type QNote, type ScoreModel, type Spelling } from '../../../../src/core/contracts.ts';

export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const METRES: [number, number][] = [[4, 4], [3, 4], [2, 4], [6, 8], [12, 8], [2, 2], [3, 8], [5, 4], [9, 8]];
const STEPS: Spelling['step'][] = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
const PC = [0, 2, 4, 5, 7, 9, 11];

export function randomModel(seed: number): ScoreModel {
  const r = rng(seed);
  const pick = <T>(xs: T[]) => xs[Math.floor(r() * xs.length)];
  const [num, den] = pick(METRES);
  const unit = (4 * TPQ) / den;
  const bar = num * unit;
  const compound = den >= 8 && num % 3 === 0 && num > 3;
  const beat = compound ? 3 * unit : unit;
  const pickup = r() < 0.3 ? Math.max(unit, Math.floor((r() * bar) / unit) * unit) % bar : 0;
  const bars = 2 + Math.floor(r() * 4);
  const end = bars * bar;
  const fifths = Math.floor(r() * 15) - 7;
  const notes: QNote[] = [];

  const spell = (pitch: number): Spelling => {
    const options: Spelling[] = [];
    for (const alter of [-2, -1, 0, 1, 2] as const) {
      const i = PC.indexOf((((pitch - alter) % 12) + 12) % 12);
      if (i >= 0 && (Math.abs(alter) < 2 || r() < 0.2)) options.push({ step: STEPS[i], alter, octave: Math.floor((pitch - alter) / 12) - 1 });
    }
    return pick(options);
  };

  const values = compound ? [unit / 2, unit, unit, 2 * unit, 3 * unit, 6 * unit] : [unit / 4, unit / 2, unit / 2, unit, unit, 1.5 * unit, 2 * unit, 3 * unit, 4 * unit];
  for (const staff of [1, 2] as const) {
    let t = -pickup;
    const lo = staff === 1 ? 62 : 38;
    while (t < end) {
      if (!compound && r() < 0.12 && t % beat === 0 && t + beat <= end) {
        const parts = r() < 0.5 ? 3 : 6;
        for (let k = 0; k < parts; k++) {
          const p = lo + Math.floor(r() * 18);
          if (r() > 0.15) notes.push({ id: 0, pitch: p, start: t + (k * beat) / parts, end: t + ((k + 1) * beat) / parts, staff, voice: 1, velocity: 70, spelling: spell(p) });
        }
        t += beat;
        continue;
      }
      const d = Math.min(pick(values), end - t);
      if (r() > 0.15) {
        const size = r() < 0.3 ? 1 + Math.floor(r() * 3) : 1;
        for (let k = 0; k < size; k++) {
          const p = lo + Math.floor(r() * 20);
          notes.push({ id: 0, pitch: p, start: t, end: t + d, staff, voice: 1, velocity: 40 + Math.floor(r() * 80), spelling: spell(p) });
        }
      }
      t += d;
    }
    if (staff === 1 && r() < 0.5) {
      for (let s = 0; s + 2 * beat <= end; s += 2 * beat) {
        if (r() < 0.4) {
          const p = 55 + Math.floor(r() * 8);
          notes.push({ id: 0, pitch: p, start: s, end: s + 2 * beat, staff: 1, voice: 2, velocity: 60, spelling: spell(p) });
        }
      }
    }
  }
  const m: ScoreModel = {
    title: `random ${seed}`,
    timeSignature: [num, den],
    pickupTicks: pickup,
    measures: bars + (pickup ? 1 : 0),
    tempos: [{ tick: -pickup, bpm: 60 + Math.floor(r() * 100) }],
    keys: [{ tick: -pickup, fifths, mode: r() < 0.3 ? 'minor' : 'major' }],
    notes: notes.map((x, i) => ({ ...x, id: i })),
    clefs: [
      { staff: 1, tick: -pickup, sign: 'G' },
      { staff: 2, tick: -pickup, sign: 'F' },
    ],
    ottavas: [],
  };
  if (bars > 2 && r() < 0.4) m.clefs.push({ staff: 2, tick: bar, sign: 'G' }, { staff: 2, tick: 2 * bar, sign: 'F' });
  if (bars > 2 && r() < 0.3) m.keys.push({ tick: 2 * bar, fifths: Math.floor(r() * 15) - 7, mode: 'major' });
  if (r() < 0.3) m.tempos.push({ tick: bar + beat, bpm: m.tempos[0].bpm * (r() < 0.5 ? 0.8 : 1.01) });
  if (r() < 0.3) m.ottavas.push({ staff: 1, start: 0, end: bar, shift: 8 });
  return m;
}

export function markedModel(seed: number): ScoreModel {
  const m = randomModel(seed);
  const r = rng(seed * 104729);
  const pick = <T>(xs: T[]) => xs[Math.floor(r() * xs.length)];
  const [num, den] = m.timeSignature;
  const bar = (num * 4 * TPQ) / den;
  const end = Math.max(0, ...m.notes.map((x) => x.end));
  const tick = () => -m.pickupTicks + Math.floor((r() * (end + m.pickupTicks)) / (TPQ / 2)) * (TPQ / 2);
  const notes = [...m.notes].sort((a, b) => a.start - b.start);
  const slurs: ScoreModel['slurs'] = [];
  for (let k = 0; k < 12; k++) {
    const a = pick(notes);
    const later = notes.filter((x) => x.staff === a.staff && x.voice === a.voice && x.start > a.start);
    if (later.length && r() < 0.8) slurs.push({ from: a.id, to: pick(later.slice(0, 6)).id });
    else slurs.push({ from: a.id, to: r() < 0.5 ? pick(notes).id : 9999 });
  }
  const levels: NonNullable<ScoreModel['dynamics']>[number]['level'][] = ['pp', 'p', 'mp', 'mf', 'f', 'ff'];
  const dynamics = Array.from({ length: 4 }, () => ({ tick: tick(), level: pick(levels) }));
  const wedges: ScoreModel['wedges'] = [];
  for (let k = 0; k < 4; k++) {
    const s = tick();
    wedges.push({ start: s, end: s + Math.floor(r() * 2 * bar), kind: r() < 0.5 ? 'crescendo' : 'diminuendo' });
  }
  const pedals: ScoreModel['pedals'] = [];
  for (let t = -m.pickupTicks; t < end; ) {
    const len = Math.max(TPQ / 2, Math.floor((r() * bar) / (TPQ / 2)) * (TPQ / 2));
    if (r() < 0.7) pedals.push({ start: t, end: t + len });
    t += len;
  }
  const articulations = notes.filter(() => r() < 0.25).map((x) => ({ id: x.id, kind: pick(['staccato', 'accent', 'tenuto'] as const) }));
  const arpeggios: ScoreModel['arpeggios'] = [];
  for (const a of notes.filter(() => r() < 0.3)) {
    const ids = notes.filter((x) => x.start === a.start && x.staff === a.staff && x.voice === a.voice).map((x) => x.id);
    if (ids.length > 1) arpeggios.push({ ids });
  }
  const sections = [{ tick: 0, label: 'A' }, { tick: 2 * bar, label: 'B' }].filter(() => r() < 0.5);
  return { ...m, title: `marked ${seed}`, slurs, dynamics, wedges, pedals, articulations, arpeggios, sections };
}

export function roughModel(seed: number): ScoreModel {
  const r = rng(seed * 7919);
  const [num, den] = METRES[Math.floor(r() * METRES.length)];
  const bar = (num * 4 * TPQ) / den;
  const pickup = r() < 0.5 ? Math.floor(r() * bar) : 0;
  const grids = [1, 7, 120, 160, 192, 240, 320, 480];
  const end = (1 + Math.floor(r() * 4)) * bar;
  const notes: QNote[] = [];
  for (let k = 0, count = 10 + Math.floor(r() * 30); k < count; k++) {
    const g = grids[Math.floor(r() * grids.length)];
    const start = -pickup + Math.floor((r() * (end + pickup)) / g) * g;
    const pitch = 30 + Math.floor(r() * 70);
    const pc = PC.indexOf(pitch % 12) >= 0 ? pitch % 12 : (pitch % 12) - 1;
    const alter = pc === pitch % 12 ? 0 : 1;
    notes.push({
      id: k,
      pitch,
      start,
      end: start + Math.max(1, Math.floor((r() * bar * 1.5) / g) * g),
      staff: r() < 0.5 ? 1 : 2,
      voice: r() < 0.3 ? 2 : 1,
      velocity: 64,
      spelling: { step: STEPS[PC.indexOf(pc)], alter, octave: Math.floor((pitch - alter) / 12) - 1 },
    });
  }
  return {
    title: `rough ${seed}`,
    timeSignature: [num, den],
    pickupTicks: pickup,
    measures: end / bar + (pickup ? 1 : 0),
    tempos: [{ tick: -pickup, bpm: 90 }],
    keys: [{ tick: -pickup, fifths: Math.floor(r() * 15) - 7, mode: 'major' }],
    notes,
    clefs: [
      { staff: 1, tick: -pickup, sign: 'G' },
      { staff: 2, tick: -pickup, sign: 'F' },
    ],
    ottavas: r() < 0.3 ? [{ staff: 1, start: 0, end: bar, shift: 8 }] : [],
  };
}
