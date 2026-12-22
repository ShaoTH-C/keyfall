import { DEFAULT_ARRANGE_RULES } from '../../core/contracts.ts';
import type { ArrangeEdit, ArrangeLevel, ArrangeOptions, ArrangeRules, ArrangementReport, BarFlag, DifficultyReport, EditReason, UserEdit } from '../../core/contracts.ts';
import type { Mode } from './music.ts';
import { tr } from '../../core/lang.ts';

export const LEVELS: { value: ArrangeLevel; label: string }[] = [
  { value: 0, label: tr('原样', 'As written') },
  { value: 1, label: tr('高级', 'Advanced') },
  { value: 2, label: tr('中级', 'Intermediate') },
  { value: 3, label: tr('初级', 'Easy') },
  { value: 4, label: tr('入门', 'Beginner') },
];

const DIFFICULTY = [tr('入门', 'Beginner'), tr('初级', 'Easy'), tr('中级', 'Intermediate'), tr('高级', 'Advanced'), tr('专业', 'Professional')];

export function difficultyName(level: DifficultyReport['level']): string {
  return DIFFICULTY[level - 1] ?? '–';
}

export const RULES: { key: keyof ArrangeRules; label: string; hint: string }[] = [
  { key: 'doublings', label: tr('去八度叠加', 'Drop octave doublings'), hint: tr('同一只手里的八度重复只留一个音', 'Keep one note of an octave in the same hand') },
  { key: 'chords', label: tr('和弦减薄', 'Thin out chords'), hint: tr('和弦的音数减到目标难度的上限', 'No more notes in a chord than the target allows') },
  { key: 'span', label: tr('限制跨度', 'Limit the stretch'), hint: tr('超出手的跨度的音删掉或移八度', 'Notes out of reach are removed or moved by an octave') },
  { key: 'accompaniment', label: tr('简化伴奏', 'Simplify the accompaniment'), hint: tr('左手分解和弦改成低音加柱式和弦', 'Broken left-hand chords become a bass note and a chord') },
  { key: 'ornaments', label: tr('去装饰音', 'Drop ornaments'), hint: tr('倚音和很短的装饰音', 'Grace notes and very short ornaments') },
  { key: 'passing', label: tr('精简经过音', 'Thin out passing notes'), hint: tr('旋律里很快的经过音', 'Fast passing notes in the melody') },
  { key: 'secondVoice', label: tr('去第二声部', 'Drop the second voice'), hint: tr('同一只手里的内声部', 'The inner voice in the same hand') },
  { key: 'retime', label: tr('伴奏对齐拍点', 'Accompaniment on the beat'), hint: tr('只在入门档起作用：伴奏里提前的音和十六分音对到拍上', 'Beginner only: early notes and sixteenths in the accompaniment move onto the beat') },
];

export const REASONS: Record<EditReason, string> = {
  duplicate: tr('重复音', 'Doubled note'),
  doubling: tr('八度叠加', 'Octave doubling'),
  ornament: tr('装饰音', 'Ornament'),
  chord: tr('和弦减薄', 'Chord too thick'),
  span: tr('跨度', 'Stretch'),
  leap: tr('大跳', 'Leap'),
  speed: tr('太快', 'Too fast'),
  restrike: tr('同音连击', 'Repeated key'),
  accompaniment: tr('伴奏', 'Accompaniment'),
  'second-voice': tr('第二声部', 'Second voice'),
  passing: tr('经过音', 'Passing note'),
  range: tr('音域', 'Range'),
  user: tr('手动', 'By hand'),
};

export type HandSize = 'small' | 'medium' | 'large';

export const HAND_SIZES: { value: HandSize; label: string; title: string }[] = [
  { value: 'small', label: tr('小', 'Small'), title: tr('跨度上限少两个半音', 'Two semitones less reach') },
  { value: 'medium', label: tr('中', 'Medium'), title: tr('默认', 'Default') },
  { value: 'large', label: tr('大', 'Large'), title: tr('跨度上限多两个半音', 'Two semitones more reach') },
];

export interface ArrangeUi {
  level: ArrangeLevel;
  rules: ArrangeRules;
  // semitones
  transpose: number;
  chords: 'auto' | 'off';
  handSize: HandSize;
  user: UserEdit[];
}

export const PLAIN: ArrangeUi = { level: 0, rules: DEFAULT_ARRANGE_RULES, transpose: 0, chords: 'auto', handSize: 'medium', user: [] };

