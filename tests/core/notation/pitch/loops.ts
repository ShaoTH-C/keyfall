import type { ScoreModel } from '../../../../src/core/contracts.ts';
import { assignPitch } from '../../../../src/core/notation/pitch/index.ts';
import { rhythm } from './build.ts';
import type { N } from './build.ts';

const MAJOR = [0, 2, 4, 5, 7, 9, 11];
const LOOPS: Record<string, number[]> = {
  'I-V-vi-IV': [0, 4, 5, 3],
  'vi-IV-I-V': [5, 3, 0, 4],
  'IV-V-iii-vi': [3, 4, 2, 5],
  'I-vi-IV-V': [0, 5, 3, 4],
  canon: [0, 4, 5, 2, 3, 0, 3, 4],
  'vi-V-IV-V': [5, 4, 3, 4],
};

function loopPiece(tonic: number, loop: number[], end: number | null, seed: number): N[] {
  let s = seed;
  const rand = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
  const deg = (d: number) => MAJOR[((d % 7) + 7) % 7] + 12 * Math.floor(d / 7);
  const seq = [...loop, ...loop, ...loop, ...loop].slice(0, 16);
  if (end !== null) seq.push(end);
  const out: N[] = [];
  seq.forEach((root, b) => {
    const bass = 36 + ((tonic + deg(root)) % 12);
    const triad = [root, root + 2, root + 4];
    if (end !== null && b === seq.length - 1) {
      for (const p of [bass, bass + 7, bass + 12]) out.push([p, b * 4, 4, 'L']);
      for (const d of triad) out.push([72 + ((tonic + deg(d)) % 12), b * 4, 4, 'R']);
      return;
    }
    [0, 7, 12, 7, 0, 7, 12, 7].forEach((iv, i) => out.push([bass + iv, b * 4 + i / 2, 0.5, 'L']));
    for (let i = 0; i < 4; i++) {
      const d = triad[Math.floor(rand() * 3)] + (i % 2 && rand() < 0.5 ? (rand() < 0.5 ? 1 : -1) : 0);
      let p = 72 + tonic + deg(d);
      while (p > 84) p -= 12;
      while (p < 67) p += 12;
      out.push([p, b * 4 + i, 1, 'R']);
    }
  });
  return out;
}

const majorFifths = (tonic: number) => {
  const f = (tonic * 7) % 12;
  return f > 6 ? f - 12 : f;
};
const sig = (m: ScoreModel) => m.keys.map((k) => `${k.fifths}${k.mode === 'minor' ? 'm' : ''}`).join(',');

let ok = 0;
let sigOk = 0;
let total = 0;
const misses = new Map<string, number>();
const fsharp: string[] = [];
for (const [name, loop] of Object.entries(LOOPS)) {
  for (const end of [0, null, 3, 5]) {
    for (let tonic = 0; tonic < 12; tonic++) {
      for (const seed of [1, 2]) {
        const m = assignPitch(rhythm(loopPiece(tonic, loop, end, seed)), { title: 't' });
        const want = majorFifths(tonic);
        total++;
        const right = m.keys.length === 1 && m.keys[0].fifths === want;
        if (right || (m.keys.length === 1 && Math.abs(want) === 5 && m.keys[0].fifths === want + (want > 0 ? -12 : 12))) sigOk++;
        if (right && m.keys[0].mode === 'major') ok++;
        else misses.set(`${name} end ${end ?? '-'}`, (misses.get(`${name} end ${end ?? '-'}`) ?? 0) + 1);
        if (tonic === 6 && !(right && m.keys[0].mode === 'major')) fsharp.push(`${name} end ${end ?? '-'} seed ${seed}: ${sig(m)}`);
      }
    }
  }
}
console.log(`major with the right signature ${ok}/${total}, right signature ${sigOk}/${total}`);
for (const [k, v] of misses) console.log(`  ${k}: ${v} of 24`);
console.log(`F# misses:\n  ${fsharp.join('\n  ')}`);
