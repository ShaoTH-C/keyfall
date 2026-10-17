type Rule = [RegExp, (m: RegExpExecArray) => string];

function apply(rules: Rule[], text: string): string | null {
  for (const [re, say] of rules) {
    const m = re.exec(text);
    if (m) return say(m);
  }
  return null;
}

const ERRORS: Rule[] = [
  [/^no frames were analysed/, () => '一帧画面也没有分析到：视频可能没在播放，或者采集到的画面是空的。'],
  [/^decoding failed: unsupported container/, () => '打不开这个文件：封装格式不支持（MP4、MOV、MKV、WebM、MPEG-TS 可以，FLV 请先转成 MP4）。'],
  [/^decoding failed: the file has no video track/, () => '这个文件里没有视频画面。'],
  [/^decoding failed: this browser cannot decode (.+?) video/, (m) => `这个浏览器解不了 ${m[1]} 编码的视频。可以先转成 H.264 编码的 MP4。`],
  [/^decoding failed: /, () => '读取视频文件时出错。'],
  [/^capture stream failed: /, () => '采集画面中断了。'],
  [/^(\d+) frames in a row failed/, (m) => `连续 ${m[1]} 帧处理出错，分析停止了。`],
  [/^could not start the analysis: /, () => '分析没能启动。'],
  [/^vision finish failed: /, () => '整理音符时出错。'],
  [/^score: no vision result yet/, () => '还没有可用的音符，不能生成乐谱。'],
];

const WARNINGS: Rule[] = [
  [/^no keyboard found$/, () => '没找到键盘。'],
  [/^no keyboard yet: /, () => '一直没找到键盘。'],
  [/^the waterfall never moved/, () => '下落的音符条一直没动，音符只能从琴键亮灭读出。'],
  [/^no waterfall bars: /, () => '没看到下落的音符条，音符只从琴键亮灭读出。'],
  [/^keys do not light up: /, () => '琴键按下时不变色，音符只从下落的音符条读出。'],
  [/^key lighting confirms only (\d+)% of bars/, (m) => `琴键亮灭只印证了 ${m[1]}% 的音符条。`],
  [/^(\d+) frames ignored for key light/, (m) => `有 ${m[1]} 帧大部分琴键同时变色（转场或特效），读琴键时跳过了。`],
  [/^(\d+) sub-frame bar pieces joined/, (m) => `${m[1]} 段很短的音符条碎片并进了相邻的音符。`],
  [/^(\d+) bars rejected: /, (m) => `丢掉了 ${m[1]} 个可疑的音符条（太淡，或者对应的琴键没亮）。`],
  [/^(\d+) notes seen on the keys only/, (m) => `有 ${m[1]} 个音只在琴键上看到、没有音符条，把握较低。`],
  [/^(\d+) short notes look drawn at a fixed ([\d.]+) s minimum/, (m) => `${m[1]} 个短音像是按 ${m[2]} 秒的最短长度画的，时值不确定。`],
  [/^note colours encode pitch/, () => '音符颜色表示音高而不是左右手，左右手按音高分配。'],
  [/^waterfall speed varies/, () => '下落速度不恒定（视频可能按拍子滚动）。'],
  [/^analysis cap reached/, () => '到了分析时长上限，后面的部分没有分析。'],
  [/^scroll speed from frame matching only/, () => '下落速度只靠画面比对测得，可能不太准。'],
  [/^no waterfall motion found/, () => '没检测到音符下落。'],
  [/^(\d+) frames failed in analysis/, (m) => `有 ${m[1]} 帧处理出错，已跳过。`],
  [/^(\d+) frames dropped: timestamps not increasing/, (m) => `丢掉了 ${m[1]} 个时间戳倒退的帧。`],
  [/^frame size changed (\d+) times? \(last (\d+)x(\d+)\)/, (m) => `画面尺寸变了 ${m[1]} 次（最后是 ${m[2]}×${m[3]}）。`],
  [/capture may drop frames$/, () => '这台电脑处理画面偏慢，采集可能丢帧。'],
  [/^video carries (\d+) degree rotation metadata/, (m) => `视频带 ${m[1]}° 旋转标记，分析时没有旋转画面。`],
  [/^calibration replaced at ([\d.]+) s/, (m) => `第 ${m[1]} 秒换了键盘标定，之前的画面没有计入。`],
  [/^very few onsets/, () => '音太少，速度和拍号只是猜测。'],
  [/^timing looks like a human performance/, () => '节奏像真人演奏（速度有起伏）：请核对拍子和小节线。'],
  [/^short input: metre is uncertain/, () => '曲子太短，拍号不一定对。'],
  [/^(\d+) notes are far from the rhythm grid/, (m) => `${m[1]} 个音离节拍网格较远，这些地方的节奏可能不准。`],
  [/^(\d+) notes start before the first bar/, (m) => `${m[1]} 个音在第一小节之前开始，已挪到小节开头。`],
  [/^(\d+) notes without (?:duration|a valid onset or pitch)/, (m) => `忽略了 ${m[1]} 个时间或音高无效的音。`],
  [/^only one hand colour found/, () => '只找到一种手的颜色，左右手按音高分配。'],
  [/^left-hand notes sit above the right hand/, () => '左手的音反而比右手高，左右手按音高分配。'],
];

export function explainError(message: string): string | null {
  return apply(ERRORS, message);
}

export function explainWarning(text: string): string {
  return apply(WARNINGS, text) ?? text;
}
