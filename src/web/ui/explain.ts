// keyed on the engine's English messages, unlisted ones show as they are

import { tr } from '../../core/lang.ts';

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
  [/^no frames were analysed/, () => tr('一帧画面也没有分析到：视频可能没在播放，或者采集到的画面是空的。', 'No picture was read: the video may not have been playing, or the captured picture was empty.')],
  [/^decoding failed: unsupported container/, () => tr('打不开这个文件：封装格式不支持（MP4、MOV、MKV、WebM、MPEG-TS 可以，FLV 请先转成 MP4）。', 'This file cannot be opened. MP4, MOV, MKV, WebM and MPEG-TS work; convert FLV to MP4 first.')],
  [/^decoding failed: the file has no video track/, () => tr('这个文件里没有视频画面。', 'There is no picture in this file.')],
  [/^decoding failed: this browser cannot decode (.+?) video/, (m) => tr(`这个浏览器解不了 ${m[1]} 编码的视频。可以先转成 H.264 编码的 MP4。`, `This browser cannot decode ${m[1]} video. Convert it to an H.264 MP4 first.`)],
  [/^decoding failed: /, () => tr('读取视频文件时出错。', 'The video file could not be read.')],
  [/^capture stream failed: /, () => tr('采集画面中断了。', 'The capture broke off.')],
  [/^(\d+) frames in a row failed/, (m) => tr(`连续 ${m[1]} 帧处理出错，分析停止了。`, `${m[1]} frames in a row failed, so the analysis stopped.`)],
  [/^could not start the analysis: /, () => tr('分析没能启动。', 'The analysis did not start.')],
  [/^vision finish failed: /, () => tr('整理音符时出错。', 'Something went wrong while putting the notes together.')],
  [/^score: no vision result yet/, () => tr('还没有可用的音符，不能生成乐谱。', 'There are no notes yet to make a score from.')],
  [/^the file is empty/, () => tr('文件是空的。', 'The file is empty.')],
  [/is not a MIDI or MusicXML file/, () => tr('这不是 MIDI 或 MusicXML 文件（支持 .mid、.musicxml、.xml、.mxl）。', 'This is not a MIDI or MusicXML file (.mid, .musicxml, .xml and .mxl work).')],
  [/^MIDI file has no ticks per quarter note/, () => tr('这个 MIDI 文件的计时方式读不了（没有每拍的时间单位）。', 'The timing of this MIDI file cannot be read (it gives no time unit per beat).')],
  [/^the MIDI file holds only percussion/, () => tr('这个 MIDI 文件里只有打击乐。', 'This MIDI file holds only percussion.')],
  [/^the MIDI file has no notes/, () => tr('这个 MIDI 文件里没有音符。', 'This MIDI file has no notes.')],
  [/^RIFF MIDI file without a data chunk/, () => tr('这个 RMI 文件里没有 MIDI 数据。', 'There is no MIDI data in this RMI file.')],
  [/^MusicXML opus files/, () => tr('不支持 MusicXML 合集（opus）文件，请打开其中一首。', 'MusicXML collections (opus) are not supported. Open one of the pieces instead.')],
  [/^not a MusicXML score/, () => tr('这个 XML 文件不是 MusicXML 乐谱。', 'This XML file is not a MusicXML score.')],
  [/^the score has no parts/, () => tr('乐谱里没有声部。', 'The score has no parts.')],
  [/^the score has no notes/, () => tr('乐谱里没有音符。', 'The score has no notes.')],
  [/^damaged \.mxl archive/, () => tr('.mxl 压缩包损坏了。', 'The .mxl archive is damaged.')],
  [/^the \.mxl archive holds no MusicXML score/, () => tr('.mxl 压缩包里没有 MusicXML 乐谱。', 'There is no MusicXML score in the .mxl archive.')],
  [/^the \.mxl archive names (.+), which it does not contain/, (m) => tr(`.mxl 压缩包里缺少乐谱文件 ${m[1]}。`, `The score file ${m[1]} is missing from the .mxl archive.`)],
  [/^the score in the \.mxl archive is too large \((\d+) MB\)/, (m) => tr(`.mxl 里的乐谱太大（${m[1]} MB）。`, `The score in the .mxl archive is too large (${m[1]} MB).`)],
  [/is not well-formed XML/, () => tr('XML 不完整，文件可能被截断或损坏了。', 'The XML is incomplete: the file may be cut off or damaged.')],
  [/has no root element/, () => tr('XML 文件里没有内容。', 'The XML file is empty.')],
];

