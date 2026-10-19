import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import type { DetectedNote, VisionResult } from '../../src/core/contracts.ts';
import { evaluateNotes, type EvalNote } from '../eval/metrics.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');

type Finish = 'classical' | 'learned';

interface Truth {
  pitch: number;
  onset: number;
  offset: number;
  hand: 'L' | 'R';
  bar?: number;
  beat?: number;
}

interface ManifestVideo {
  id: string;
  variant: string;
  video: string;
  truth: string;
  fps: number;
  leadIn: number;
  seconds: number;
}

const REPEAT_GAP_S = 0.06;
const SHORT_S = 0.1;
const CHORD_S = 0.03;
const EDGE_S = 3;
const NEAR_S = 0.2;

const MISS_KEYS = ['merged', 'repeat', 'nearMiss', 'short', 'chord', 'edge', 'other'] as const;
type MissKey = (typeof MISS_KEYS)[number];
const FP_KEYS = ['sliver', 'neighbour', 'octave', 'repeatExtra', 'edge', 'ghost'] as const;
type FpKey = (typeof FP_KEYS)[number];

interface Example {
  t: number;
  frame: number;
  pitch: number;
  bar?: number;
  beat?: number;
  note: string;
}

interface VideoReport {
  video: string;
  finish: Finish;
  fps: number;
  ref: number;
  est: number;
  matched: number;
  precision: number;
  recall: number;
  f1: number;
  f1Frame: number;
  onsetMedMs: number;
  onsetP95Ms: number;
  offsetMedMs: number;
  misses: { total: number; any: Record<MissKey, number>; primary: Record<MissKey, number>; black: number; byHand: { L: number; R: number }; examples: Record<MissKey, Example[]> };
  falsePositives: {
    total: number;
    any: Record<FpKey, number>;
    primary: Record<FpKey, number>;
    evidence: { keysOnly: number; barOnly: number; both: number };
    lowConfidence: number;
    medianDurMs: number;
    flags: Record<string, number>;
    examples: Record<FpKey, Example[]>;
  };
  warnings: string[];
}

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const noteName = (p: number) => `${NAMES[p % 12]}${Math.floor(p / 12) - 1}`;
const isBlack = (p: number) => [1, 3, 6, 8, 10].includes(p % 12);
const median = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[xs.length >> 1] : NaN);

function counts<K extends string>(keys: readonly K[]): Record<K, number> {
  return Object.fromEntries(keys.map((k) => [k, 0])) as Record<K, number>;
}

function examples<K extends string>(keys: readonly K[]): Record<K, Example[]> {
  return Object.fromEntries(keys.map((k) => [k, [] as Example[]])) as Record<K, Example[]>;
}

