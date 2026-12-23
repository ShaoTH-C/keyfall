import type { FromAnalysis } from '../protocol.ts';
import { tr } from '../../core/lang.ts';

export type Phase = Extract<FromAnalysis, { type: 'phase' }>['phase'];

export const PHASES: Record<Phase, string> = {
  decoding: tr('读取文件', 'Opening the file'),
  calibrating: tr('找键盘', 'Finding the keyboard'),
  learning: tr('学习中', 'Measuring'),
  tracking: tr('识别中', 'Reading notes'),
  paused: tr('已暂停', 'Paused'),
  away: tr('看不到键盘', 'Keyboard out of view'),
  ended: tr('已结束', 'Ended'),
  analyzing: tr('整理音符', 'Sorting out the notes'),
  transcribing: tr('听音', 'Listening'),
  scoring: tr('生成乐谱', 'Making the score'),
  done: tr('完成', 'Done'),
};

const AFTER_FRAMES = new Set<Phase>(['ended', 'analyzing', 'transcribing', 'scoring', 'done']);

export function shownPhase(message: Phase | null, live: Phase | null): Phase | null {
  if (message && AFTER_FRAMES.has(message)) return message;
  return live ?? message;
}

export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}