export function toArrangeOptions(a: ArrangeUi): ArrangeOptions {
  const o: ArrangeOptions = { level: a.level };
  const changed = RULES.filter((r) => a.rules[r.key] !== DEFAULT_ARRANGE_RULES[r.key]);
  if (changed.length) o.rules = Object.fromEntries(changed.map((r) => [r.key, a.rules[r.key]])) as Partial<ArrangeRules>;
  if (a.transpose) o.transpose = a.transpose;
  if (a.user.length) o.user = a.user;
  if (a.handSize !== 'medium') o.settings = { handSize: a.handSize };
  return o;
}

// edit lists compare by identity, the helpers return the same array when nothing changed
export function sameArrange(a: ArrangeUi, b: ArrangeUi): boolean {
  return (
    a.level === b.level &&
    a.transpose === b.transpose &&
    a.chords === b.chords &&
    a.handSize === b.handSize &&
    a.user === b.user &&
    RULES.every((r) => a.rules[r.key] === b.rules[r.key])
  );
}

export function plainOf(a: ArrangeUi): ArrangeUi {
  return { ...PLAIN, chords: a.chords, handSize: a.handSize };
}

export function isSimplified(a: Pick<ArrangeUi, 'level' | 'user'>): boolean {
  return a.level > 0 || a.user.length > 0;
}

export function isPlain(a: ArrangeUi): boolean {
  return !isSimplified(a) && a.transpose === 0 && RULES.every((r) => a.rules[r.key] === DEFAULT_ARRANGE_RULES[r.key]);
}

export function isEdited(report: Pick<ArrangementReport, 'edits'> | undefined): boolean {
  return !!report?.edits.length;
}

export function variantSuffix(transpose: number, report: Pick<ArrangementReport, 'edits'> | undefined): string {
  const parts: string[] = [];
  if (isEdited(report)) parts.push(tr('简化', 'simplified'));
  if (transpose) parts.push(`${tr('移调', 'transposed')} ${transpose > 0 ? '+' : ''}${transpose}`);
  return parts.length ? tr(`（${parts.join('，')}）`, ` (${parts.join(', ')})`) : '';
}

// n<id>, n<id>-<piece> for tied notes, x<k> on collisions
export function noteIdOf(svgId: string): number | null {
  const m = /^n(\d+)(?:-\d+)?(?:x\d+)?$/.exec(svgId);
  return m ? Number(m[1]) : null;
}

type Kind = 'omit' | 'octave' | 'move' | 'merge' | 'split';
const kind = (op: UserEdit['op']): Kind => (op === 'restore' ? 'omit' : op);

function put(user: UserEdit[], e: UserEdit): UserEdit[] {
  return [...user.filter((u) => u.id !== e.id || kind(u.op) !== kind(e.op)), e];
}

function drop(user: UserEdit[], id: number, k: Kind): UserEdit[] {
  return user.filter((u) => u.id !== id || kind(u.op) !== k);
}

function find(user: UserEdit[], id: number, k: Kind): UserEdit | undefined {
  return user.find((u) => u.id === id && kind(u.op) === k);
}

export function omitState(user: UserEdit[], id: number): 'omit' | 'restore' | null {
  const e = find(user, id, 'omit');
  return e ? (e.op as 'omit' | 'restore') : null;
}

export function omitNote(user: UserEdit[], id: number): UserEdit[] {
  return omitState(user, id) === 'omit' ? user : put(user, { id, op: 'omit' });
}

export function restoreNote(user: UserEdit[], id: number, autoOmitted: boolean): UserEdit[] {
  const s = omitState(user, id);
  if (s === 'restore') return user;
  if (s === 'omit' && !autoOmitted) return drop(user, id, 'omit');
  return put(user, { id, op: 'restore' });
}

export function octaveOf(user: UserEdit[], id: number): number {
  return find(user, id, 'octave')?.value ?? 0;
}

export function shiftOctave(user: UserEdit[], id: number, dir: 1 | -1): UserEdit[] {
  const next = octaveOf(user, id) + 12 * dir;
  if (Math.abs(next) > 12) return user;
  return next === 0 ? drop(user, id, 'octave') : put(user, { id, op: 'octave', value: next });
}

export function movedTo(user: UserEdit[], id: number): 1 | 2 | null {
  const v = find(user, id, 'move')?.value;
  return v === 1 || v === 2 ? v : null;
}