export function reportVideo(v: ManifestVideo, truth: Truth[], result: VisionResult, finish: Finish): VideoReport {
  const est = result.notes;
  const ev = evaluateNotes(truth as EvalNote[], est as EvalNote[], { onsetTol: 0.05 });
  const frame = evaluateNotes(truth as EvalNote[], est as EvalNote[], { onsetTol: 1 / v.fps });
  const m = ev.metrics;
  const matchedT = new Set(ev.pairs.map((p) => p[0]));
  const matchedE = new Map<number, number>(ev.pairs.map(([i, j]) => [j, i]));
  const start = Math.min(...truth.map((n) => n.onset));
  const end = Math.max(...truth.map((n) => n.offset));
  const byPitchT = new Map<number, number[]>();
  truth.forEach((n, i) => byPitchT.set(n.pitch, [...(byPitchT.get(n.pitch) ?? []), i]));
  for (const a of byPitchT.values()) a.sort((x, y) => truth[x].onset - truth[y].onset);
  const byPitchE = new Map<number, number[]>();
  est.forEach((n, j) => byPitchE.set(n.pitch, [...(byPitchE.get(n.pitch) ?? []), j]));
  const ex = (t: number, pitch: number, n?: Truth, extra = ''): Example => ({ t, frame: Math.round(t * v.fps), pitch, bar: n?.bar, beat: n?.beat, note: `${noteName(pitch)}${extra}` });

  const misses = { total: 0, any: counts(MISS_KEYS), primary: counts(MISS_KEYS), black: 0, byHand: { L: 0, R: 0 }, examples: examples(MISS_KEYS) };
  truth.forEach((n, i) => {
    if (matchedT.has(i)) return;
    misses.total++;
    if (isBlack(n.pitch)) misses.black++;
    misses.byHand[n.hand]++;
    const flags: MissKey[] = [];
    const same = byPitchT.get(n.pitch)!;
    const k = same.indexOf(i);
    const prev = k > 0 ? truth[same[k - 1]] : null;
    const merged = (byPitchE.get(n.pitch) ?? []).some((j) => matchedE.has(j) && matchedE.get(j) !== i && est[j].onset <= n.onset + 0.05 && est[j].offset >= n.onset + 0.05);
    if (merged) flags.push('merged');
    if (prev && n.onset - prev.offset <= REPEAT_GAP_S) flags.push('repeat');
    const near = (byPitchE.get(n.pitch) ?? []).some((j) => !matchedE.has(j) && Math.abs(est[j].onset - n.onset) <= NEAR_S);
    if (near) flags.push('nearMiss');
    if (n.offset - n.onset < SHORT_S) flags.push('short');
    if (truth.some((o, oi) => oi !== i && Math.abs(o.onset - n.onset) <= CHORD_S)) flags.push('chord');
    if (n.onset < start + EDGE_S || n.offset > end - EDGE_S) flags.push('edge');
    if (!flags.length) flags.push('other');
    for (const f of flags) misses.any[f]++;
    misses.primary[flags[0]]++;
    if (misses.examples[flags[0]].length < 6) misses.examples[flags[0]].push(ex(n.onset, n.pitch, n, ` ${n.hand} ${((n.offset - n.onset) * 1000).toFixed(0)} ms`));
  });

  const fp = { total: 0, any: counts(FP_KEYS), primary: counts(FP_KEYS), evidence: { keysOnly: 0, barOnly: 0, both: 0 }, lowConfidence: 0, medianDurMs: 0, flags: {} as Record<string, number>, examples: examples(FP_KEYS) };
  const durs: number[] = [];
  const sounding = (t: number, pitch: number) => truth.some((o) => o.pitch === pitch && o.onset <= t + 0.05 && o.offset > t + 0.05);
  est.forEach((e: DetectedNote, j) => {
    if (matchedE.has(j)) return;
    fp.total++;
    durs.push((e.offset - e.onset) * 1000);
    if (e.confidence < 0.5) fp.lowConfidence++;
    if (e.evidence.keys && !e.evidence.bar) fp.evidence.keysOnly++;
    else if (e.evidence.bar && !e.evidence.keys) fp.evidence.barOnly++;
    else fp.evidence.both++;
    for (const f of e.flags ?? []) fp.flags[f] = (fp.flags[f] ?? 0) + 1;
    const flags: FpKey[] = [];
    if (truth.some((o) => o.pitch === e.pitch && e.onset > o.onset + 0.05 && e.onset < o.offset)) flags.push('sliver');
    if ([-2, -1, 1, 2].some((d) => sounding(e.onset, e.pitch + d))) flags.push('neighbour');
    if ([-12, 12].some((d) => sounding(e.onset, e.pitch + d))) flags.push('octave');
    if ((byPitchT.get(e.pitch) ?? []).some((i) => e.onset >= truth[i].offset - 0.02 && e.onset <= truth[i].offset + REPEAT_GAP_S + 0.05)) flags.push('repeatExtra');
    if (e.onset < start + EDGE_S || e.offset > end - EDGE_S) flags.push('edge');
    if (!flags.length) flags.push('ghost');
    for (const f of flags) fp.any[f]++;
    fp.primary[flags[0]]++;
    if (fp.examples[flags[0]].length < 6) fp.examples[flags[0]].push(ex(e.onset, e.pitch, undefined, ` ${((e.offset - e.onset) * 1000).toFixed(0)} ms conf ${e.confidence.toFixed(2)} ${e.evidence.bar ? 'bar' : ''}${e.evidence.keys ? '+keys' : ''}`));
  });
  fp.medianDurMs = median(durs);
  return {
    video: v.video,
    finish,
    fps: v.fps,
    ref: m.ref,
    est: m.est,
    matched: m.matched,
    precision: m.precision,
    recall: m.recall,
    f1: m.f1,
    f1Frame: frame.metrics.f1,
    onsetMedMs: m.onsetErrMedianMs,
    onsetP95Ms: m.onsetErrP95Ms,
    offsetMedMs: m.offsetErrMedianMs,
    misses,
    falsePositives: fp,
    warnings: result.warnings,
  };
}

