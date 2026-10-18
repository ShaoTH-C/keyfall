export interface El {
  name: string;
  attrs: Record<string, string>;
  children: El[];
  text: string;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (_, e: string) =>
    e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : (ENTITIES[e] ?? `&${e};`),
  );

export function parseXml(xml: string): El {
  const root: El = { name: '#root', attrs: {}, children: [], text: '' };
  const stack = [root];
  const re = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<\/([\w:.-]+)\s*>|<([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*"[^"]*")*)\s*(\/?)>|([^<]+)/g;
  for (let m = re.exec(xml); m; m = re.exec(xml)) {
    const top = stack[stack.length - 1];
    if (m[1]) {
      if (top.name !== m[1]) throw new Error(`mismatched </${m[1]}> in <${top.name}>`);
      stack.pop();
    } else if (m[2]) {
      const attrs: Record<string, string> = {};
      for (const a of m[3].matchAll(/([\w:.-]+)\s*=\s*"([^"]*)"/g)) attrs[a[1]] = decode(a[2]);
      const el: El = { name: m[2], attrs, children: [], text: '' };
      top.children.push(el);
      if (!m[4]) stack.push(el);
    } else if (m[5]) top.text += decode(m[5]);
  }
  if (stack.length !== 1) throw new Error(`unclosed <${stack[stack.length - 1].name}>`);
  return root;
}

export const child = (e: El | undefined, name: string) => e?.children.find((c) => c.name === name);
export const kids = (e: El | undefined, name: string) => e?.children.filter((c) => c.name === name) ?? [];
export const textOf = (e: El | undefined, name: string) => child(e, name)?.text.trim();
export function find(e: El, name: string, out: El[] = []): El[] {
  for (const c of e.children) {
    if (c.name === name) out.push(c);
    find(c, name, out);
  }
  return out;
}

const QUARTERS: Record<string, number> = {
  breve: 8, whole: 4, half: 2, quarter: 1, eighth: 0.5, '16th': 0.25, '32nd': 0.125, '64th': 0.0625, '128th': 0.03125,
};

export interface LintResult {
  problems: string[];
  heads: number;
  measures: number;
}

export function lintMusicXml(xml: string): LintResult {
  const doc = parseXml(xml);
  const problems: string[] = [];
  const part = find(doc, 'part')[0];
  if (!part) return { problems: ['no part'], heads: 0, measures: 0 };
  let divisions = 0;
  let barQuarters = 4;
  let heads = 0;
  let offset = 0;
  let pedalDown = false;
  const openTies = new Map<string, number>();
  const slursOpen = new Set<string>();
  const wedgesOpen = new Set<string>();
  const measures = kids(part, 'measure');
  for (const m of measures) {
    const label = `bar ${m.attrs.number}`;
    for (const a of kids(m, 'attributes')) {
      const d = textOf(a, 'divisions');
      if (d) divisions = Number(d);
      const time = child(a, 'time');
      if (time) barQuarters = (Number(textOf(time, 'beats')) * 4) / Number(textOf(time, 'beat-type'));
    }
    const bar = barQuarters * divisions;
    const implicit = m.attrs.implicit === 'yes';
    if (textOf(child(m, 'note'), 'staff') !== '1') problems.push(`${label}: does not start on staff 1`);
    let pos = 0;
    let chordStart = 0;
    let chordDur = 0;
    let pendingDirection = false;
    const voiceEnd = new Map<string, number>();
    const beamOpen = new Map<string, boolean>();
    const tupletOpen = new Map<string, boolean>();
    const tupletFill = new Map<string, { sum: number; span: number }>();
    const spans = new Map<string, { index: number; beam?: number; tuplet?: number; beams: number[][]; tuplets: number[][] }>();
    for (const c of m.children) {
      if (c.name === 'backup') {
        pos -= Number(textOf(c, 'duration'));
        if (pos < 0) problems.push(`${label}: backup past the bar start`);
        if (pendingDirection) problems.push(`${label}: direction followed by a backup`);
        continue;
      }
      if (c.name === 'forward') {
        pos += Number(textOf(c, 'duration'));
        pendingDirection = false;
        continue;
      }
      if (c.name === 'direction') {
        const offset = textOf(c, 'offset');
        if (offset !== undefined && !Number.isInteger(Number(offset))) problems.push(`${label}: fractional offset ${offset}`);
        if (offset !== undefined && pos + Number(offset) > bar) problems.push(`${label}: direction offset past the bar line`);
        for (const t of kids(child(c, 'direction-type'), 'wedge')) {
          const n = t.attrs.number ?? '1';
          if (t.attrs.type === 'stop') {
            if (!wedgesOpen.has(n)) problems.push(`${label}: hairpin ${n} stops without a start`);
            wedgesOpen.delete(n);
          } else {
            if (wedgesOpen.has(n)) problems.push(`${label}: hairpin ${n} starts while open`);
            wedgesOpen.add(n);
          }
        }
        for (const t of kids(child(c, 'direction-type'), 'pedal')) {
          if (t.attrs.type === 'start' && pedalDown) problems.push(`${label}: pedal down twice`);
          if (t.attrs.type !== 'start' && !pedalDown) problems.push(`${label}: pedal ${t.attrs.type} while up`);
          pedalDown = t.attrs.type !== 'stop';
        }
        if (find(c, 'dynamics').length || find(c, 'wedge').length || find(c, 'pedal').length || find(c, 'rehearsal').length) pendingDirection = true;
        continue;
      }
      if (c.name !== 'note') continue;
      pendingDirection = false;
      const dur = Number(textOf(c, 'duration'));
      const voice = textOf(c, 'voice') ?? '?';
      const isChord = !!child(c, 'chord');
      for (const s of find(c, 'slur')) {
        const n = s.attrs.number ?? '1';
        if (s.attrs.type === 'stop') {
          if (!slursOpen.has(n)) problems.push(`${label}: slur ${n} stops without a start`);
          slursOpen.delete(n);
        } else {
          if (slursOpen.has(n)) problems.push(`${label}: slur ${n} starts while open`);
          slursOpen.add(n);
        }
      }
      const artics = find(c, 'articulations');
      if (artics.length > 1 || (artics.length && isChord)) problems.push(`${label}: articulations on a chord note`);
      const start = isChord ? chordStart : pos;
      if (isChord && dur !== chordDur) problems.push(`${label}: chord note lasts ${dur}, chord ${chordDur}`);
      if (!isChord) {
        pos += dur;
        chordStart = start;
        chordDur = dur;
      }
      if (!implicit && start + dur > bar) problems.push(`${label}: voice ${voice} runs past the bar line`);
      voiceEnd.set(voice, Math.max(voiceEnd.get(voice) ?? 0, start + dur));
      const rest = child(c, 'rest');
      const type = textOf(c, 'type');
      const tm = child(c, 'time-modification');
      if (!type && rest?.attrs.measure !== 'yes') problems.push(`${label}: note without <type>`);
      if (type) {
        const dots = kids(c, 'dot').length;
        const ratio = tm ? Number(textOf(tm, 'normal-notes')) / Number(textOf(tm, 'actual-notes')) : 1;
        const expect = QUARTERS[type] * (2 - 2 ** -dots) * ratio * divisions;
        if (Math.abs(expect - dur) > 1e-9) problems.push(`${label}: ${type}${'.'.repeat(dots)} lasts ${dur}, expected ${expect}`);
      }
      if (!rest) {
        heads++;
        const p = child(c, 'pitch');
        const key = `${voice}:${textOf(p, 'step')}${textOf(p, 'alter') ?? ''}${textOf(p, 'octave')}`;
        const ties = kids(c, 'tie').map((t) => t.attrs.type);
        const tied = find(c, 'tied').map((t) => t.attrs.type);
        if (ties.join() !== tied.join()) problems.push(`${label}: <tie> ${ties} but <tied> ${tied}`);
        if (ties.includes('stop')) {
          if (openTies.get(key) !== offset + start) problems.push(`${label}: tie stop on ${key} without a start`);
          openTies.delete(key);
        }
        if (ties.includes('start')) openTies.set(key, offset + start + dur);
      }
      if (isChord) continue;
      const level1 = kids(c, 'beam').find((b) => b.attrs.number === '1')?.text.trim();
      let span = spans.get(voice);
      if (!span) spans.set(voice, (span = { index: 0, beams: [], tuplets: [] }));
      const index = span.index++;
      if (level1 === 'begin') span.beam = index;
      if (level1 === 'end' && span.beam !== undefined) span.beams.push([span.beam, index]);
      const open = beamOpen.get(voice) ?? false;
      if (rest && level1) problems.push(`${label}: beamed rest`);
      if (level1 === 'begin' && open) problems.push(`${label}: beam begins inside a beam`);
      if ((level1 === 'continue' || level1 === 'end') && !open) problems.push(`${label}: beam ${level1} outside a beam`);
      if (!level1 && open) problems.push(`${label}: unbeamed element inside a beam`);
      if (level1 === 'begin') beamOpen.set(voice, true);
      if (level1 === 'end') beamOpen.set(voice, false);
      const marks = find(c, 'tuplet').map((t) => t.attrs.type);
      if (marks.includes('start')) span.tuplet = index;
      if (marks.includes('stop') && span.tuplet !== undefined) span.tuplets.push([span.tuplet, index]);
      if (marks.includes('start')) {
        if (tupletOpen.get(voice)) problems.push(`${label}: nested tuplet`);
        tupletOpen.set(voice, true);
        const unit = QUARTERS[textOf(tm, 'normal-type') ?? type ?? ''] ?? 0;
        tupletFill.set(voice, { sum: 0, span: Number(textOf(tm, 'normal-notes')) * unit * divisions });
      }
      if (tm && !tupletOpen.get(voice)) problems.push(`${label}: time-modification outside a tuplet`);
      if (!tm && tupletOpen.get(voice)) problems.push(`${label}: plain value inside a tuplet`);
      const fill = tupletFill.get(voice);
      if (fill && tupletOpen.get(voice)) fill.sum += dur;
      if (marks.includes('stop')) {
        if (!tupletOpen.get(voice)) problems.push(`${label}: tuplet stop without a start`);
        else if (fill && Math.abs(fill.sum - fill.span) > 1e-9) problems.push(`${label}: tuplet in voice ${voice} lasts ${fill.sum}, expected ${fill.span}`);
        tupletOpen.set(voice, false);
      }
    }
    for (const [v, open] of beamOpen) if (open) problems.push(`${label}: beam left open in voice ${v}`);
    for (const [v, sp] of spans) {
      for (const [b0, b1] of sp.beams) {
        for (const [t0, t1] of sp.tuplets) {
          const apart = b1 < t0 || t1 < b0;
          if (!apart && !(t0 <= b0 && b1 <= t1) && !(b0 <= t0 && t1 <= b1)) problems.push(`${label}: beam crosses a tuplet edge in voice ${v}`);
        }
      }
    }
    for (const [v, open] of tupletOpen) if (open) problems.push(`${label}: tuplet left open in voice ${v}`);
    if (pendingDirection) problems.push(`${label}: direction after the last note`);
    for (const v of ['1', '5']) {
      const end = voiceEnd.get(v);
      if (end === undefined) problems.push(`${label}: voice ${v} is empty`);
      else if (!implicit && end !== bar) problems.push(`${label}: voice ${v} ends at ${end} of ${bar}`);
    }
    if (implicit && voiceEnd.get('1') !== voiceEnd.get('5')) problems.push(`${label}: pickup staves differ in length`);
    offset += implicit ? (voiceEnd.get('1') ?? 0) : bar;
  }
  for (const key of openTies.keys()) problems.push(`tie on ${key} never stops`);
  for (const n of slursOpen) problems.push(`slur ${n} never stops`);
  for (const n of wedgesOpen) problems.push(`hairpin ${n} never stops`);
  if (pedalDown) problems.push('pedal never released');
  return { problems, heads, measures: measures.length };
}
