import type { FromAnalysis } from '../protocol.ts';

export type Phase = Extract<FromAnalysis, { type: 'phase' }>['phase'];
export type Tone = 'busy' | 'ok' | 'warn' | 'idle';

export const PHASES: Record<Phase, { label: string; hint: string; tone: Tone }> = {
  decoding: { label: '读取文件', hint: '正在打开视频文件。', tone: 'busy' },
  calibrating: { label: '找键盘', hint: '正在画面里找琴键。确认视频在播放，整排琴键都露在画面里。', tone: 'busy' },
  learning: { label: '学习中', hint: '找到键盘了，正在测下落速度和音符颜色，大约 8 秒。', tone: 'busy' },
  tracking: { label: '记录中', hint: '正在记录音符。放完后点「停止并生成乐谱」，或等它自己结束。', tone: 'ok' },
  paused: { label: '已暂停', hint: '视频暂停了，继续播放就会接着记录。', tone: 'warn' },
  away: { label: '看不到键盘', hint: '画面里没有键盘（广告、弹窗或切走了）。回到视频就会继续。', tone: 'warn' },
  ended: { label: '已结束', hint: '视频结束了，正在整理。', tone: 'idle' },
  analyzing: { label: '整理音符', hint: '正在把记录到的画面整理成音符。', tone: 'busy' },
  scoring: { label: '生成乐谱', hint: '正在推算节拍、小节和调号。', tone: 'busy' },
  done: { label: '完成', hint: '', tone: 'ok' },
};

const AFTER_FRAMES = new Set<Phase>(['ended', 'analyzing', 'scoring', 'done']);

export function shownPhase(message: Phase | null, live: Phase | null): Phase | null {
  if (message && AFTER_FRAMES.has(message)) return message;
  return live ?? message;
}

export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}
