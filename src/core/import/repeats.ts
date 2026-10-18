export interface Marks {
  forward: boolean;
  backward: number;
  ending?: number[];
  endingStop: boolean;
  dacapo: boolean;
  dalsegno?: string;
  segno?: string;
  coda?: string;
  toCoda?: string;
  fine: boolean;
}

export const noMarks = (): Marks => ({ forward: false, backward: 0, endingStop: false, dacapo: false, fine: false });

export function mergeMarks(list: Marks[]): Marks {
  const out = noMarks();
  for (const m of list) {
    out.forward ||= m.forward;
    out.backward = Math.max(out.backward, m.backward);
    out.ending ??= m.ending;
    out.endingStop ||= m.endingStop;
    out.dacapo ||= m.dacapo;
    out.dalsegno ??= m.dalsegno;
    out.segno ??= m.segno;
    out.coda ??= m.coda;
    out.toCoda ??= m.toCoda;
    out.fine ||= m.fine;
  }
  return out;
}

// no repeats after D.C. or D.S., only the last volta
export function playOrder(marks: Marks[], warnings: string[]): number[] {
  const n = marks.length;
  const endings = new Map<number, { last: number; numbers: number[] }>();
  for (let i = 0; i < n; i++) {
    if (!marks[i].ending) continue;
    let last = i;
    while (last < n - 1 && !marks[last].endingStop && !marks[last + 1].ending) last++;
    endings.set(i, { last, numbers: marks[i].ending! });
  }
  const lasts = new Set([...endings.values()].map((e) => e.last));
  const finalVolta = new Map<number, number>();
  const starts = [...endings.keys()].sort((a, b) => a - b);
  for (let g = 0; g < starts.length; ) {
    let h = g;
    while (h + 1 < starts.length && starts[h + 1] === endings.get(starts[h])!.last + 1) h++;
    const top = Math.max(0, ...starts.slice(g, h + 1).flatMap((s) => endings.get(s)!.numbers));
    for (let k = g; k <= h; k++) finalVolta.set(starts[k], top);
    g = h + 1;
  }
  const find = (key: 'segno' | 'coda', name: string, from: number) => {
    const hits = marks.map((m, i) => (m[key] !== undefined && i >= from ? i : -1)).filter((i) => i >= 0);
    return hits.find((i) => marks[i][key] === name) ?? hits[0] ?? -1;
  };

  const order: number[] = [];
  const taken = new Map<number, number>();
  let i = 0;
  let start = 0;
  let pass = 1;
  let jumped = false;
  let repeats = 0;
  let jumps = 0;
  let lost = 0;
  while (i < n) {
    if (order.length > 64 * n) {
      warnings.push('the repeat structure could not be expanded: the music is read once, as written');
      return marks.map((_, k) => k);
    }
    const m = marks[i];
    if (m.forward && i !== start) {
      start = i;
      pass = 1;
    }
    const volta = endings.get(i);
    if (volta && volta.numbers.length && (jumped ? !volta.numbers.includes(finalVolta.get(i)!) : pass > 1 && !volta.numbers.includes(pass))) {
      i = volta.last + 1;
      continue;
    }
    order.push(i);
    if (jumped && m.fine) break;
    if (jumped && m.toCoda !== undefined) {
      const to = find('coda', m.toCoda, i + 1);
      if (to >= 0) {
        i = to;
        continue;
      }
      lost++;
    }
    if (!jumped && m.backward) {
      const done = taken.get(i) ?? 1;
      if (done < m.backward) {
        taken.set(i, done + 1);
        pass++;
        repeats++;
        i = start;
        continue;
      }
      taken.delete(i);
      start = i + 1;
      pass = 1;
    } else if (lasts.has(i)) {
      start = i + 1;
      pass = 1;
    }
    if (!jumped && (m.dacapo || m.dalsegno !== undefined)) {
      const to = m.dacapo ? 0 : find('segno', m.dalsegno!, 0);
      if (to >= 0) {
        jumped = true;
        jumps++;
        i = to;
        continue;
      }
      lost++;
    }
    i++;
  }
  if (repeats) warnings.push(`repeats expanded: ${repeats}`);
  if (jumps) warnings.push(`D.C./D.S. jumps followed: ${jumps}`);
  if (lost) warnings.push(`${lost} D.S./To Coda jumps without a segno or coda not followed`);
  return order;
}
