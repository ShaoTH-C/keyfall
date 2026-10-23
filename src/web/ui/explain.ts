// true folds it under 详情
type Rule = [RegExp, (m: RegExpExecArray) => string, boolean?];

function find(rules: Rule[], text: string): { say: string; fold: boolean } | null {
  for (const [re, say, fold] of rules) {
    const m = re.exec(text);
    if (m) return { say: say(m), fold: !!fold };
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
  [/^the file is empty/, () => '文件是空的。'],
  [/is not a MIDI or MusicXML file/, () => '这不是 MIDI 或 MusicXML 文件（支持 .mid、.musicxml、.xml、.mxl）。'],
  [/^MIDI file has no ticks per quarter note/, () => '这个 MIDI 文件的计时方式读不了（没有每拍的时间单位）。'],
  [/^the MIDI file holds only percussion/, () => '这个 MIDI 文件里只有打击乐。'],
  [/^the MIDI file has no notes/, () => '这个 MIDI 文件里没有音符。'],
  [/^RIFF MIDI file without a data chunk/, () => '这个 RMI 文件里没有 MIDI 数据。'],
  [/^MusicXML opus files/, () => '不支持 MusicXML 合集（opus）文件，请打开其中一首。'],
  [/^not a MusicXML score/, () => '这个 XML 文件不是 MusicXML 乐谱。'],
  [/^the score has no parts/, () => '乐谱里没有声部。'],
  [/^the score has no notes/, () => '乐谱里没有音符。'],
  [/^damaged \.mxl archive/, () => '.mxl 压缩包损坏了。'],
  [/^the \.mxl archive holds no MusicXML score/, () => '.mxl 压缩包里没有 MusicXML 乐谱。'],
  [/^the \.mxl archive names (.+), which it does not contain/, (m) => `.mxl 压缩包里缺少乐谱文件 ${m[1]}。`],
  [/^the score in the \.mxl archive is too large \((\d+) MB\)/, (m) => `.mxl 里的乐谱太大（${m[1]} MB）。`],
  [/is not well-formed XML/, () => 'XML 不完整，文件可能被截断或损坏了。'],
  [/has no root element/, () => 'XML 文件里没有内容。'],
];

export const TEMPO_ASSUMED = /^no tempo (?:in the file|marking): 120 bpm assumed/;

const WARNINGS: Rule[] = [
  [/^no keyboard found$/, () => '没找到键盘。'],
  [/^no keyboard yet: /, () => '一直没找到键盘。'],
  [/^the waterfall never moved/, () => '下落的音符条一直没动，音符只能从琴键亮灭读出。'],
  [/^no waterfall bars: /, () => '没看到下落的音符条，音符只从琴键亮灭读出。'],
  [/^keys do not light up: /, () => '琴键按下时不变色，音符只从下落的音符条读出。'],
  [/^key lighting confirms only (\d+)% of bars/, (m) => `琴键亮灭只印证了 ${m[1]}% 的音符条。`, true],
  [/^(\d+) frames ignored for key light/, (m) => `有 ${m[1]} 帧大部分琴键同时变色（转场或特效），读琴键时跳过了。`, true],
  [/^(\d+) sub-frame bar pieces joined/, (m) => `${m[1]} 段很短的音符条碎片并进了相邻的音符。`, true],
  [/^(\d+) bars rejected: /, (m) => `丢掉了 ${m[1]} 个可疑的音符条（太淡，或者对应的琴键没亮）。`, true],
  [/^(\d+) notes seen on the keys only/, (m) => `有 ${m[1]} 个音只在琴键上看到、没有音符条，把握较低。`, true],
  [/^(\d+) short notes look drawn at a fixed ([\d.]+) s minimum/, (m) => `${m[1]} 个短音像是按 ${m[2]} 秒的最短长度画的，时值不确定。`],
  [/^note colours encode pitch/, () => '音符颜色表示音高而不是左右手，左右手按音高分配。'],
  [/^waterfall speed varies/, () => '下落速度不恒定（视频可能按拍子滚动）。'],
  [/^analysis cap reached/, () => '到了分析时长上限，后面的部分没有分析。'],
  [/^scroll speed from frame matching only/, () => '下落速度只靠画面比对测得，可能不太准。', true],
  [/^no waterfall motion found/, () => '没检测到音符下落。'],
  [/^(\d+) short bar pieces joined/, (m) => `${m[1]} 段很短的音符条碎片并进了相邻的音符。`, true],
  [/^(\d+) holes in bars closed where the key stayed lit/, (m) => `${m[1]} 处音符条中间的空隙按琴键一直亮着补上了。`, true],
  [/^almost no bars while learning/, () => '开头几乎没看到下落的音符，先按默认设置读。'],
  [/^seek or cut at ([\d.]+) s/, (m) => `第 ${Math.round(Number(m[1]))} 秒画面跳了一下（拖了进度条或视频剪过），前后分开接上了。`],
  [/^stopped at the (\d+) s analysis cap/, (m) => `到了分析时长上限（${Math.round(Number(m[1]) / 60)} 分钟），后面的部分没有分析。`],
  [/^given calibration is for /, () => '手动标定时的画面大小和现在的不一样，改成自动找键盘。'],
  [/^calibration over all frames differs from the first estimate/, () => '键盘位置重新估计了一次，从头识别。', true],
  [/^keyboard moved; recalibrated/, () => '键盘在画面里的位置变了，重新找了一次。', true],
  [/^keyboard range changed; earlier data remapped by pitch/, () => '琴键范围变了，之前记下的音按音高对上了。'],
  [/^(\d+) still stretches \(([\d.]+) s\) kept as playing time/, (m) => `有 ${m[1]} 段画面没动（共 ${m[2]} 秒），看不出是暂停还是长音，按在播放算。`, true],
  [/^learned segmenter failed/, () => '学习模型没能运行，用了默认算法。', true],
  [/^no roll image for the learned segmenter/, () => '学习模型没拿到画面，用了默认算法。', true],
  [/^learned hand model (unavailable|failed)/, () => '分左右手的模型没能运行，按规则分了谱表。', true],
  [/^(\d+) notes inside or after the final chord were left out/, (m) => `结尾和弦之后（或延长中）的 ${m[1]} 个可疑音没有写进谱面。`, true],
  [/^learned re-strikes split (\d+) notes into (\d+)/, (m) => `学习模型把 ${m[1]} 个长音拆成了 ${m[2]} 个连弹的音。`, true],
  [/^(\d+) frames failed in analysis/, (m) => `有 ${m[1]} 帧处理出错，已跳过。`, true],
  [/^(\d+) frames dropped: timestamps not increasing/, (m) => `丢掉了 ${m[1]} 个时间戳倒退的帧。`, true],
  [/^frame size changed (\d+) times? \(last (\d+)x(\d+)\)/, (m) => `画面尺寸变了 ${m[1]} 次（最后是 ${m[2]}×${m[3]}）。`, true],
  [/^frame size changed to (\d+)x(\d+); recalibrating/, (m) => `画面尺寸变成 ${m[1]}×${m[2]}，重新标定。`, true],
  [/^speed not measured yet: the picture is not moving/, () => '下落速度还没测到：画面没在动。'],
  [/^speed not measured yet: frame rate too low \((\d+) fps\)/, (m) => `下落速度还没测到：画面每秒只有 ${m[1]} 帧，太低。`],
  [/^speed not measured yet: no moving bars found/, () => '下落速度还没测到：没找到移动的条。'],
  [/^speed not measured yet/, () => '下落速度还没测到。'],
  [/capture may drop frames$/, () => '这台电脑处理画面偏慢，采集可能丢帧。'],
  [/^video carries (\d+) degree rotation metadata/, (m) => `视频带 ${m[1]}° 旋转标记，分析时没有旋转画面。`],
  [/^calibration replaced at ([\d.]+) s/, (m) => `第 ${m[1]} 秒换了键盘标定，之前的画面没有计入。`],
  [/^calibration preview failed/, () => '键盘标定的预览图没取到。', true],
  [/^stream cancel failed/, () => '结束采集时出了点小问题，不影响结果。', true],
  [/^audio: the file has no audio track/, () => '视频文件没有声音，谱上不写强弱。'],
  [/^audio: track not decoded/, () => '这个浏览器解不了视频里的声音，谱上不写强弱。'],
  [/^audio: no sound arrived/, () => '没收到标签页的声音，谱上不写强弱。'],
  [/^audio: none of (\d+) chunks could be read/, (m) => `声音一段也没读出来（共 ${m[1]} 段），谱上不写强弱。`, true],
  [/^audio: none of it fell on the video timeline/, () => '声音和画面对不上，谱上不写强弱。', true],
  [/^audio: (\d+) chunks could not be read/, (m) => `有 ${m[1]} 段声音没读出来。`, true],
  [/^audio stream failed/, () => '声音中途断了，强弱只写到断之前。', true],
  [/^audio: decoding failed/, () => '声音解码中途出错，强弱只写到出错之前。', true],
  [/^very few onsets/, () => '音太少，速度和拍号只是猜测。'],
  [/^timing looks like a human performance/, () => '节奏像真人演奏（速度有起伏）：请核对拍子和小节线。'],
  [/^short input: metre is uncertain/, () => '曲子太短，拍号不一定对。'],
  [/^(\d+) notes are far from the rhythm grid/, (m) => `${m[1]} 个音离节拍网格较远，这些地方的节奏可能不准。`],
  [/^(\d+) notes start before the first bar/, (m) => `${m[1]} 个音在第一小节之前开始，已挪到小节开头。`],
  [/^(\d+) notes without (?:duration|a valid onset or pitch)/, (m) => `忽略了 ${m[1]} 个时间或音高无效的音。`],
  [/^(\d+) notes had no positive duration/, (m) => `${m[1]} 个音没有时值，按很短的音写。`, true],
  [/^(\d+) notes started off the beat grid exactly where the same key's note ended/, (m) => `有 ${m[1]} 个音不在拍点上、又正好接着同一个键的上一个音，并成了一个长音。`, true],
  [/^(\d+) notes with an unknown onset were left out/, (m) => `${m[1]} 个音的起始时间不明，没有写进谱面。`, true],
  [/^only one hand colour found/, () => '只找到一种手的颜色，左右手按音高分配。'],
  [/^left-hand notes sit above the right hand/, () => '左手的音反而比右手高，左右手按音高分配。'],
  [/^loudness covers (\d+) % of the piece/, (m) => `只有 ${m[1]}% 的段落有声音，强弱只写了这些地方。`],
  [/^too short for dynamics/, () => '曲子太短，没有写强弱。'],
  [/^slur \d+-\d+ dropped/, () => '有一条连线画不上，省掉了。', true],
  [/^hairpin at \d+ dropped/, () => '有一个渐强或渐弱记号画不上，省掉了。', true],
  [/^bar length \d+ replaced by a 4\/4 bar/, () => '小节长度不常见，画连线时按 4/4 拍算。', true],
  [/^(\d+) notes have no played timing/, (m) => `${m[1]} 个音没有演奏时间，这些地方的连线按谱面画，不标断奏和琶音。`, true],
  [/^(\d+) overlapping slurs dropped/, (m) => `去掉了 ${m[1]} 条重叠的连线。`, true],
  [/^velocities all equal: no accents/, () => '力度都一样，没有标重音。', true],
  [/^(\d+) section starts found, the (\d+) clearest lettered/, (m) => `找到 ${m[1]} 处段落开头，标了最清楚的 ${m[2]} 处排练号。`, true],
  [/^hand names look swapped/, () => '音轨名标的左右手像是反了：右手比左手低一个八度以上。'],
  [/^the file ends early: (\d+) of (\d+) tracks read/, (m) => `文件提前结束：${m[2]} 个音轨只读到 ${m[1]} 个。`],
  [/^key changes are not carried over/, () => '曲中转调没有保留，全曲用第一个调号。'],
  [/^(\d+)% of onsets lie on the file's beat grid/, (m) => `只有 ${m[1]}% 的音落在文件的节拍网格上，速度和拍号是重新估计的。`],
  [/^no time signature in the file: tempo and metre will be estimated/, () => '文件里没有拍号，速度和拍号是重新估计的。'],
  [TEMPO_ASSUMED, () => '文件里没有速度，按 ♩ = 120。'],
  [/^(\d+) percussion notes \(MIDI channel 10\) ignored/, (m) => `忽略了 ${m[1]} 个打击乐音符（MIDI 第 10 通道）。`],
  [/^(\d+) non-piano tracks ignored/, (m) => `忽略了 ${m[1]} 个非钢琴音轨。`],
  [/^(\d+) tracks merged into one piano score/, (m) => `${m[1]} 个音轨合成了一份钢琴谱。`],
  [/^(\d+) duplicate notes dropped/, (m) => `去掉了 ${m[1]} 个重复的音。`, true],
  [/^(\d+) notes without a length were given a sixteenth/, (m) => `${m[1]} 个没有时值的音按十六分音符处理。`, true],
  [/^time signature changes are not supported: (\S+) is used throughout/, (m) => `不支持中途换拍号，全曲按 ${m[1]}。`],
  [/^(\d+) other parts ignored: (.*)/, (m) => `忽略了 ${m[1]} 个其他声部：${m[2]}。`],
  [/^(\d+) parts merged into one piano score/, (m) => `${m[1]} 个声部合成了一份钢琴谱。`],
  [/^bar lines from measure (\S+) on follow the time signature/, (m) => `从第 ${m[1]} 小节起，小节线按拍号画，和文件里的不同。`],
  [/^(\d+) measures shorter than their time signature were padded/, (m) => `${m[1]} 个小节比拍号短，补了休止符。`, true],
  [/^non-traditional key signature ignored/, () => '忽略了非传统调号。'],
  [/^unmetered \(senza-misura\) music/, () => '自由节拍的段落按第一个拍号分小节。'],
  [/^no time signature: 4\/4 assumed/, () => '没有拍号，按 4/4。'],
  [/^(\d+) note positions rounded/, (m) => `${m[1]} 个音的位置取了整。`, true],
  [/^(\d+) ties without a matching note ignored/, (m) => `忽略了 ${m[1]} 个找不到另一头的连音线。`, true],
  [/^(\d+) notes outside the MIDI range skipped/, (m) => `跳过了 ${m[1]} 个超出 MIDI 音域的音。`, true],
  [/^(\d+) grace notes skipped/, (m) => `跳过了 ${m[1]} 个倚音。`, true],
  [/^(\d+) unpitched \(percussion\) notes skipped/, (m) => `跳过了 ${m[1]} 个打击乐音符。`, true],
  [/^(\d+) notes without a duration skipped/, (m) => `跳过了 ${m[1]} 个没有时值的音。`, true],
  [/^(\d+) notes without a readable pitch skipped/, (m) => `跳过了 ${m[1]} 个读不出音高的音。`, true],
  [/^(\d+) chord notes without a main note/, (m) => `${m[1]} 个缺少主音的和弦音按单音读。`, true],
  [/^(\d+) backups past the start of their measure clamped/, (m) => `${m[1]} 处回退越过了小节开头，已截断。`, true],
  [/^(\d+) microtonal alterations rounded/, (m) => `${m[1]} 个微分音按半音取整。`, true],
  [/^durations before the first <divisions> read as quarters/, () => '文件开头没写时值单位，开头的音按四分音符读。'],
  [/^composite time signatures/, () => '复合拍号按总拍数读，只用第一个。'],
  [/^(\d+) notes without a hand in the file/, (m) => `${m[1]} 个音文件里没分左右手，左右手是自动分的。`, true],
  [/^repeats expanded: (\d+)/, (m) => `反复记号展开了 ${m[1]} 次。`, true],
  [/^D\.C\.\/D\.S\. jumps followed: (\d+)/, (m) => `按 D.C. / D.S. 跳回了 ${m[1]} 次。`, true],
  [/^(\d+) D\.S\.\/To Coda jumps without a segno or coda not followed/, (m) => `${m[1]} 处 D.S. / To Coda 找不到 segno 或 coda 记号，没有跳。`],
  [/^the repeat structure could not be expanded/, () => '反复结构展开不了，按谱面顺序读一遍。'],
  [/^D\.C\.\/D\.S\. written only as text/, () => 'D.C. / D.S. 只写成了文字，没有照做。'],
  [/^the \.mxl archive names no score: read (.+)/, (m) => `.mxl 没有指明乐谱文件，读的是 ${m[1]}。`],
  [/^the \.mxl archive names (.+), which it does not contain: read (.+)/, (m) => `.mxl 里没有它指明的乐谱文件 ${m[1]}，读的是 ${m[2]}。`],
  [/^(\d+) measures cut to the time signature \(OMR\): (.+)/, (m) => `识谱时有 ${m[1]} 个小节比拍号长，多出的音截掉了，对照原谱看看：第 ${m[2].replaceAll(', ', '、')} 小节。`],
  [/^(\d+) measures read differently by the check reading/, (m) => `有 ${m[1]} 个小节两次识谱的结果不一样，对照原谱看看。`],
  [/^the check reading could not be read/, () => '第二次识谱的结果读不了，只用了第一次的。', true],
  [/^the check reading could not be compared: (\d+) measures against the reading's (\d+)/, (m) => `第二次识谱读出 ${m[1]} 个小节，第一次是 ${m[2]} 个，没法逐小节对照，只用了第一次的。`, true],
];

export function explainError(message: string): string | null {
  return find(ERRORS, message)?.say ?? null;
}

export function explainWarning(text: string): string {
  return find(WARNINGS, text)?.say ?? text;
}

export interface WarningItem {
  text: string;
  title?: string;
  fold: boolean;
}

export function warningItems(warnings: string[]): WarningItem[] {
  return warnings.map((w) => {
    const f = find(WARNINGS, w);
    return { text: f?.say ?? w, title: f ? w : undefined, fold: !!f?.fold };
  });
}
