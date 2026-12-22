import type { FromAnalysis } from '../protocol.ts';
import { tr } from '../../core/lang.ts';

export type Phase = Extract<FromAnalysis, { type: 'phase' }>['phase'];

export const PHASES: Record<Phase, { label: string; hint: string }> = {
  decoding: { label: tr('读取文件', 'Opening the file'), hint: tr('正在打开视频文件。', 'Opening the video file.') },
  calibrating: { label: tr('找键盘', 'Finding the keyboard'), hint: tr('正在画面里找琴键。确认视频在播放，整排琴键都露在画面里。', 'Looking for the keys. The video has to be playing with the whole keyboard in view.') },
  learning: { label: tr('学习中', 'Measuring'), hint: tr('找到键盘了，正在测下落速度和音符颜色，大约 8 秒。', 'Found the keyboard. Measuring the speed and the note colours, about 8 seconds.') },
  tracking: { label: tr('识别中', 'Reading notes'), hint: tr('正在识别音符。放完后点「停止并出谱」，或者等它自己结束。', 'Reading the notes. Press "Stop and make the score" at the end, or let it finish by itself.') },
  paused: { label: tr('已暂停', 'Paused'), hint: tr('视频暂停了，继续播放就会接着识别。', 'The video is paused. Play it and reading goes on.') },
  away: { label: tr('看不到键盘', 'Keyboard out of view'), hint: tr('画面里没有键盘（广告、弹窗或切走了）。回到视频就会继续。', 'No keyboard in the picture (an ad, a pop-up or another tab). Go back to the video and it goes on.') },
  ended: { label: tr('已结束', 'Ended'), hint: tr('视频结束了，正在整理。', 'The video has ended, finishing up.') },
  analyzing: { label: tr('整理音符', 'Sorting out the notes'), hint: tr('正在把读到的画面整理成音符。', 'Turning what was seen into notes.') },
  transcribing: { label: tr('听音', 'Listening'), hint: tr('正在从声音里听出每个音。', 'Working out the notes from the sound.') },
  scoring: { label: tr('生成乐谱', 'Making the score'), hint: tr('正在推算节拍、小节和调号。', 'Working out beats, bars and key.') },
  done: { label: tr('完成', 'Done'), hint: '' },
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
