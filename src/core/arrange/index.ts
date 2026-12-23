import { DEFAULT_ARRANGE_RULES, TPQ } from '../contracts.ts';
import type { Arrange, ArrangeContext, ArrangeEdit, ArrangeNote, ArrangeResult, AssessDifficulty, BarFlag, DifficultyReport, RhythmResult, UserEdit } from '../contracts.ts';
import { analyze } from './analysis.ts';
import type { Roles } from './analysis.ts';
import { analyzeDifficulty, reportOf } from './difficulty.ts';
import type { Analysis } from './difficulty.ts';
import { byTime, eventsOf } from './events.ts';
import { gradeOf } from './grades.ts';
import { makeGrid } from './grid.ts';
import type { Grid } from './grid.ts';
import { estimateKey } from './key.ts';
import { HAND_SIZE_SHIFT, LEVEL_RULES, capViolations, runLevel } from './rules.ts';
import type { AutoLevel } from './rules.ts';
import { Work } from './work.ts';

export { DEFAULT_ARRANGE_RULES };
export { CUTS, DIFFICULTY_LABELS, WEIGHTS } from './difficulty.ts';
export { HAND_SIZE_SHIFT, LEVEL_RULES } from './rules.ts';

export const assessDifficulty: AssessDifficulty = (notes, ctx) => graded(analyzeDifficulty(notes, ctx), notes);

function graded(a: Analysis, notes: ArrangeNote[]): DifficultyReport {
  const rep = reportOf(a);
  let t0 = Infinity;
  let t1 = -Infinity;
  let count = 0;
  for (const n of notes) {
    if (!(n.end > n.start)) continue;
    count++;
    if (n.start < t0) t0 = n.start;
    if (n.end > t1) t1 = n.end;
  }
  const seconds = count ? a.grid.seconds(t1) - a.grid.seconds(t0) : 0;
  const grade = gradeOf(rep.components, count, seconds);
  if (grade) rep.grade = grade;
  return rep;
}

export function rhythmContext(r: Pick<RhythmResult, 'beatTicks' | 'timeSignature' | 'pickupTicks' | 'tempos'>): ArrangeContext {
  const [num, den] = r.timeSignature;
  return {
    beatTicks: r.beatTicks > 0 ? r.beatTicks : TPQ,
    barTicks: Math.round((num * 4 * TPQ) / den),
    pickupTicks: Math.max(0, Math.round(r.pickupTicks)),
    timeSignature: r.timeSignature,
    tempos: r.tempos,
  };
}

// opts.transpose is not applied here, renderDraft transposes first
export const arrange: Arrange = (notes, ctx, opts) => {
  const grid = makeGrid(ctx);
  const key = estimateKey(notes);
  const reading = { key, readingWeight: opts.settings?.readingWeight };
  const before = graded(analyzeDifficulty(notes, ctx, reading), notes);
  const rules = { ...DEFAULT_ARRANGE_RULES, ...opts.rules };
  const shift = HAND_SIZE_SHIFT[opts.settings?.handSize ?? 'medium'];
  const live = notes.filter((n) => n.end > n.start);
  const roles = analyze(live, grid);
  const w = new Work(live, grid, roles);
  for (let level = 1; level <= opts.level; level++) runLevel(w, level as AutoLevel, rules, shift);

  const user = lastEdits(opts.user ?? [], w);
  const userOmit = new Set<number>();
  for (const u of user) {
    const s = w.states.get(u.id)!;
    if (u.op === 'restore') {
      s.omit = null;
      s.octave = null;
      s.extend = null;
      s.retime = null;
      s.pitch = s.src.pitch;
      s.start = s.src.start;
    } else if (u.op === 'omit') userOmit.add(u.id);
  }
  // must come after the restores
  for (const u of user) {
    if (u.op !== 'octave' && u.op !== 'move') continue;
    const s = w.states.get(u.id)!;
    s.omit = null;
    if (u.op === 'octave') {
      s.octave = null;
      s.pitch = s.src.pitch + u.value!;
    } else s.staff = u.value as 1 | 2;
  }
  const autoOmit = new Map([...w.states.values()].filter((s) => s.omit).map((s) => [s.src.id, s.omit!]));
  for (const id of userOmit) {
    const s = w.states.get(id)!;
    s.octave = null;
    s.extend = null;
    s.pitch = s.src.pitch;
    s.omit = { value: true, reason: 'user', seq: Infinity };
  }
  w.reindex();
  w.resolve();

  const auto: { seq: number; edit: ArrangeEdit }[] = [];
  const out: ArrangeNote[] = notes.filter((n) => !(n.end > n.start)).map((n) => ({ ...n }));
  for (const s of w.states.values()) {
    const id = s.src.id;
    const a = autoOmit.get(id);
    if (a) auto.push({ seq: a.seq, edit: { id, op: 'omit', reason: a.reason } });
    if (s.omit) continue;
    if (s.octave) auto.push({ seq: s.octave.seq, edit: { id, op: 'octave', value: s.octave.value, reason: s.octave.reason } });
    if (s.retime) auto.push({ seq: s.retime.seq, edit: { id, op: 'retime', value: s.start, reason: s.retime.reason } });
    if (s.extend && s.end !== s.src.end) auto.push({ seq: s.extend.seq, edit: { id, op: 'extend', value: s.end, reason: s.extend.reason } });
    out.push(w.view(s));
  }
  const edits = auto.sort((a, b) => a.seq - b.seq).map((a) => a.edit);
  for (const u of user) {
    const s = w.states.get(u.id)!;
    if (u.op === 'omit' && userOmit.has(u.id)) edits.push({ id: u.id, op: 'omit', reason: 'user' });
    else if (u.op === 'octave' && !s.omit && s.pitch !== s.src.pitch) edits.push({ id: u.id, op: 'octave', value: s.pitch - s.src.pitch, reason: 'user' });
    else if (u.op === 'move' && !s.omit && s.staff !== s.src.staff) edits.push({ id: u.id, op: 'move', value: s.staff, reason: 'user' });
  }
  out.sort(byTime);

  const after = graded(analyzeDifficulty(out, ctx, reading), out);
  if (opts.level > 0) {
    const shown = out.filter((n) => n.end > n.start);
    after.flags = [...(after.flags ?? []), ...levelFlags(live, shown, grid, roles, opts.level as AutoLevel, shift, new Set(user.map((u) => u.id)))];
  }
  const result: ArrangeResult = { notes: out, edits, before, after, kept: keptTags(out, grid, roles, user) };
  return result;
};