export function switchHand(user: UserEdit[], id: number, staff: 1 | 2): UserEdit[] {
  if (movedTo(user, id) !== null) return drop(user, id, 'move');
  return put(user, { id, op: 'move', value: staff === 1 ? 2 : 1 });
}

export function userCounts(user: UserEdit[]): { omitted: number; restored: number; changed: number } {
  const changed = new Set<number>();
  let omitted = 0;
  let restored = 0;
  for (const u of user) {
    if (u.op === 'omit') omitted++;
    else if (u.op === 'restore') restored++;
    else changed.add(u.id);
  }
  return { omitted, restored, changed: changed.size };
}

export function autoOmitted(report: ArrangementReport | undefined, id: number): boolean {
  return !!report?.edits.some((e) => e.id === id && e.op === 'omit' && e.reason !== 'user');
}

export interface Marks {
  omitted: Set<number>;
  changed: Set<number>;
}

const CHANGE_OPS = new Set<ArrangeEdit['op']>(['octave', 'move', 'extend', 'retime']);

const changedByHand = (user: UserEdit[], id: number) => octaveOf(user, id) !== 0 || movedTo(user, id) !== null;

export function diffMarks(report: ArrangementReport, user: UserEdit[], scoredUser: UserEdit[]): Marks {
  const omitted = new Set(report.omitted);
  const changed = new Set(report.edits.filter((e) => CHANGE_OPS.has(e.op)).map((e) => e.id));
  if (user !== scoredUser) {
    for (const id of new Set([...user, ...scoredUser].map((u) => u.id))) {
      const now = omitState(user, id);
      if (now === 'omit') omitted.add(id);
      else if (now === 'restore') omitted.delete(id);
      else if (omitState(scoredUser, id)) {
        if (autoOmitted(report, id)) omitted.add(id);
        else omitted.delete(id);
      }
      if (changedByHand(user, id)) changed.add(id);
      else if (changedByHand(scoredUser, id) && !report.edits.some((e) => e.id === id && CHANGE_OPS.has(e.op) && e.reason !== 'user')) changed.delete(id);
    }
  }
  for (const id of omitted) changed.delete(id);
  return { omitted, changed };
}

export const FLAG_TEXT: Record<BarFlag, string> = {
  'melody-exceeds-level': tr('旋律本身就比{level}难，没有动', 'The melody itself is harder than {level}; left as it is'),
  'user-override': tr('手动修改超出{level}的上限', 'Changes by hand go beyond {level}'),
  'pulse-gap': tr('这小节有一拍两手都休止', 'Both hands rest for a beat'),
  'hand-split-suspect': tr('疑似分手错误', 'The hands may be split wrongly'),
  range: tr('有音超出{level}的音域，没有动', 'Notes outside the range of {level}; left as they are'),
  'tempo-unknown': tr('没有速度，快慢是估的', 'No tempo given; the speed is a guess'),
};

export interface FlagNote {
  code: BarFlag;
  text: string;
  bars: number[];
}

const PIECE_FLAGS = new Set<BarFlag>(['tempo-unknown']);

export function flagNotes(flags: { bar: number; code: BarFlag }[] | undefined, level: string): FlagNote[] {
  const out: FlagNote[] = [];
  for (const code of Object.keys(FLAG_TEXT) as BarFlag[]) {
    const bars = [...new Set((flags ?? []).filter((f) => f.code === code).map((f) => f.bar))].sort((a, b) => a - b);
    if (bars.length) out.push({ code, text: FLAG_TEXT[code].replace('{level}', level), bars: PIECE_FLAGS.has(code) ? [] : bars });
  }
  return out;
}

export function levelHint(level: DifficultyReport['level']): string {
  const now = difficultyName(level);
  const easier = LEVELS.filter((l) => l.value > 5 - level).map((l) => l.label);
  if (!easier.length) return tr(`原样是${now}，已经是最低的一档。`, `As written it is ${now}, the lowest level.`);
  const list = easier.length > 1 ? `${easier.slice(0, -1).join(tr('、', ', '))}${tr('或', ' or ')}${easier[easier.length - 1]}` : easier[0];
  return tr(`原样是${now}；选${list}才会删音。`, `As written it is ${now}; only ${list} takes notes out.`);
}