function table(header: string[], rows: string[][]): string {
  return [`| ${header.join(' | ')} |`, `|${header.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');
}

function main() {
  const { values } = parseArgs({ options: { variants: { type: 'string', default: 'main' }, only: { type: 'string' }, media: { type: 'string', default: 'tests/media/hands' }, out: { type: 'string', default: '_scratch/hands-loop/results' } } });
  const mediaDir = path.resolve(root, values.media!);
  const outDir = path.resolve(root, values.out!);
  const only = values.only ? new Set(values.only.split(',')) : null;
  const variants = new Set(values.variants!.split(','));
  const videos = (JSON.parse(fs.readFileSync(path.join(mediaDir, 'manifest.json'), 'utf8')).videos as ManifestVideo[]).filter((v) => variants.has(v.variant) && (!only || only.has(v.id)));
  const reports: VideoReport[] = [];
  for (const finish of ['classical', 'learned'] as Finish[]) {
    for (const v of videos) {
      const file = path.join(outDir, 'vision', `${v.video}${finish === 'learned' ? '.learned' : ''}.json`);
      if (!fs.existsSync(file)) continue;
      const run = JSON.parse(fs.readFileSync(file, 'utf8')) as { result: VisionResult | null };
      if (!run.result) continue;
      const truth = (JSON.parse(fs.readFileSync(path.join(mediaDir, v.truth), 'utf8')).notes as Truth[]).map((n) => ({ pitch: n.pitch, onset: n.onset, offset: n.offset, hand: n.hand, bar: n.bar, beat: n.beat }));
      reports.push(reportVideo(v, truth, run.result, finish));
    }
  }
  const lines: string[] = [];
  for (const finish of ['classical', 'learned'] as Finish[]) {
    const rs = reports.filter((r) => r.finish === finish);
    if (!rs.length) continue;
    const sum = (f: (r: VideoReport) => number) => rs.reduce((s, r) => s + f(r), 0);
    lines.push(`## ${finish} finish: ${rs.length} videos, ref ${sum((r) => r.ref)}, est ${sum((r) => r.est)}, matched ${sum((r) => r.matched)}, precision ${(sum((r) => r.matched) / sum((r) => r.est)).toFixed(3)}, recall ${(sum((r) => r.matched) / sum((r) => r.ref)).toFixed(3)}`, '');
    lines.push(
      table(
        ['video', 'ref', 'est', 'P', 'R', 'F1', 'F1 1-frame', 'onset med ms', 'p95', 'misses', ...MISS_KEYS.map((k) => `m:${k}`), 'FP', ...FP_KEYS.map((k) => `f:${k}`), 'keysOnly', 'barOnly', 'FP dur ms'],
        rs.map((r) => [
          r.video.replace(/-main\.mp4$/, ''),
          String(r.ref),
          String(r.est),
          r.precision.toFixed(3),
          r.recall.toFixed(3),
          r.f1.toFixed(3),
          r.f1Frame.toFixed(3),
          r.onsetMedMs.toFixed(1),
          r.onsetP95Ms.toFixed(1),
          String(r.misses.total),
          ...MISS_KEYS.map((k) => String(r.misses.primary[k])),
          String(r.falsePositives.total),
          ...FP_KEYS.map((k) => String(r.falsePositives.primary[k])),
          String(r.falsePositives.evidence.keysOnly),
          String(r.falsePositives.evidence.barOnly),
          r.falsePositives.medianDurMs.toFixed(0),
        ]),
      ),
      '',
    );
    const anyM = counts(MISS_KEYS);
    const anyF = counts(FP_KEYS);
    for (const r of rs) {
      for (const k of MISS_KEYS) anyM[k] += r.misses.any[k];
      for (const k of FP_KEYS) anyF[k] += r.falsePositives.any[k];
    }
    lines.push(`Misses ${sum((r) => r.misses.total)} (black keys ${sum((r) => r.misses.black)}, L ${sum((r) => r.misses.byHand.L)}, R ${sum((r) => r.misses.byHand.R)}), any-cause counts: ${MISS_KEYS.map((k) => `${k} ${anyM[k]}`).join(', ')}.`);
    lines.push(`False positives ${sum((r) => r.falsePositives.total)} (keys only ${sum((r) => r.falsePositives.evidence.keysOnly)}, bar only ${sum((r) => r.falsePositives.evidence.barOnly)}, both ${sum((r) => r.falsePositives.evidence.both)}, confidence < 0.5: ${sum((r) => r.falsePositives.lowConfidence)}), any-cause counts: ${FP_KEYS.map((k) => `${k} ${anyF[k]}`).join(', ')}.`, '');
    const flagTotals: Record<string, number> = {};
    for (const r of rs) for (const [f, n] of Object.entries(r.falsePositives.flags)) flagTotals[f] = (flagTotals[f] ?? 0) + n;
    lines.push(`False-positive flags: ${Object.entries(flagTotals).map(([f, n]) => `${f} ${n}`).join(', ') || 'none'}.`, '');
    const worst = [...rs].sort((a, b) => a.f1 - b.f1).slice(0, 3);
    for (const r of worst) {
      lines.push(`### ${r.video} (${finish}): examples (t = video seconds, frame at ${r.fps} fps)`, '');
      for (const k of MISS_KEYS) if (r.misses.examples[k].length) lines.push(`- miss ${k}: ${r.misses.examples[k].map((e) => `${e.note} t ${e.t.toFixed(2)} f${e.frame}${e.bar !== undefined ? ` bar ${e.bar} beat ${e.beat}` : ''}`).join('; ')}`);
      for (const k of FP_KEYS) if (r.falsePositives.examples[k].length) lines.push(`- extra ${k}: ${r.falsePositives.examples[k].map((e) => `${e.note} t ${e.t.toFixed(2)} f${e.frame}`).join('; ')}`);
      lines.push(`- warnings: ${r.warnings.slice(0, 4).join(' | ') || 'none'}`, '');
    }
  }
  fs.writeFileSync(path.join(outDir, 'vision-report.json'), JSON.stringify(reports, null, 1));
  fs.writeFileSync(path.join(outDir, 'vision-report.md'), lines.join('\n'));
  console.log(lines.join('\n'));
}

main();
