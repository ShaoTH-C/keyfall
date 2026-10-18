import { DEFAULT_ARRANGE_RULES } from '../../core/contracts.ts';
import type { ArrangeEdit, ArrangeLevel, ArrangeOptions, ArrangeRules, ArrangementReport, DifficultyReport, EditReason, UserEdit } from '../../core/contracts.ts';
import type { Mode } from './music.ts';

export const LEVELS: { value: ArrangeLevel; label: string }[] = [
  { value: 0, label: '原样' },
  { value: 1, label: '高级' },
  { value: 2, label: '中级' },
  { value: 3, label: '初级' },
  { value: 4, label: '入门' },
];

const DIFFICULTY = ['入门', '初级', '中级', '高级', '专业'];

export function difficultyName(level: DifficultyReport['level']): string {
  return DIFFICULTY[level - 1] ?? '–';
}

export const RULES: { key: keyof ArrangeRules; label: string; hint: string }[] = [
  { key: 'doublings', label: '去八度叠加', hint: '同一只手里的八度重复只留一个音' },
  { key: 'chords', label: '和弦减薄', hint: '和弦的音数减到目标难度的上限' },
  { key: 'span', label: '限制跨度', hint: '超出手的跨度的音删掉或移八度' },
  { key: 'accompaniment', label: '简化伴奏', hint: '左手分解和弦改成低音加柱式和弦' },
  { key: 'ornaments', label: '去装饰音', hint: '倚音和很短的装饰音' },
  { key: 'passing', label: '精简经过音', hint: '旋律里很快的经过音' },
  { key: 'secondVoice', label: '去第二声部', hint: '同一只手里的内声部' },
  { key: 'retime', label: '伴奏对齐拍点', hint: '入门：伴奏里提前的音和十六分音对到拍上' },
];

export const REASONS: Record<EditReason, string> = {
  duplicate: '重复音',
  doubling: '八度叠加',
  ornament: '装饰音',
  chord: '和弦减薄',
  span: '跨度',
  leap: '大跳',
  speed: '太快',
  restrike: '同音连击',
  accompaniment: '伴奏',
  'second-voice': '第二声部',
  passing: '经过音',
  range: '音域',
  user: '手动',
};

export type HandSize = 'small' | 'medium' | 'large';

export const HAND_SIZES: { value: HandSize; label: string; title: string }[] = [
  { value: 'small', label: '小', title: '跨度上限少两个半音' },
  { value: 'medium', label: '中', title: '默认' },
  { value: 'large', label: '大', title: '跨度上限多两个半音' },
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

export function variantSuffix(a: Pick<ArrangeUi, 'level' | 'user' | 'transpose'>): string {
  const parts: string[] = [];
  if (isSimplified(a)) parts.push('简化');
  if (a.transpose) parts.push(`移调 ${a.transpose > 0 ? '+' : ''}${a.transpose}`);
  return parts.length ? `（${parts.join('，')}）` : '';
}

// n<id>, n<id>-<piece> for tied notes, x<k> on collisions
export function noteIdOf(svgId: string): number | null {
  const m = /^n(\d+)(?:-\d+)?(?:x\d+)?$/.exec(svgId);
  return m ? Number(m[1]) : null;
}

type Kind = 'omit' | 'octave' | 'move';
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
  if (!omitted && !restored) return '没有手动修改';
  const parts: string[] = [];
  if (omitted) parts.push(`手动删了 ${omitted} 个`);
  if (restored) parts.push(`恢复 ${restored} 个`);
  return parts.join('、');
}

export function barLabel(i: number, pickup: boolean): string {
  if (pickup) return i === 0 ? '弱起小节' : `第 ${i} 小节`;
  return `第 ${i + 1} 小节`;
}

// F♯ major over G♭, e♭ minor over d♯, as in the pitch stage
export function transposeFifths(fifths: number, semis: number, mode: Mode): number {
  const f = ((((fifths + 7 * semis + 6) % 12) + 12) % 12) - 6;
  return f === -6 && mode === 'major' ? 6 : f;
}

export const TRANSPOSE_STEPS = [-6, -5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5, 6];

export function transposeText(semis: number): string {
  if (!semis) return '不移调';
  return `${semis > 0 ? '升' : '降'} ${Math.abs(semis)} 个半音`;
}
