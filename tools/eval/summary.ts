import { RUNG_TEXT } from './degrade.ts';
import { corpusSets, num, parentSet, pct, pooledVision, setLabel, table, type CorpusCaseReport, type Report } from './report.ts';
import type { NoteScoreStats, ScoreEval } from './score-eval.ts';

const TONICS = 'Cb Gb Db Ab Eb Bb F C G D A E B F# C# G# D# A#'.split(' ');

export const keyName = (fifths: number, mode: string): string => `${TONICS[fifths + (mode === 'minor' ? 10 : 7)]} ${mode}`;

const share = (a: number, b: number) => (b ? pct(a / b) : '-');
const both = (est: string, truth: string) => (est === truth ? est : `${est} (${truth})`);
const bpm = (x: number) => String(Math.round(x * 10) / 10);

function span(xs: number[]): string {
  const [a, b] = [num(Math.min(...xs)), num(Math.max(...xs))];
  return a === b ? a : `${a} to ${b}`;
}

// the page reads with the learned model, so that run stands for its set
function shownSets(r: Report): [string, CorpusCaseReport[]][] {
  const sets = new Map(corpusSets(r));
  const names = [...new Set([...sets.keys()].map((s) => s.replace(/-learned$/, '')))].filter((s) => parentSet(s) === null);
  return names.map((s) => [setLabel(s), sets.get(`${s}-learned`) ?? sets.get(s) ?? []]);
}

function tempo(e: ScoreEval): string {
  const [lo, hi] = e.tempo.truthRange ?? [e.tempo.truth, e.tempo.truth];
  return both(bpm(e.tempo.est), hi / lo > 1.15 ? `${num(lo, 0)} to ${num(hi, 0)}` : bpm(e.tempo.truth));
}

const signs = (e: ScoreEval) => [
  tempo(e),
  both(e.meter.est, e.meter.truth),
  both(keyName(e.key.est, e.key.estMode), keyName(e.key.truth, e.key.truthMode)),
];

const shares = (notes: NoteScoreStats[], of: 'scored' | 'truth') => {
  const sum = (f: (n: NoteScoreStats) => number) => notes.reduce((a, n) => a + f(n), 0);
  const all = sum((n) => n[of]);
  return [share(sum((n) => n.positionOk), all), share(sum((n) => n.durationOk), all), share(sum((n) => n.staffOk), all), share(sum((n) => n.spellingOk), all)];
};

const SHARES = ['Bar and beat %', 'Length %', 'Staff %', 'Spelling %'];

function videoBlock(r: Report): string {
  const sets = shownSets(r);
  if (!sets.length) return '';
  const cases = sets.flatMap(([, cs]) => cs);
  const read = cases.filter((c) => c.vision.notes);
  let md = `## Notes read from video\n\n${cases.length} videos rendered by tools/synth, where every note is known. A note counts when its pitch is right and it starts within 50 ms. v1 has common player styles, v2 styles modelled on real uploads, v3 artwork behind translucent bars. Start errors are the median, and the 95th percentile after the slash.\n\n`;
  md += table(
    ['Set', 'Videos', 'Notes', 'F1', 'Lowest F1', 'Start error, ms', 'Hand %', 'Repeated notes'],
    sets.map(([label, cs]) => {
      const p = pooledVision(cs);
      const ns = cs.flatMap((c) => c.vision.notes ?? []);
      const sum = (f: (n: (typeof ns)[number]) => number) => ns.reduce((a, n) => a + f(n), 0);
      return [
        label,
        p.cases === cs.length ? String(cs.length) : `${p.cases} of ${cs.length}`,
        String(sum((n) => n.ref)),
        num(p.f1, 3),
        num(Math.min(...ns.map((n) => n.f1)), 3),
        span(ns.map((n) => n.onsetMedMs)),
        pct(p.hand),
        `${sum((n) => n.repeated.matched)} of ${sum((n) => n.repeated.count)}`,
      ];
    }),
  );
  md += '\n';
  md += table(
    ['Video', 'Size', 'fps', 'F1', 'Precision', 'Recall', 'Start error, ms', 'Hand %', 'Repeated notes'],
    read.map((c) => {
      const n = c.vision.notes as NonNullable<CorpusCaseReport['vision']['notes']>;
      return [
        c.name,
        `${c.video.width}x${c.video.height}`,
        num(c.video.fps, 0),
        num(n.f1, 3),
        num(n.precision, 3),
        num(n.recall, 3),
        `${num(n.onsetMedMs)} / ${num(n.onsetP95Ms)}`,
        c.colorMode === 'hand' ? pct(n.hand.agreement) : 'one colour',
        `${n.repeated.matched} of ${n.repeated.count}`,
      ];
    }),
  );
  const scored = read.flatMap((c) => (c.score.eval ? [{ name: c.name, e: c.score.eval }] : []));
  if (scored.length) md += `\n## Score written from those notes\n\nWhere a value differs from the composed one, that one is in brackets.\n\n${table(['Video', 'Tempo', 'Time', 'Key', ...SHARES], scored.map(({ name, e }) => [name, ...signs(e), ...shares([e.notes], 'scored')]))}`;
  return md + '\n';
}

