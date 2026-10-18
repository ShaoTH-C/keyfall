import { TPQ } from '../../contracts.ts';
import { BEAMS, beamWindows, type Meter } from './meter.ts';
import type { BeamValue, EngravedEvent } from './types.ts';

const EIGHTH = TPQ / 2;

const beamCount = (e: EngravedEvent) => (e.kind === 'chord' && e.type ? BEAMS[e.type] : 0);

function writtenPos(e: EngravedEvent, barStart: number): number {
  const t = e.tuplet;
  return t ? ((e.start - t.start) * t.actual) / t.normal : e.start - barStart;
}

export function assignBeams(events: EngravedEvent[], meter: Meter, barStart: number): EngravedEvent[][] {
  const { size, mergePairs } = beamWindows(meter);
  const windowOf = (e: EngravedEvent) =>
    e.tuplet && e.tuplet.end - e.tuplet.start >= meter.beat ? -1 - e.tuplet.start : Math.floor((e.start - barStart) / size);

  const runs: EngravedEvent[][] = [];
  let cur: EngravedEvent[] = [];
  let curWin = 0;
  for (const e of events) {
    if (!beamCount(e)) {
      if (cur.length) runs.push(cur);
      cur = [];
      continue;
    }
    const w = windowOf(e);
    if (cur.length && w !== curWin) {
      runs.push(cur);
      cur = [];
    }
    cur.push(e);
    curWin = w;
  }
  if (cur.length) runs.push(cur);

  const groups: EngravedEvent[][] = [];
  for (let i = 0; i < runs.length; i++) {
    const a = runs[i];
    const b = runs[i + 1];
    if (mergePairs && b && joinable(a, b, size, barStart)) {
      groups.push([...a, ...b]);
      i++;
    } else groups.push(a);
  }
  for (const e of events) e.beams = [];
  const beamed = groups.flatMap((g) => nestWithTuplets(g, events)).filter((g) => g.length >= 2);
  for (const g of beamed) writeBeams(g, barStart);
  return beamed;
}

// Verovio pulls a beam across a tuplet edge into the tuplet and mistimes every later note
function nestWithTuplets(g: EngravedEvent[], events: EngravedEvent[]): EngravedEvent[][] {
  const inGroup = new Set(g);
  const key = (e: EngravedEvent) => {
    const t = e.tuplet;
    if (!t) return -1;
    return events.every((x) => x.tuplet?.start !== t.start || inGroup.has(x)) ? -1 : t.start;
  };
  const out: EngravedEvent[][] = [];
  let last: number | undefined;
  for (const e of g) {
    const k = key(e);
    if (k !== last || !out.length) out.push([]);
    out[out.length - 1].push(e);
    last = k;
  }
  return out;
}

function plainEighths(run: EngravedEvent[], winStart: number, size: number): boolean {
  if (run[0].start !== winStart || run[run.length - 1].end !== winStart + size) return false;
  return run.every((e) => !e.tuplet && beamCount(e) === 1);
}

function joinable(a: EngravedEvent[], b: EngravedEvent[], size: number, barStart: number): boolean {
  const wa = Math.floor((a[0].start - barStart) / size);
  const wb = Math.floor((b[0].start - barStart) / size);
  if (wa % 2 !== 0 || wb !== wa + 1) return false;
  return plainEighths(a, barStart + wa * size, size) && plainEighths(b, barStart + wb * size, size);
}

function writeBeams(g: EngravedEvent[], barStart: number): void {
  const n = g.map(beamCount);
  const last = g.length - 1;
  const subBreak = (j: number, level: number) =>
    level >= 3 && !g[j].tuplet && (g[j].start - barStart) % EIGHTH === 0;
  for (let i = 0; i <= last; i++) {
    const beams: BeamValue[] = [i === 0 ? 'begin' : i === last ? 'end' : 'continue'];
    for (let level = 2; level <= n[i]; level++) {
      const left = i > 0 && n[i - 1] >= level && !subBreak(i, level);
      const right = i < last && n[i + 1] >= level && !subBreak(i + 1, level);
      if (left && right) beams.push('continue');
      else if (left) beams.push('end');
      else if (right) beams.push('begin');
      else if (i === 0) beams.push('forward hook');
      else if (i === last) beams.push('backward hook');
      else {
        const grid = TPQ >> (level - 1);
        beams.push(writtenPos(g[i], barStart) % grid === 0 ? 'forward hook' : 'backward hook');
      }
    }
    g[i].beams = beams;
  }
}
