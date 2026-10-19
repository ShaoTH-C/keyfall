import { useEffect, useRef, useState } from 'react';
import type { VisionConfig } from '../../../core/contracts.ts';
import { isScoreFile, NOT_PICKED, SCORE_ACCEPT } from '../session.ts';
import type { Notice } from '../state.ts';

export function visionConfigFor(learnedUrls: () => NonNullable<VisionConfig['learned']>): Partial<VisionConfig> {
  return { learned: learnedUrls() };
}

const BEFORE_CAPTURE = '登录 B 站，选最高清晰度（不登录只有 480P）。关掉弹幕和自动连播，用播放器的「网页全屏」铺满标签页，然后把鼠标移出画面。笔记本接上电源，用电池时浏览器会把采集压到每秒 30 帧。';

const VIDEO_ACCEPT = 'video/*,.mp4,.m4v,.mov,.mkv,.webm,.ts,.m4s';

function canCapture(): boolean {
  return typeof (globalThis as { MediaStreamTrackProcessor?: unknown }).MediaStreamTrackProcessor === 'function' && !!navigator.mediaDevices?.getDisplayMedia;
}

function canDecode(): boolean {
  return typeof (globalThis as { VideoDecoder?: unknown }).VideoDecoder === 'function';
}

function isVideo(f: File): boolean {
  return f.type.startsWith('video/') || /\.(mp4|m4v|mov|mkv|webm|ts|m4s)$/i.test(f.name);
}

const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');

export function StartView(props: {
  demo: boolean;
  notice: Notice | null;
  onCapture: () => Promise<void>;
  onFile: (f: File) => void;
  onScore: (f: File) => Promise<void>;
  onDemo: () => void;
  onDismissNotice: () => void;
}) {
  const videoInput = useRef<HTMLInputElement>(null);
  const scoreInput = useRef<HTMLInputElement>(null);
  const [picking, setPicking] = useState(false);
  const [reading, setReading] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [dropError, setDropError] = useState<string | null>(null);
  const capture = canCapture();
  const decode = canDecode();

  const pick = async () => {
    setDropError(null);
    setPicking(true);
    try {
      await props.onCapture();
    } finally {
      setPicking(false);
    }
  };

  const openScore = async (f: File) => {
    setDropError(null);
    setReading(f.name);
    try {
      await props.onScore(f);
    } finally {
      setReading(null);
    }
  };

  const drop = useRef<(files: File[]) => void>(() => {});
  drop.current = (files) => {
    const score = files.find(isScoreFile);
    if (score) return void openScore(score);
    const video = files.find(isVideo);
    if (video && decode) return props.onFile(video);
    setDropError(video ? '这个浏览器不支持 WebCodecs 解码，请用电脑版 Chrome 或 Edge。' : '这个文件打不开。能用的是视频（MP4、MOV、MKV、WebM）和 .mid、.musicxml、.mxl。');
  };

  useEffect(() => {
    const over = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setDragging(true);
    };
    // relatedTarget is null once the pointer leaves the window
    const leave = (e: DragEvent) => !e.relatedTarget && setDragging(false);
    const dropped = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setDragging(false);
      drop.current(Array.from(e.dataTransfer?.files ?? []));
    };
    addEventListener('dragover', over);
    addEventListener('dragleave', leave);
    addEventListener('drop', dropped);
    return () => {
      removeEventListener('dragover', over);
      removeEventListener('dragleave', leave);
      removeEventListener('drop', dropped);
    };
  }, []);

  const notice = dropError ? { text: dropError } : props.notice;
  const info = !dropError && props.notice?.text === NOT_PICKED;

  return (
    <div className="start">
      <h1>把瀑布流钢琴视频扒成谱</h1>
      <p className="start-sub">B 站、YouTube 上那种下落音符的钢琴视频，边放边读，出五线谱、MIDI 和 PDF。手里已经有 MIDI 或 MusicXML 的，也能直接导进来调难度、试听。</p>

      <section className={`sources${dragging ? ' dragging' : ''}`} aria-label="选择来源">
        <div className="source">
          <div className="source-text">
            <h2>采集正在播放的视频</h2>
            {capture ? <p>在弹窗里选「标签页」，挑正在放视频的那个，然后从头播放。播完自动出谱。</p> : <p className="warn">这个浏览器不能采集画面，请用电脑版 Chrome 或 Edge。</p>}
          </div>
          <button type="button" className="btn primary" disabled={!capture || picking} onClick={pick}>
            {picking ? '等你选…' : '选择标签页'}
          </button>
        </div>

        <div className="source">
          <div className="source-text">
            <h2>打开视频文件</h2>
            {decode ? <p>MP4、MOV、MKV、WebM。整个文件逐帧读完，不用守着播放，也不会漏帧。</p> : <p className="warn">这个浏览器不支持 WebCodecs 解码，请用电脑版 Chrome 或 Edge。</p>}
          </div>
          <button type="button" className="btn" disabled={!decode} onClick={() => videoInput.current?.click()}>
            选择视频
          </button>
          <input
            ref={videoInput}
            type="file"
            accept={VIDEO_ACCEPT}
            hidden
            onChange={(e) => {
              const f = Array.from(e.currentTarget.files ?? []).find(isVideo);
              e.currentTarget.value = '';
              if (f) props.onFile(f);
            }}
          />
        </div>

        <div className="source">
          <div className="source-text">
            <h2>导入 MIDI 或 MusicXML</h2>
            <p>{reading ? `正在读取 ${reading}…` : '.mid、.musicxml、.mxl。不用识别，直接出谱、调难度、试听。'}</p>
          </div>
          <button type="button" className="btn" disabled={!!reading} onClick={() => scoreInput.current?.click()}>
            选择乐谱文件
          </button>
          <input
            ref={scoreInput}
            type="file"
            accept={SCORE_ACCEPT}
            hidden
            onChange={(e) => {
              const f = e.currentTarget.files?.[0];
              e.currentTarget.value = '';
              if (f) void openScore(f);
            }}
          />
        </div>

        <div className="drop-label" aria-hidden={!dragging}>
          松开就开始：视频逐帧分析，MIDI 和 MusicXML 直接出谱
        </div>
      </section>

      {notice && (
        <div className={`notice${info ? '' : ' danger'}`} role={info ? 'status' : 'alert'}>
          <span title={notice.detail}>{notice.text}</span>
          <button
            type="button"
            className="btn ghost small"
            onClick={() => {
              setDropError(null);
              props.onDismissNotice();
            }}
          >
            知道了
          </button>
        </div>
      )}

      <p className="privacy">
        视频和文件都在这台电脑的浏览器里处理，不会上传。
        {props.demo && (
          <>
            {' · '}
            <button type="button" className="link" onClick={props.onDemo}>
              没有视频？看一遍演示
            </button>
          </>
        )}
      </p>

      <section className="checklist" aria-labelledby="checklist-title">
        <h2 id="checklist-title">采集前</h2>
        <p>{BEFORE_CAPTURE}</p>
      </section>
    </div>
  );
}
