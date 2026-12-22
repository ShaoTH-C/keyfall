import { useEffect, useRef, useState } from 'react';
import type { VisionConfig } from '../../../core/contracts.ts';
import { tr } from '../../../core/lang.ts';
import { isScoreFile, NOT_PICKED, SCORE_ACCEPT } from '../session.ts';
import type { Notice } from '../state.ts';

export function visionConfigFor(learnedUrls: () => NonNullable<VisionConfig['learned']>): Partial<VisionConfig> {
  return { learned: learnedUrls() };
}

const READABLE = tr(
  '平面键盘、音符往下落的视频，1080p、每秒 60 帧最好。斜着拍的键盘、3D 画面和真人弹琴的视频读不了。',
  'Videos with a flat, straight-on keyboard and notes falling onto it, best at 1080p and 60 fps. Keyboards at an angle, 3D scenes and films of real hands do not work.',
);
const BEFORE_CAPTURE = tr(
  '登录 B 站，选最高清晰度（不登录只有 480P）。关掉弹幕和自动连播，用播放器的「网页全屏」铺满标签页，然后把鼠标移出画面。笔记本接上电源，用电池时浏览器会把采集压到每秒 30 帧。',
  'Pick the highest quality the site offers. Turn off comments, captions and autoplay, let the player fill the tab, and keep the pointer off the picture. Plug in a laptop: on battery the browser captures only 30 frames a second.',
);

const EXAMPLE = { video: './example/minuet-in-g.mp4', poster: './example/minuet-in-g.jpg', title: tr('G 大调小步舞曲', 'Minuet in G') };

async function fetchExample(): Promise<File> {
  const r = await fetch(EXAMPLE.video);
  if (!r.ok) throw new Error(`${EXAMPLE.video} answered ${r.status}`);
  return new File([await r.blob()], `${EXAMPLE.title}.mp4`, { type: 'video/mp4' });
}

const NO_DECODER = tr('这个浏览器解不了视频，请用电脑版 Chrome 或 Edge。', 'This browser cannot decode video files. Use Chrome or Edge on a computer.');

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
  const noticeBox = useRef<HTMLDivElement>(null);
  const [picking, setPicking] = useState(false);
  const [reading, setReading] = useState<string | null>(null);
  const [fetching, setFetching] = useState(false);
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

  const openExample = async () => {
    setDropError(null);
    setFetching(true);
    try {
      props.onFile(await fetchExample());
    } catch {
      setFetching(false);
      setDropError(tr('示例没有下载下来，看看网络再试一次。', 'The example did not download. Check the connection and try again.'));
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
    setDropError(video ? NO_DECODER : tr('这个文件打不开。能用的是视频（MP4、MOV、MKV、WebM）和 .mid、.musicxml、.mxl。', 'This file does not open. Videos (MP4, MOV, MKV, WebM) and .mid, .musicxml or .mxl files do.'));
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

  // keep the braces, React would take scrollIntoView's promise for a cleanup
  useEffect(() => {
    noticeBox.current?.scrollIntoView({ block: 'nearest' });
  }, [notice?.text]);

  return (
    <div className="start">
      <div className="start-head">
        <div>
          <h1>{tr('把瀑布流钢琴视频扒成谱', 'Falling-notes piano videos, turned into sheet music')}</h1>
          <p className="start-sub">
            {tr(
              'B 站、YouTube 上那种下落音符的钢琴视频，边放边读，出五线谱、MIDI 和 PDF。手里已经有 MIDI 或 MusicXML 的，也能直接导进来调难度、试听。',
              'keyfall reads the video while it plays and writes a piano score, MIDI and PDF. A MIDI or MusicXML file works too: make it easier, listen to it, print it.',
            )}
          </p>
        </div>
        <button type="button" className="example" disabled={!decode || fetching} onClick={openExample}>
          <img src={EXAMPLE.poster} width="480" height="270" alt="" />
          <span className="example-label">
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M4.5 2.8v10.4L13 8z" />
            </svg>
            {fetching ? tr('正在打开示例…', 'Opening the example…') : tr('用示例试一次', 'Try the example')}
          </span>
        </button>
      </div>

      <section className={`sources${dragging ? ' dragging' : ''}`} aria-label={tr('选择来源', 'Choose a source')}>
        <div className="source">
          <div className="source-text">
            <h2>{tr('采集正在播放的视频', 'Capture a video as it plays')}</h2>
            {capture ? (
              <p>{tr('在弹窗里选「标签页」，挑正在放视频的那个，然后从头播放。播完自动出谱。', 'Pick the browser tab with the video, then play it from the start. The score comes up at the end.')}</p>
            ) : (
              <p className="warn">{tr('这个浏览器不能采集画面，请用电脑版 Chrome 或 Edge。', 'This browser cannot capture a tab. Use Chrome or Edge on a computer.')}</p>
            )}
          </div>
          <button type="button" className="btn primary" disabled={!capture || picking} onClick={pick}>
            {picking ? tr('等你选…', 'Waiting…') : tr('选择标签页', 'Choose a tab')}
          </button>
        </div>

        <div className="source">
          <div className="source-text">
            <h2>{tr('打开视频文件', 'Open a video file')}</h2>
            {decode ? <p>{tr('MP4、MOV、MKV、WebM。整个文件逐帧读完，不用守着播放，也不会漏帧。', 'MP4, MOV, MKV or WebM. Every frame is read, no need to sit through it.')}</p> : <p className="warn">{NO_DECODER}</p>}
          </div>
          <button type="button" className="btn" disabled={!decode} onClick={() => videoInput.current?.click()}>
            {tr('选择视频', 'Choose a video')}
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
            <h2>{tr('导入 MIDI 或 MusicXML', 'Import MIDI or MusicXML')}</h2>
            <p>{reading ? tr(`正在读取 ${reading}…`, `Reading ${reading}…`) : tr('.mid、.musicxml、.mxl。不用识别，直接出谱、调难度、试听。', '.mid, .musicxml or .mxl. Nothing to recognise, straight to the score.')}</p>
          </div>
          <button type="button" className="btn" disabled={!!reading} onClick={() => scoreInput.current?.click()}>
            {tr('选择乐谱文件', 'Choose a score')}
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
          {tr('松开就开始：视频逐帧分析，MIDI 和 MusicXML 直接出谱', 'Drop to start')}
        </div>
      </section>

      {notice && (
        <div ref={noticeBox} className={`notice${info ? '' : ' danger'}`} role={info ? 'status' : 'alert'}>
          <span title={notice.detail}>{notice.text}</span>
          <button
            type="button"
            className="btn ghost small"
            onClick={() => {
              setDropError(null);
              props.onDismissNotice();
            }}
          >
            {tr('知道了', 'OK')}
          </button>
        </div>
      )}

      <p className="privacy">
        {tr('视频和文件都在这台电脑的浏览器里处理，不会上传。', 'Videos and files stay in your browser. Nothing is uploaded.')}
        {props.demo && (
          <>
            {' · '}
            <button type="button" className="link" onClick={props.onDemo}>
              {tr('看一遍演示', 'Run the demo')}
            </button>
          </>
        )}
      </p>

      <div className="checklist">
        <section>
          <h2>{tr('能读的视频', 'What it can read')}</h2>
          <p>{READABLE}</p>
        </section>
        <section>
          <h2>{tr('采集前', 'Before you capture')}</h2>
          <p>{BEFORE_CAPTURE}</p>
        </section>
      </div>
    </div>
  );
}
