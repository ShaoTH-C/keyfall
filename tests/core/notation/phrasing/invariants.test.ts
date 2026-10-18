import { describe, expect, it } from 'vitest';
import type { PhrasingResult } from '../../../../src/core/contracts.ts';
import { analyzePhrasing } from '../../../../src/core/notation/phrasing/index.ts';
import { build, run, slurViolations } from './build.ts';
import type { Built, Spec } from './build.ts';

// xorshift32
function rng(seed: number): () => number {
  let x = seed || 1;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return (x >>> 0) / 4294967296;
  };
}

function piece(seed: number): Built {
  const r = rng(seed);
  const pick = <T>(xs: T[]): T => xs[Math.floor(r() * xs.length)];
  const ts = pick<[number, number]>([[4, 4], [3, 4], [6, 8], [2, 4]]);
  const barQ = (ts[0] * 4) / ts[1];
  const bars = 2 + Math.floor(r() * 10);
  const pickupQ = r() < 0.3 ? pick([0.5, 1]) : 0;
  const specs: Spec[] = [];
  let p = 72;
  for (let bar = pickupQ ? -1 : 0; bar < bars; bar++) {
    const from = bar < 0 ? -pickupQ : bar * barQ;
    const len = bar < 0 ? pickupQ : barQ;
    let q = from;
    while (q < from + len - 1e-9) {
      const d = Math.min(from + len - q, pick([0.25, 0.5, 0.5, 1, 1, 2]));
      p = Math.max(60, Math.min(96, p + pick([-14, -4, -2, -1, 0, 0, 1, 2, 3, 4, 7, 12])));
      const chord = r() < 0.2;
      const roll = chord && r() < 0.3;
      specs.push({
        p: chord ? [p - 7, p - 3, p] : p,
        s: q,
        d,
        staff: 1,
        vel: 40 + Math.floor(r() * 60),
        gate: 0.2 + r() * 0.8,
        late: roll ? [0, 0.03 + r() * 0.05, 0.07 + r() * 0.08] : r() * 0.02,
      });
      q += d;
    }
    if (r() < 0.15) specs.push({ p: 60 + Math.floor(r() * 8), s: from, d: len, staff: 1, voice: 2, vel: 50 });
    const root = 36 + Math.floor(r() * 13);
    const style = pick(['alberti', 'block', 'bass', 'rest']);
    if (style === 'alberti') {
      const figure = [root, root + 7, root + 4, root + 7];
      specs.push(...run(Array.from({ length: Math.round(len / 0.5) }, (_, i) => figure[i % 4]), from, 0.5, { staff: 2, vel: 50 }));
    } else if (style === 'block') {
      for (let i = 0; i < len; i++) specs.push({ p: [root, root + 4, root + 7], s: from + i, d: 1, staff: 2, vel: 50, late: r() < 0.2 ? [0, 0.04, 0.09] : 0 });
    } else if (style === 'bass') {
      specs.push({ p: root, s: from, d: len, staff: 2, voice: 2, vel: 55 });
      specs.push(...run([root + 12, root + 16, root + 19].slice(0, Math.min(3, Math.round(len))), from, 1, { staff: 2, vel: 45 }));
    }
  }
  return build(specs, { ts, pickupQ, bpm: 60 + Math.floor(r() * 120) });
}

function shuffled<T>(xs: T[], r: () => number): T[] {
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function check(b: Built, res: PhrasingResult): void {
  const byId = new Map(b.notes.map((n) => [n.id, n]));
  for (const s of res.slurs) {
    const a = byId.get(s.from)!;
    const z = byId.get(s.to)!;
    expect(a && z).toBeTruthy();
    expect(a.voice).toBe(1);
    expect(z.voice).toBe(1);
  }
  expect(slurViolations(b.notes, res.slurs)).toBe(0);
  const spans = res.slurs.map((s) => ({ staff: byId.get(s.from)!.staff, from: byId.get(s.from)!.start, to: byId.get(s.to)!.start }));
  const seen = new Set<string>();
  const accented = new Set<string>();
  for (const a of res.articulations) {
    const n = byId.get(a.id)!;
    expect(n).toBeTruthy();
    const key = `${a.id}/${a.kind}`;
    expect(seen.has(key)).toBe(false);
    seen.add(key);
    if (a.kind === 'staccato') expect(spans.some((s) => s.staff === n.staff && s.from <= n.start && n.start <= s.to)).toBe(false);
    if (a.kind === 'accent') {
      const ev = `${n.start}/${n.staff}/${n.voice}`;
      expect(accented.has(ev)).toBe(false);
      accented.add(ev);
    }
  }
  for (const a of res.arpeggios) {
    expect(a.ids.length).toBeGreaterThanOrEqual(3);
    const ns = a.ids.map((id) => byId.get(id)!);
    expect(ns.every((n) => n)).toBe(true);
    expect(new Set(ns.map((n) => `${n.start}/${n.staff}`)).size).toBe(1);
    for (let i = 1; i < ns.length; i++) expect(ns[i].pitch).toBeGreaterThanOrEqual(ns[i - 1].pitch);
  }
}

const freeze = <T>(x: T): T => {
  if (x && typeof x === 'object') {
    Object.freeze(x);
    for (const v of Object.values(x)) freeze(v);
  }
  return x;
};

describe('invariants on random pieces', () => {
  it('well-formed output, the same for any input order, on 200 seeds', () => {
    let marks = 0;
    for (let seed = 1; seed <= 200; seed++) {
      const b = piece(seed);
      const res = analyzePhrasing(b.notes, b.timed, b.grid);
      check(b, res);
      marks += res.slurs.length + res.articulations.length + res.arpeggios.length;
      const r = rng(seed * 7919);
      expect(analyzePhrasing(shuffled(b.notes, r), shuffled(b.timed, r), b.grid), `seed ${seed}`).toEqual(res);
    }
    expect(marks).toBeGreaterThan(200);
  });

  it('leaves its inputs alone', () => {
    const b = piece(42);
    const before = JSON.stringify(b);
    const res = analyzePhrasing(b.notes, b.timed, b.grid);
    expect(JSON.stringify(b)).toBe(before);
    expect(analyzePhrasing(freeze(b.notes), freeze(b.timed), freeze(b.grid))).toEqual(res);
  });

  it('3000 notes over five minutes take well under a second', () => {
    const specs: Spec[] = [];
    for (let bar = 0; bar < 150; bar++) {
      for (let i = 0; i < 8; i++) {
        const p = 72 + [0, 2, 4, 5, 7, 5, 4, 2][i] + (bar % 3);
        specs.push({ p: i % 4 === 3 ? [p - 7, p - 3, p] : p, s: bar * 4 + i * 0.5, d: 0.5, staff: 1, vel: 60 + ((bar * 7 + i * 3) % 23), gate: 0.6 + ((bar + i) % 5) / 10 });
      }
      specs.push(...run([48, 55, 52, 55, 48, 55, 52, 55], bar * 4, 0.5, { staff: 2, vel: 50 }));
    }
    const b = build(specs);
    expect(b.notes.length).toBe(3000);
    expect(b.timed[b.timed.length - 1].srcOffset).toBeGreaterThan(299);
    const t0 = performance.now();
    const res = analyzePhrasing(b.notes, b.timed, b.grid);
    const ms = performance.now() - t0;
    console.log(`phrasing: 3000 notes in ${ms.toFixed(1)} ms; slurs ${res.slurs.length} articulations ${res.articulations.length} arpeggios ${res.arpeggios.length}`);
    expect(ms).toBeLessThan(1000);
    check(b, res);
  });
});
