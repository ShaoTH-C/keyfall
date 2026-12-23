// Linear model plus isotonic map, fitted on 7,900 pieces of the Piano Syllabus dataset (pianosyllabus.com)
import type { DifficultyComponent, DifficultyReport, GradeEstimate } from '../contracts.ts';
import { tr } from '../lang.ts';

const WEIGHTS: Record<DifficultyComponent, number> = { speed: 0.7826, chord: 0.1679, span: -0.6978, leap: 0.832, reading: 2.9506, indep: 0.3446, rhythm: 1.7939 };
const W_LOG_NOTES = -0.0638;
const W_LOG_SECONDS = 1.4259;
const W_NOTES_PER_SECOND = 0.1648;
const BIAS = -5.726;

const KNOTS: [number, number][] = [
  [-1.685, 0.5], [-1.348, 0.672], [0.169, 0.824], [0.606, 1.1], [1.121, 1.231], [1.163, 1.4], [1.469, 1.515], [1.653, 1.65], [1.894, 1.813], [2.196, 2.0],
  [2.301, 2.13], [2.631, 2.353], [2.706, 2.509], [2.868, 2.643], [3.003, 2.788], [3.302, 2.987], [3.424, 3.149], [3.558, 3.533], [3.87, 3.759], [4.077, 3.922],
  [4.269, 4.123], [4.478, 4.346], [4.498, 4.493], [4.614, 4.621], [4.988, 5], [5.239, 5.375], [5.244, 5.482], [5.633, 5.724], [5.662, 5.85], [5.687, 5.953],
  [5.86, 6.08], [5.998, 6.189], [6.225, 6.415], [6.357, 6.581], [6.484, 6.745], [6.634, 7.0], [6.74, 7.24], [6.881, 7.353], [6.9, 7.457], [7.126, 7.6],
  [7.361, 7.702], [7.557, 7.833], [7.624, 8.0], [7.8, 8.146], [8.072, 8.326], [8.34, 8.627], [8.604, 8.883], [9.2, 9.067], [9.282, 9.25], [9.849, 9.64],
  [10.429, 9.742], [10.72, 9.889], [11.399, 10], [12.696, 10],
];

// holds 80 % of the pieces put at that level
const INTERVAL: Record<number, [number, number]> = { 0: [0, 1], 1: [0, 2], 2: [1, 4], 3: [1, 5], 4: [2, 6], 5: [3, 7], 6: [4, 8], 7: [5, 9], 8: [6, 10], 9: [7, 10], 10: [9, 10] };

export function predictor(components: Record<DifficultyComponent, number>, notes: number, seconds: number): number {
  const s = Math.max(1, seconds);
  let v = BIAS + W_LOG_NOTES * Math.log(1 + Math.max(0, notes)) + W_LOG_SECONDS * Math.log(s) + W_NOTES_PER_SECOND * (Math.max(0, notes) / s);
  for (const c of Object.keys(WEIGHTS) as DifficultyComponent[]) v += WEIGHTS[c] * (components[c] ?? 0);
  return v;
}

export function levelAt(x: number): number {
  if (!(x > KNOTS[0][0])) return KNOTS[0][1];
  for (let i = 1; i < KNOTS.length; i++) {
    const [x1, y1] = KNOTS[i];
    if (x < x1) {
      const [x0, y0] = KNOTS[i - 1];
      return x1 > x0 ? y0 + ((x - x0) / (x1 - x0)) * (y1 - y0) : y1;
    }
  }
  return KNOTS[KNOTS.length - 1][1];
}

export function gradeOf(components: Record<DifficultyComponent, number> | undefined, notes: number, seconds: number): GradeEstimate | null {
  if (!components || notes < 8) return null;
  const level = levelAt(predictor(components, notes, seconds));
  const rounded = Math.max(0, Math.min(10, Math.round(level)));
  const [low, high] = INTERVAL[rounded];
  return { level: Math.round(level * 10) / 10, rounded, low, high };
}

export function gradeBand(level: number): DifficultyReport['level'] {
  const n = Math.round(level);
  return n <= 1 ? 1 : n <= 3 ? 2 : n <= 6 ? 3 : n <= 8 ? 4 : 5;
}

export function gradeName(level: number): string {
  const n = Math.max(0, Math.min(10, Math.round(level)));
  if (n === 0) return tr('预备级', 'Initial grade');
  if (n >= 9) return tr('演奏级', 'diploma level');
  return tr(`${n} 级`, `grade ${n}`);
}

const spaced = (s: string) => s.replace(/^\d/, ' $&');

export function gradeText(g: GradeEstimate): string {
  const main = gradeName(g.rounded);
  const lo = Math.max(g.low, g.rounded - 1);
  const hi = Math.min(g.high, g.rounded + 1);
  if (g.rounded >= 9) return tr(`约${main}（英皇 ARSM 以上，音协、央院 10 级）`, `${main} (ABRSM ARSM or above)`);
  if (g.rounded === 0) return tr(`约${main}（英皇 Initial，音协、央院 1 级）`, `about ABRSM ${main}`);
  const range = lo === hi ? '' : tr(`，多半在${spaced(gradeName(lo)).replace(' 级', ' ')}到${spaced(gradeName(hi))}之间`, `, most likely between ${gradeName(lo)} and ${gradeName(hi)}`);
  return tr(`约 ${main}（音协、央院、英皇大致相同${range}）`, `about ${main} (ABRSM scale${range})`);
}