export function barsText(bars: number[], pickup: boolean, max = 6): string {
  const shown = bars.slice(0, max);
  const lead = pickup && shown[0] === 0;
  const nums = (lead ? shown.slice(1) : shown).map((b) => (pickup ? b : b + 1));
  const parts = [lead ? tr('弱起', 'pickup') : '', nums.length ? tr(`第 ${nums.join('、')} 小节`, `bar${nums.length > 1 ? 's' : ''} ${nums.join(', ')}`) : ''].filter(Boolean);
  return parts.join(tr('、', ', ')) + (bars.length > max ? tr(`等 ${bars.length} 处`, ` and ${bars.length - max} more`) : '');
}

export interface History {
  past: ArrangeUi[];
  future: ArrangeUi[];
}

export const NO_HISTORY: History = { past: [], future: [] };
const HISTORY_MAX = 200;

export function record(h: History, current: ArrangeUi): History {
  return { past: [...h.past.slice(-(HISTORY_MAX - 1)), current], future: [] };
}

export interface ReasonCount {
  reason: EditReason;
  label: string;
  omitted: number;
  changed: number;
}

export function reasonCounts(edits: ArrangeEdit[]): ReasonCount[] {
  const by = new Map<EditReason, { omitted: Set<number>; changed: Set<number> }>();
  for (const e of edits) {
    let c = by.get(e.reason);
    if (!c) by.set(e.reason, (c = { omitted: new Set(), changed: new Set() }));
    (e.op === 'omit' ? c.omitted : c.changed).add(e.id);
  }
  return (Object.keys(REASONS) as EditReason[])
    .filter((r) => by.has(r))
    .map((r) => {
      const c = by.get(r)!;
      return { reason: r, label: REASONS[r], omitted: c.omitted.size, changed: c.changed.size };
    });
}

export interface ArrangeTally {
  omitted: number;
  changed: number;
  percent: number;
}

export function tally(report: ArrangementReport, kept: number): ArrangeTally {
  const omitted = report.omitted.length;
  const gone = new Set(report.omitted);
  const changed = new Set(report.edits.filter((e) => e.op !== 'omit' && !gone.has(e.id)).map((e) => e.id)).size;
  const total = kept + omitted;
  return { omitted, changed, percent: total ? Math.round((omitted / total) * 100) : 0 };
}

export function countText(omitted: number, restored: number): string {
  if (!omitted && !restored) return tr('没有手动修改', 'No changes by hand');
  const parts: string[] = [];
  if (omitted) parts.push(tr(`手动删了 ${omitted} 个`, `${omitted} removed by hand`));
  if (restored) parts.push(tr(`恢复 ${restored} 个`, `${restored} put back`));
  return parts.join(tr('、', ', '));
}

export function barLabel(i: number, pickup: boolean): string {
  if (pickup) return i === 0 ? tr('弱起小节', 'Pickup bar') : tr(`第 ${i} 小节`, `Bar ${i}`);
  return tr(`第 ${i + 1} 小节`, `Bar ${i + 1}`);
}

// F♯ major over G♭, e♭ minor over d♯, as in the pitch stage
export function transposeFifths(fifths: number, semis: number, mode: Mode): number {
  if (semis % 12 === 0) return fifths;
  const f = ((((fifths + 7 * semis + 6) % 12) + 12) % 12) - 6;
  return f === -6 && mode === 'major' ? 6 : f;
}

export const TRANSPOSE_STEPS = [-2, -1, 0, 1, 2];

export function transposeText(semis: number): string {
  if (!semis) return tr('不移调', 'As written');
  const n = Math.abs(semis);
  return tr(`${semis > 0 ? '升' : '降'} ${n} 个半音`, `${semis > 0 ? 'Up' : 'Down'} ${n} semitone${n > 1 ? 's' : ''}`);
}

const KEY_LIMIT: Partial<Record<ArrangeLevel, number>> = { 2: 4, 3: 2, 4: 1 };

export interface KeyAdvice {
  limit: number;
  current: number;
  semis: number;
  fifths: number;
}

export function keyAdvice(home: { fifths: number; mode: Mode }, transpose: number, level: ArrangeLevel): KeyAdvice | null {
  const limit = KEY_LIMIT[level];
  if (limit === undefined) return null;
  const current = transposeFifths(home.fifths, transpose, home.mode);
  if (Math.abs(current) <= limit) return null;
  let semis = transpose;
  let fifths = current;
  // order matters, the smallest move wins a tie
  for (const t of [0, -1, 1, -2, 2]) {
    const f = transposeFifths(home.fifths, t, home.mode);
    if (Math.abs(f) < Math.abs(fifths)) {
      semis = t;
      fifths = f;
    }
  }
  return semis === transpose ? null : { limit, current, semis, fifths };
}