export const TEMPO_ASSUMED = /^no tempo (?:in the file|marking): 120 bpm assumed/;

const WARNINGS: Rule[] = [
  [/^no keyboard found$/, () => tr('没找到键盘。', 'No keyboard found.')],
  [/^no keyboard yet: /, () => tr('一直没找到键盘。', 'Still no keyboard found.')],
  [/^the waterfall never moved/, () => tr('下落的音符条一直没动，音符只能从琴键亮灭读出。', 'The falling notes never moved, so the notes were read from the keys alone.')],
  [/^no waterfall bars: /, () => tr('没看到下落的音符条，音符只从琴键亮灭读出。', 'No falling notes seen, so the notes were read from the keys alone.')],
  [/^keys do not light up: /, () => tr('琴键按下时不变色，音符只从下落的音符条读出。', 'The keys do not change colour when pressed, so the notes were read from the falling bars alone.')],
  [/^key lighting confirms only (\d+)% of bars/, (m) => tr(`琴键亮灭只印证了 ${m[1]}% 的音符条。`, m.input), true],
  [/^(\d+) frames ignored for key light/, (m) => tr(`有 ${m[1]} 帧大部分琴键同时变色（转场或特效），读琴键时跳过了。`, m.input), true],
  [/^(\d+) sub-frame bar pieces joined/, (m) => tr(`${m[1]} 段很短的音符条碎片并进了相邻的音符。`, m.input), true],
  [/^(\d+) bars rejected: /, (m) => tr(`丢掉了 ${m[1]} 个可疑的音符条（太淡，或者对应的琴键没亮）。`, m.input), true],
  [/^(\d+) notes seen on the keys only/, (m) => tr(`有 ${m[1]} 个音只在琴键上看到、没有音符条，把握较低。`, m.input), true],
  [/^(\d+) short notes look drawn at a fixed ([\d.]+) s minimum/, (m) => tr(`${m[1]} 个短音像是按 ${m[2]} 秒的最短长度画的，时值不确定。`, `${m[1]} short notes look drawn at a minimum length of ${m[2]} s, so their real length is uncertain.`)],
  [/^note colours encode pitch/, () => tr('音符颜色表示音高而不是左右手，左右手按音高分配。', 'The colours stand for pitch, not hands, so the hands were split by pitch.')],
  [/^waterfall speed varies/, () => tr('下落速度不恒定（视频可能按拍子滚动）。', 'The notes do not fall at a constant speed (the video may scroll by the beat).')],
  [/^analysis cap reached/, () => tr('到了分析时长上限，后面的部分没有分析。', 'The length limit was reached; the rest was not read.')],
  [/^scroll speed from frame matching only/, (m) => tr('下落速度只靠画面比对测得，可能不太准。', m.input), true],
  [/^no waterfall motion found/, () => tr('没检测到音符下落。', 'No falling notes found.')],
  [/^(\d+) short bar pieces joined/, (m) => tr(`${m[1]} 段很短的音符条碎片并进了相邻的音符。`, m.input), true],
  [/^(\d+) holes in bars closed where the key stayed lit/, (m) => tr(`${m[1]} 处音符条中间的空隙按琴键一直亮着补上了。`, m.input), true],
  [/^almost no bars while learning/, () => tr('开头几乎没看到下落的音符，先按默认设置读。', 'Hardly any notes at the start, so reading began with the default settings.')],
  [/^seek or cut at ([\d.]+) s/, (m) => tr(`第 ${Math.round(Number(m[1]))} 秒画面跳了一下（拖了进度条或视频剪过），前后分开接上了。`, `The picture jumped at ${Math.round(Number(m[1]))} s (a seek, or a cut in the video); the two sides were joined.`)],
  [/^stopped at the (\d+) s analysis cap/, (m) => tr(`到了分析时长上限（${Math.round(Number(m[1]) / 60)} 分钟），后面的部分没有分析。`, `The length limit (${Math.round(Number(m[1]) / 60)} min) was reached; the rest was not read.`)],
  [/^given calibration is for /, () => tr('手动标定时的画面大小和现在的不一样，改成自动找键盘。', 'The picture size changed after the keyboard was placed by hand, so the keyboard was found automatically.')],
  [/^calibration over all frames differs from the first estimate/, (m) => tr('键盘位置重新估计了一次，从头识别。', m.input), true],
  [/^keyboard moved; recalibrated/, (m) => tr('键盘在画面里的位置变了，重新找了一次。', m.input), true],
  [/^keyboard range changed; earlier data remapped by pitch/, () => tr('琴键范围变了，之前记下的音按音高对上了。', 'The key range changed; the notes read before were matched by pitch.')],
  [/^(\d+) still stretches \(([\d.]+) s\) kept as playing time/, (m) => tr(`有 ${m[1]} 段画面没动（共 ${m[2]} 秒），看不出是暂停还是长音，按在播放算。`, m.input), true],
  [/^learned segmenter failed/, (m) => tr('学习模型没能运行，用了默认算法。', m.input), true],
  [/^no roll image for the learned segmenter/, (m) => tr('学习模型没拿到画面，用了默认算法。', m.input), true],
  [/^learned hand model (unavailable|failed)/, (m) => tr('分左右手的模型没能运行，按规则分了谱表。', m.input), true],
  [/^(\d+) notes inside or after the final chord were left out/, (m) => tr(`结尾和弦之后（或延长中）的 ${m[1]} 个可疑音没有写进谱面。`, m.input), true],
  [/^learned re-strikes split (\d+) notes into (\d+)/, (m) => tr(`学习模型把 ${m[1]} 个长音拆成了 ${m[2]} 个连弹的音。`, m.input), true],
  [/^(\d+) frames failed in analysis/, (m) => tr(`有 ${m[1]} 帧处理出错，已跳过。`, m.input), true],
  [/^(\d+) frames dropped: timestamps not increasing/, (m) => tr(`丢掉了 ${m[1]} 个时间戳倒退的帧。`, m.input), true],
  [/^frame size changed (\d+) times? \(last (\d+)x(\d+)\)/, (m) => tr(`画面尺寸变了 ${m[1]} 次（最后是 ${m[2]}×${m[3]}）。`, m.input), true],
  [/^frame size changed to (\d+)x(\d+); recalibrating/, (m) => tr(`画面尺寸变成 ${m[1]}×${m[2]}，重新标定。`, m.input), true],
  [/^speed not measured yet: the picture is not moving/, () => tr('下落速度还没测到：画面没在动。', 'Speed not measured yet: the picture is not moving.')],
  [/^speed not measured yet: frame rate too low \((\d+) fps\)/, (m) => tr(`下落速度还没测到：画面每秒只有 ${m[1]} 帧，太低。`, `Speed not measured yet: only ${m[1]} frames a second.`)],
  [/^speed not measured yet: no moving bars found/, () => tr('下落速度还没测到：没找到移动的条。', 'Speed not measured yet: no moving bars found.')],
  [/^speed not measured yet/, () => tr('下落速度还没测到。', 'Speed not measured yet.')],
  [/capture may drop frames$/, () => tr('这台电脑处理画面偏慢，采集可能丢帧。', 'This computer is slow with this video; some frames may be missed.')],
  [/^video carries (\d+) degree rotation metadata/, (m) => tr(`视频带 ${m[1]}° 旋转标记，分析时没有旋转画面。`, `The video is marked as rotated by ${m[1]}°; it was read as it is.`)],
  [/^calibration replaced at ([\d.]+) s/, (m) => tr(`第 ${m[1]} 秒换了键盘标定，之前的画面没有计入。`, `The keyboard was placed again at ${m[1]} s; what came before does not count.`)],
  [/^calibration preview failed/, (m) => tr('键盘标定的预览图没取到。', m.input), true],
  [/^stream cancel failed/, (m) => tr('结束采集时出了点小问题，不影响结果。', m.input), true],
  [/^audio: the file has no audio track/, () => tr('视频文件没有声音，谱上不写强弱。', 'The video has no sound, so the score has no dynamics.')],
  [/^audio: track not decoded/, () => tr('这个浏览器解不了视频里的声音，谱上不写强弱。', 'This browser cannot decode the sound, so the score has no dynamics.')],
  [/^audio: no sound arrived/, () => tr('没收到标签页的声音，谱上不写强弱。', 'No sound came from the tab, so the score has no dynamics.')],
  [/^audio: none of (\d+) chunks could be read/, (m) => tr(`声音一段也没读出来（共 ${m[1]} 段），谱上不写强弱。`, m.input), true],
  [/^audio: none of it fell on the video timeline/, (m) => tr('声音和画面对不上，谱上不写强弱。', m.input), true],
  [/^audio: (\d+) chunks could not be read/, (m) => tr(`有 ${m[1]} 段声音没读出来。`, m.input), true],
  [/^audio stream failed/, (m) => tr('声音中途断了，强弱只写到断之前。', m.input), true],
  [/^audio: decoding failed/, (m) => tr('声音解码中途出错，强弱只写到出错之前。', m.input), true],
  [/^very few onsets/, () => tr('音太少，速度和拍号只是猜测。', 'Too few notes: tempo and time signature are a guess.')],
  [/^timing looks like a human performance/, () => tr('节奏像真人演奏（速度有起伏）：请核对拍子和小节线。', 'The timing looks like a live performance: check the beat and the bar lines.')],
  [/^short input: metre is uncertain/, () => tr('曲子太短，拍号不一定对。', 'The piece is short: the time signature may be wrong.')],
  [/^(\d+) notes are far from the rhythm grid/, (m) => tr(`${m[1]} 个音离节拍网格较远，这些地方的节奏可能不准。`, `${m[1]} notes are far from the beat; the rhythm may be off there.`)],
  [/^(\d+) notes start before the first bar/, (m) => tr(`${m[1]} 个音在第一小节之前开始，已挪到小节开头。`, `${m[1]} notes started before the first bar and were moved to it.`)],
  [/^(\d+) notes without (?:duration|a valid onset or pitch)/, (m) => tr(`忽略了 ${m[1]} 个时间或音高无效的音。`, `${m[1]} notes without a valid time or pitch were left out.`)],
  [/^(\d+) notes had no positive duration/, (m) => tr(`${m[1]} 个音没有时值，按很短的音写。`, m.input), true],
  [/^(\d+) notes started off the beat grid exactly where the same key's note ended/, (m) => tr(`有 ${m[1]} 个音不在拍点上、又正好接着同一个键的上一个音，并成了一个长音。`, m.input), true],
  [/^(\d+) notes with an unknown onset were left out/, (m) => tr(`${m[1]} 个音的起始时间不明，没有写进谱面。`, m.input), true],
  [/^only one hand colour found/, () => tr('只找到一种手的颜色，左右手按音高分配。', 'Only one hand colour found, so the hands were split by pitch.')],
  [/^left-hand notes sit above the right hand/, () => tr('左手的音反而比右手高，左右手按音高分配。', 'The left-hand notes sit above the right hand, so the hands were split by pitch.')],
  [/^loudness covers (\d+) % of the piece/, (m) => tr(`只有 ${m[1]}% 的段落有声音，强弱只写了这些地方。`, `Only ${m[1]} % of the piece has sound, so dynamics are written there only.`)],
  [/^too short for dynamics/, () => tr('曲子太短，没有写强弱。', 'The piece is too short for dynamics.')],
  [/^slur \d+-\d+ dropped/, (m) => tr('有一条连线画不上，省掉了。', m.input), true],
  [/^hairpin at \d+ dropped/, (m) => tr('有一个渐强或渐弱记号画不上，省掉了。', m.input), true],
  [/^bar length \d+ replaced by a 4\/4 bar/, (m) => tr('小节长度不常见，画连线时按 4/4 拍算。', m.input), true],
  [/^(\d+) notes have no played timing/, (m) => tr(`${m[1]} 个音没有演奏时间，这些地方的连线按谱面画，不标断奏和琶音。`, m.input), true],
  [/^(\d+) overlapping slurs dropped/, (m) => tr(`去掉了 ${m[1]} 条重叠的连线。`, m.input), true],
  [/^velocities all equal: no accents/, (m) => tr('力度都一样，没有标重音。', m.input), true],
  [/^(\d+) section starts found, the (\d+) clearest lettered/, (m) => tr(`找到 ${m[1]} 处段落开头，标了最清楚的 ${m[2]} 处排练号。`, m.input), true],
  [/^hand names look swapped/, () => tr('音轨名标的左右手像是反了：右手比左手低一个八度以上。', 'The track names look swapped: the right hand is more than an octave below the left.')],
  [/^the file ends early: (\d+) of (\d+) tracks read/, (m) => tr(`文件提前结束：${m[2]} 个音轨只读到 ${m[1]} 个。`, `The file ends early: ${m[1]} of ${m[2]} tracks were read.`)],
  [/^key changes are not carried over/, () => tr('曲中转调没有保留，全曲用第一个调号。', 'Key changes are not carried over; the first key is used throughout.')],
  [/^(\d+)% of onsets lie on the file's beat grid/, (m) => tr(`只有 ${m[1]}% 的音落在文件的节拍网格上，速度和拍号是重新估计的。`, `Only ${m[1]} % of the notes lie on the beats of the file, so tempo and time signature were estimated.`)],
  [/^no time signature in the file: tempo and metre will be estimated/, () => tr('文件里没有拍号，速度和拍号是重新估计的。', 'The file has no time signature, so tempo and time signature were estimated.')],
  [TEMPO_ASSUMED, () => tr('文件里没有速度，按 ♩ = 120。', 'The file gives no tempo: ♩ = 120 is assumed.')],
  [/^(\d+) percussion notes \(MIDI channel 10\) ignored/, (m) => tr(`忽略了 ${m[1]} 个打击乐音符（MIDI 第 10 通道）。`, `${m[1]} percussion notes (MIDI channel 10) were left out.`)],
  [/^(\d+) non-piano tracks ignored/, (m) => tr(`忽略了 ${m[1]} 个非钢琴音轨。`, `${m[1]} tracks that are not piano were left out.`)],
  [/^(\d+) tracks merged into one piano score/, (m) => tr(`${m[1]} 个音轨合成了一份钢琴谱。`, `${m[1]} tracks were merged into one piano score.`)],
  [/^(\d+) duplicate notes dropped/, (m) => tr(`去掉了 ${m[1]} 个重复的音。`, m.input), true],
  [/^(\d+) notes without a length were given a sixteenth/, (m) => tr(`${m[1]} 个没有时值的音按十六分音符处理。`, m.input), true],
  [/^time signature changes are not supported: (\S+) is used throughout/, (m) => tr(`不支持中途换拍号，全曲按 ${m[1]}。`, `Changes of time signature are not supported; ${m[1]} is used throughout.`)],
  [/^(\d+) other parts ignored: (.*)/, (m) => tr(`忽略了 ${m[1]} 个其他声部：${m[2]}。`, `${m[1]} other parts were left out: ${m[2]}.`)],
  [/^(\d+) parts merged into one piano score/, (m) => tr(`${m[1]} 个声部合成了一份钢琴谱。`, `${m[1]} parts were merged into one piano score.`)],
  [/^bar lines from measure (\S+) on follow the time signature/, (m) => tr(`从第 ${m[1]} 小节起，小节线按拍号画，和文件里的不同。`, `From bar ${m[1]} on, the bar lines follow the time signature and differ from the file.`)],
  [/^(\d+) measures shorter than their time signature were padded/, (m) => tr(`${m[1]} 个小节比拍号短，补了休止符。`, m.input), true],
  [/^non-traditional key signature ignored/, () => tr('忽略了非传统调号。', 'An unusual key signature was ignored.')],
  [/^unmetered \(senza-misura\) music/, () => tr('自由节拍的段落按第一个拍号分小节。', 'Passages in free time are barred by the first time signature.')],
  [/^no time signature: 4\/4 assumed/, () => tr('没有拍号，按 4/4。', 'No time signature: 4/4 is assumed.')],
  [/^(\d+) note positions rounded/, (m) => tr(`${m[1]} 个音的位置取了整。`, m.input), true],
  [/^(\d+) ties without a matching note ignored/, (m) => tr(`忽略了 ${m[1]} 个找不到另一头的连音线。`, m.input), true],
  [/^(\d+) notes outside the MIDI range skipped/, (m) => tr(`跳过了 ${m[1]} 个超出 MIDI 音域的音。`, m.input), true],
  [/^(\d+) grace notes skipped/, (m) => tr(`跳过了 ${m[1]} 个倚音。`, m.input), true],
  [/^(\d+) unpitched \(percussion\) notes skipped/, (m) => tr(`跳过了 ${m[1]} 个打击乐音符。`, m.input), true],
  [/^(\d+) notes without a duration skipped/, (m) => tr(`跳过了 ${m[1]} 个没有时值的音。`, m.input), true],
  [/^(\d+) notes without a readable pitch skipped/, (m) => tr(`跳过了 ${m[1]} 个读不出音高的音。`, m.input), true],
  [/^(\d+) chord notes without a main note/, (m) => tr(`${m[1]} 个缺少主音的和弦音按单音读。`, m.input), true],
  [/^(\d+) backups past the start of their measure clamped/, (m) => tr(`${m[1]} 处回退越过了小节开头，已截断。`, m.input), true],
  [/^(\d+) microtonal alterations rounded/, (m) => tr(`${m[1]} 个微分音按半音取整。`, m.input), true],
  [/^durations before the first <divisions> read as quarters/, () => tr('文件开头没写时值单位，开头的音按四分音符读。', 'The file does not state its time unit at the start; those notes were read as quarter notes.')],
  [/^composite time signatures/, () => tr('复合拍号按总拍数读，只用第一个。', 'Composite time signatures are read as their total, and only the first one is used.')],
  [/^(\d+) notes without a hand in the file/, (m) => tr(`${m[1]} 个音文件里没分左右手，左右手是自动分的。`, m.input), true],
  [/^repeats expanded: (\d+)/, (m) => tr(`反复记号展开了 ${m[1]} 次。`, m.input), true],
  [/^D\.C\.\/D\.S\. jumps followed: (\d+)/, (m) => tr(`按 D.C. / D.S. 跳回了 ${m[1]} 次。`, m.input), true],
  [/^(\d+) D\.S\.\/To Coda jumps without a segno or coda not followed/, (m) => tr(`${m[1]} 处 D.S. / To Coda 找不到 segno 或 coda 记号，没有跳。`, `${m[1]} D.S. or To Coda jumps have no segno or coda sign and were not followed.`)],
  [/^the repeat structure could not be expanded/, () => tr('反复结构展开不了，按谱面顺序读一遍。', 'The repeats could not be worked out; the bars were read in written order.')],
  [/^D\.C\.\/D\.S\. written only as text/, () => tr('D.C. / D.S. 只写成了文字，没有照做。', 'D.C. or D.S. is written only as text and was not followed.')],
  [/^the \.mxl archive names no score: read (.+)/, (m) => tr(`.mxl 没有指明乐谱文件，读的是 ${m[1]}。`, `The .mxl archive does not name its score; ${m[1]} was read.`)],
  [/^the \.mxl archive names (.+), which it does not contain: read (.+)/, (m) => tr(`.mxl 里没有它指明的乐谱文件 ${m[1]}，读的是 ${m[2]}。`, `The .mxl archive names ${m[1]}, which is not in it; ${m[2]} was read instead.`)],
  [/^(\d+) measures cut to the time signature \(OMR\): (.+)/, (m) => tr(`识谱时有 ${m[1]} 个小节比拍号长，多出的音截掉了，对照原谱看看：第 ${m[2].replaceAll(', ', '、')} 小节。`, `${m[1]} bars were longer than the time signature and were cut. Check them against the page: bar ${m[2]}.`)],
  [/^(\d+) measures read differently by the check reading/, (m) => tr(`有 ${m[1]} 个小节两次识谱的结果不一样，对照原谱看看。`, `${m[1]} bars were read differently the second time. Check them against the page.`)],
  [/^the check reading could not be read/, (m) => tr('第二次识谱的结果读不了，只用了第一次的。', m.input), true],
  [/^the check reading could not be compared: (\d+) measures against the reading's (\d+)/, (m) => tr(`第二次识谱读出 ${m[1]} 个小节，第一次是 ${m[2]} 个，没法逐小节对照，只用了第一次的。`, m.input), true],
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
