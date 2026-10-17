import { useRef, useState } from 'react';
import type { DragEvent } from 'react';

const CHECKLIST: [string, string][] = [
  ['登录并选最高清晰度', 'B 站不登录只有 480P。画面越清楚，琴键和音符越准。'],
  ['关弹幕', '弹幕会挡住下落的音符。'],
  ['网页全屏', '用播放器的「网页全屏」让视频铺满标签页，不用按 F11。'],
  ['关自动连播', '放完停在最后一帧，不会接着识别下一个视频。'],
  ['鼠标移出画面', '鼠标停在视频上会弹出进度条和控制栏。'],
  ['接电源', '用电池时浏览器会把采集限制在 30 帧。'],
];

const VIDEO_ACCEPT = 'video/*,.mp4,.m4v,.mov,.mkv,.webm,.ts,.m4s';

function canCapture(): boolean {
  return typeof (globalThis as { MediaStreamTrackProcessor?: unknown }).MediaStreamTrackProcessor === 'function' && !!navigator.mediaDevices?.getDisplayMedia;
}

function canDecode(): boolean {
  return typeof (globalThis as { VideoDecoder?: unknown }).VideoDecoder === 'function';
}

function videoFile(list: FileList | null): File | null {
  if (!list) return null;
  for (const f of Array.from(list)) if (f.type.startsWith('video/') || /\.(mp4|m4v|mov|mkv|webm|ts|m4s)$/i.test(f.name)) return f;
  return null;
}

export function StartView(props: {
  demo: boolean;
  notice: string | null;
  onCapture: () => Promise<void>;
  onFile: (f: File) => void;
  onDemo: () => void;
  onDismissNotice: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [picking, setPicking] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [dropError, setDropError] = useState<string | null>(null);
  const capture = canCapture();
  const decode = canDecode();

  const pick = async () => {
    setPicking(true);
    try {
      await props.onCapture();
    } finally {
      setPicking(false);
    }
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const f = videoFile(e.dataTransfer.files);
    if (f) props.onFile(f);
    else setDropError('拖进来的不是视频文件。');
  };

  return (
    <div
      className="start"
      onDragOver={(e) => {
        if (!decode) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={decode ? onDrop : undefined}
    >
      <section className="intro">
        <h1>把瀑布流钢琴视频变成钢琴谱</h1>
        <p>
          播放 B 站、YouTube 上的下落音符（Synthesia 式）钢琴视频，keyfall 逐帧读出每个音，生成大谱表五线谱、MIDI 和 PDF。视频不会上传，全部在这台电脑的浏览器里处理。
        </p>
      </section>

      {props.notice && (
        <div className="notice" role="status">
          <span>{props.notice}</span>
          <button type="button" className="btn ghost small" onClick={props.onDismissNotice}>
            知道了
          </button>
        </div>
      )}

      <section className="sources">
        <div className="card source">
          <div className="source-head">
            <svg viewBox="0 0 24 24" className="source-icon" aria-hidden="true">
              <rect x="2.5" y="4" width="19" height="13" rx="2" />
              <path d="M8 21h8M12 17v4" />
            </svg>
            <h2>采集标签页 / 窗口</h2>
          </div>
          <p>在浏览器弹出的窗口里选中正在放视频的标签页，然后从头播放。边播边识别，播完自动结束。</p>
          <button type="button" className="btn primary large" disabled={!capture || picking} onClick={pick}>
            {picking ? '等待选择…' : '选择标签页或窗口'}
          </button>
          {capture ? (
            <p className="hint">选「标签页」最好：不带鼠标、帧率最高，切到别的标签页也照常记录。</p>
          ) : (
            <p className="hint warn">这个浏览器不能读取采集画面，请用电脑版 Chrome 或 Edge。</p>
          )}
        </div>

        <div className={`card source drop${dragging ? ' dragging' : ''}`}>
          <div className="source-head">
            <svg viewBox="0 0 24 24" className="source-icon" aria-hidden="true">
              <path d="M6 2.5h8l4.5 4.5v14.5H6z" />
              <path d="M14 2.5V7h4.5M10 11.5l4.5 2.75L10 17z" />
            </svg>
            <h2>打开本地视频</h2>
          </div>
          <p>已经下载好的视频文件。按文件里的时间戳逐帧读取，不会丢帧。支持 MP4、MOV、MKV、WebM。</p>
          <button type="button" className="btn large" disabled={!decode} onClick={() => input.current?.click()}>
            选择视频文件
          </button>
          <p className="hint">{dragging ? '松开鼠标就开始分析' : '也可以把文件拖到这里'}</p>
          {dropError && <p className="hint warn">{dropError}</p>}
          {!decode && <p className="hint warn">这个浏览器不支持 WebCodecs 解码，请用电脑版 Chrome 或 Edge。</p>}
          <input
            ref={input}
            type="file"
            accept={VIDEO_ACCEPT}
            hidden
            onChange={(e) => {
              const f = videoFile(e.currentTarget.files);
              e.currentTarget.value = '';
              if (f) props.onFile(f);
            }}
          />
        </div>
      </section>

      {props.demo && (
        <section className="card demo-card">
          <div>
            <h2>演示</h2>
            <p>用一张真实的 B 站截图和一首预置的 F♯ 大调曲子走一遍完整流程：标定、实时记录、乐谱和导出。</p>
          </div>
          <button type="button" className="btn primary" onClick={props.onDemo}>
            开始演示
          </button>
        </section>
      )}

      <section className="checklist card">
        <h2>采集前检查</h2>
        <ol>
          {CHECKLIST.map(([title, why]) => (
            <li key={title}>
              <strong>{title}</strong>
              <span>{why}</span>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