function lastEdits(user: UserEdit[], w: Work): UserEdit[] {
  const kind = (u: UserEdit) => (u.op === 'restore' ? 'omit' : u.op);
  const last = new Map<string, number>();
  user.forEach((u, i) => {
    const s = w.states.get(u.id);
    if (!s) return;
    const to = s.src.pitch + (u.value ?? 0);
    if (u.op === 'octave' && !(Number.isInteger(u.value) && u.value && to >= 0 && to <= 127)) return;
    if (u.op === 'move' && u.value !== 1 && u.value !== 2) return;
    last.set(`${u.id}:${kind(u)}`, i);
  });
  return [...last.values()].sort((a, b) => a - b).map((i) => user[i]);
}

function keptTags(out: ArrangeNote[], grid: Grid, roles: Roles, user: UserEdit[]): NonNullable<ArrangeResult['kept']> {
  const tags: NonNullable<ArrangeResult['kept']> = [];
  const pinned = new Set(user.filter((u) => u.op !== 'omit').map((u) => u.id));
  for (const n of out) {
    if (pinned.has(n.id)) tags.push({ id: n.id, tag: 'pinned' });
    else if (roles.melody.has(n.id)) tags.push({ id: n.id, tag: 'melody' });
    else if (roles.bass.has(n.id) && grid.weight(n.start) >= 0.6) tags.push({ id: n.id, tag: 'bass' });
    else if (grid.weight(n.start) === 1) tags.push({ id: n.id, tag: 'downbeat' });
  }
  return tags;
}

function levelFlags(src: ArrangeNote[], out: ArrangeNote[], grid: Grid, roles: Roles, level: AutoLevel, shift: number, edited: Set<number>): { bar: number; code: BarFlag }[] {
  const lim = LEVEL_RULES[level];
  const flags = new Map<string, { bar: number; code: BarFlag }>();
  const add = (bar: number, code: BarFlag) => flags.set(`${bar}:${code}`, { bar, code });

  const melodyOnsets = new Map<number, number>();
  for (const e of eventsOf(out, 1)) {
    if (!e.notes.some((n) => roles.melody.has(n.id))) continue;
    const b = grid.barOf(e.start);
    melodyOnsets.set(b, (melodyOnsets.get(b) ?? 0) + 1);
  }
  for (const [b, count] of melodyOnsets) {
    const T = Math.max(1, grid.seconds(grid.barStart(b + 1)) - grid.seconds(grid.barStart(b)));
    if (count / T > lim.melodyRate) add(b, 'melody-exceeds-level');
  }
  for (const v of capViolations(out, grid, level, shift)) if (v.ids.some((id) => edited.has(id))) add(grid.barOf(v.start), 'user-override');

  const beatOf = (t: number) => Math.floor((t - grid.origin) / grid.beat);
  const struck = new Set(out.map((n) => beatOf(n.start)));
  const sounding = (b: number) => {
    const t = grid.origin + b * grid.beat;
    return out.some((n) => n.start <= t && n.end > t);
  };
  for (const b of new Set(src.map((n) => beatOf(n.start)))) if (!struck.has(b) && !sounding(b)) add(grid.barOf(grid.origin + b * grid.beat), 'pulse-gap');

  if (lim.range) {
    const [lo, hi] = lim.range;
    for (const n of out) if (n.pitch < lo || n.pitch > hi) add(grid.barOf(n.start), 'range');
  }
  return [...flags.values()].sort((a, b) => a.bar - b.bar || a.code.localeCompare(b.code));
}
