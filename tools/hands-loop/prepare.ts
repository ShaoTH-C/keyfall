import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { TPQ } from '../../src/core/contracts.ts';
import type { Hand } from '../../src/core/contracts.ts';
import { importScore } from '../../src/core/import/index.ts';
import { readMidi } from '../../src/core/midi/index.ts';
import { classify, countClasses, type TruthNote } from './classes.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');

const RIGHT = /^(?:up|upper|one|rh|right|treble|first|soprano)\b/i;
const LEFT = /^(?:down|lower|two|lh|left|bass|second)\b/i;

// LilyPond names like "up:VoiceI", "rh", "one"
function handFromStaffName(name: string): Hand | null {
  const staff = name.split(':')[0].trim();
  if (RIGHT.test(staff)) return 'R';
  if (LEFT.test(staff)) return 'L';
  return null;
}

interface PieceSpec {
  id: string;
  path: string;
  composer: string;
  title: string;
  group: string;
}

function licenceOf(ly: string | null): string {
  if (!ly) return 'unknown';
  const m = /copyright\s*=\s*"([^"]*)"/.exec(ly);
  if (m) return m[1];
  if (/creativecommons\.org\/licenses\/by-sa\/4\.0/.test(ly)) return 'Creative Commons Attribution-ShareAlike 4.0';
  if (/creativecommons\.org\/licenses\/publicdomain/.test(ly)) return 'Public Domain';
  return 'unknown';
}

function main() {
  const { values } = parseArgs({ options: { src: { type: 'string', default: '_scratch/hands-loop/data/mutopia' }, out: { type: 'string', default: 'tests/media/hands' } } });
  const src = path.resolve(root, values.src!);
  const out = path.resolve(root, values.out!);
  fs.mkdirSync(out, { recursive: true });
  const spec = JSON.parse(fs.readFileSync(path.join(here, 'pieces.json'), 'utf8')) as { source: string; pieces: PieceSpec[] };
  const kept: Record<string, unknown>[] = [];
  const dropped: { id: string; why: string }[] = [];
  for (const p of spec.pieces) {
    const file = path.join(src, `${p.id}.mid`);
    if (!fs.existsSync(file)) {
      dropped.push({ id: p.id, why: 'no file' });
      continue;
    }
    const bytes = new Uint8Array(fs.readFileSync(file));
    const imported = importScore(bytes, `${p.id}.mid`);
    const notes = imported.source.notes;
    const rhythm = imported.source.rhythm;
    const L = notes.filter((n) => n.hand === 'L').length;
    const R = notes.filter((n) => n.hand === 'R').length;
    if (imported.hints.hands !== 'tracks' || L + R !== notes.length || !L || !R) {
      dropped.push({ id: p.id, why: `importer gives no hands (${imported.hints.hands}, L ${L}, R ${R}, unlabelled ${notes.length - L - R})` });
      continue;
    }
    const midi = readMidi(bytes);
    const tracks = midi.tracks.filter((t) => t.notes.length).map((t) => ({ name: t.name, mean: t.notes.reduce((s, n) => s + n.pitch, 0) / t.notes.length, said: handFromStaffName(t.name) }));
    let handSource = 'mean pitch';
    let agree: boolean | null = null;
    if (tracks.length === 2 && tracks[0].said && tracks[1].said && tracks[0].said !== tracks[1].said) {
      handSource = 'staff name';
      const upper = tracks[0].mean >= tracks[1].mean ? tracks[0] : tracks[1];
      agree = upper.said === 'R';
      if (!agree) {
        dropped.push({ id: p.id, why: `staff names put the lower track in the right hand (${tracks.map((t) => `${t.name || '?'} ${t.mean.toFixed(1)}`).join(', ')})` });
        continue;
      }
    }
    if (tracks.length !== 2) {
      dropped.push({ id: p.id, why: `${tracks.length} note tracks` });
      continue;
    }
    const ts = rhythm?.timeSignature ?? null;
    const barTicks = ts ? Math.round((ts[0] * 4 * TPQ) / ts[1]) : 0;
    const timed = rhythm?.notes ?? null;
    const list = notes.map((n, i) => {
      const t = timed?.[i];
      const rec: Record<string, unknown> = { id: i, pitch: n.pitch, onset: n.onset, offset: n.offset, velocity: n.velocity ?? 80, hand: n.hand };
      if (t && barTicks) {
        rec.tick = t.start;
        rec.tickEnd = t.end;
        rec.bar = t.start < 0 ? 0 : Math.floor(t.start / barTicks) + 1;
        rec.beat = Math.round(((t.start < 0 ? t.start + barTicks : t.start % barTicks) / TPQ + 1) * 1000) / 1000;
      }
      return rec;
    });
    const truth: TruthNote[] = list.map((n) => ({ pitch: n.pitch as number, onset: n.onset as number, offset: n.offset as number, hand: n.hand as Hand, bar: n.bar as number | undefined }));
    const cls = classify(truth);
    const counts = countClasses(cls.flags);
    const ly = fs.existsSync(path.join(src, '..', 'mutopia-ly', `${p.id}.ly`)) ? fs.readFileSync(path.join(src, '..', 'mutopia-ly', `${p.id}.ly`), 'utf8') : null;
    const seconds = Math.max(...notes.map((n) => n.offset));
    const meanOf = (h: Hand) => notes.filter((n) => n.hand === h).reduce((s, n) => s + n.pitch, 0) / (h === 'L' ? L : R);
    const piece = {
      ...p,
      url: `https://www.mutopiaproject.org/ftp/${p.path}/${p.id}.mid`,
      licence: licenceOf(ly),
      notes: `${p.id}.notes.json`,
      handSource,
      tracks: tracks.map((t) => ({ name: t.name, mean: Math.round(t.mean * 10) / 10 })),
      timeSignature: ts,
      pickupTicks: rhythm?.pickupTicks ?? 0,
      tempos: rhythm?.tempos.map((t) => Math.round(t.bpm * 10) / 10) ?? [],
      measures: rhythm?.measures ?? null,
      seconds: Math.round(seconds * 10) / 10,
      count: notes.length,
      L,
      R,
      meanL: Math.round(meanOf('L') * 10) / 10,
      meanR: Math.round(meanOf('R') * 10) / 10,
      classes: counts,
      lhMelodyBars: cls.bars.filter((b) => b.lhMelody).length,
      bars: cls.bars.length,
      warnings: imported.hints.warnings,
    };
    fs.writeFileSync(path.join(out, piece.notes), JSON.stringify({ piece, notes: list }, null, 1));
    kept.push(piece);
    console.log(`${p.id}: ${notes.length} notes (L ${L}, R ${R}), ${seconds.toFixed(1)} s, ${ts ? ts.join('/') : 'no grid'}, close ${counts.close} crossing ${counts.crossing} alternating ${counts.alternating} lhMelody ${counts.lhMelody} (${piece.lhMelodyBars}/${piece.bars} bars), hands by ${handSource}`);
  }
  fs.writeFileSync(path.join(out, 'pieces.json'), JSON.stringify({ source: spec.source, generated: new Date().toISOString(), pieces: kept, dropped }, null, 1));
  console.log(`${kept.length} pieces kept, ${dropped.length} dropped${dropped.length ? ': ' + dropped.map((d) => `${d.id} (${d.why})`).join('; ') : ''}`);
  console.log(`total ${kept.reduce((s, p) => s + (p.seconds as number), 0).toFixed(0)} s of music, ${kept.reduce((s, p) => s + (p.count as number), 0)} notes`);
}

main();