function notationBlock(r: Report): string {
  const s = r.notation;
  if (!s) return '';
  const runs = (rung: string) => s.runs.filter((x) => x.rung === rung);
  const evals = (rung: string) => runs(rung).flatMap((x) => (x.eval ? [{ piece: x.piece, e: x.eval }] : []));
  let md = `## Score written from known notes\n\nThe notes of ${s.pieces.length} composed pieces, as they are and with the errors a video adds.\n\n`;
  md += table(
    ['Notes', 'Tempo, time and key right', ...SHARES],
    s.rungs.map((rung) => {
      const ev = evals(rung);
      return [RUNG_TEXT[rung] ?? rung, `${ev.filter((x) => x.e.allOk).length} of ${runs(rung).length}`, ...shares(ev.map((x) => x.e.notes), 'truth')];
    }),
  );
  const first = evals(s.rungs[0]);
  if (first.length) md += `\n<details>\n<summary>Every piece, ${RUNG_TEXT[s.rungs[0]] ?? s.rungs[0]} notes</summary>\n\n${table(['Piece', 'Tempo', 'Time', 'Key', ...SHARES], first.map(({ piece, e }) => [piece, ...signs(e), ...shares([e.notes], 'truth')]))}\n</details>\n`;
  return md + '\n';
}

function uploadBlock(r: Report): string {
  const s = r.realLearned ?? r.real;
  const pair = s?.pairs.find((p) => p.status === 'ok');
  if (!s || !pair) return '';
  const uploads = Object.values(s.sources).filter((x) => x.name === pair.ref || x.name === pair.est);
  const minutes = num(Math.max(...uploads.map((x) => x.video.duration)) / 60);
  let md = `## One song, two uploads\n\nThe same ${minutes}-minute performance read from two uploads. F1 between the two readings is ${num(pair.f1, 3)}, and ${pct(pair.handAgreement)} % of the common notes are in the same hand.\n\n`;
  md += table(
    ['Upload', 'Notes', 'Tempo', 'Time', 'Key'],
    uploads.map((x) => {
      const m = x.score.summary;
      return [`${x.video.width}x${x.video.height}, ${num(x.video.fps, 0)} fps`, String(x.vision.notes?.notes ?? '-'), m ? bpm(m.tempo) : '-', m ? m.timeSignature.join('/') : '-', m ? keyName(m.keyFifths, m.mode) : '-'];
    }),
  );
  return md + '\n';
}

function filesBlock(r: Report): string {
  const scores = [...shownSets(r).flatMap(([, cs]) => cs.map((c) => c.score)), ...(r.notation?.runs ?? []), ...Object.values((r.realLearned ?? r.real)?.sources ?? {}).map((x) => x.score)];
  const xml = scores.flatMap((s) => (s.xml?.mode === 'xsd' ? [s.xml] : []));
  const drawn = scores.flatMap((s) => s.verovio ?? []);
  if (!xml.length || !drawn.length) return '';
  return `## Files\n\n${xml.filter((x) => x.valid).length} of ${xml.length} MusicXML files are valid against the MusicXML 4.0 schema. Verovio loads ${drawn.filter((v) => v.ok && !v.warnings.length).length} of ${drawn.length} without a warning.\n`;
}

export function renderSummary(r: Report): string {
  const head = `# Accuracy\n\nMeasured on ${r.generated.slice(0, 10)} with [tools/eval](../../tools/eval/README.md). Every value is in [latest.json](latest.json). Columns in % give the share of notes that are right.\n\n`;
  return (head + videoBlock(r) + notationBlock(r) + uploadBlock(r) + filesBlock(r)).trimEnd() + '\n';
}
