import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Calibration, LiveState } from '../../../core/contracts.ts';
import { explainError, warningItems } from '../explain.ts';
import { grabFromFile, grabFromStream, grabFromVideo } from '../grab.ts';
import type { GrabbedFrame } from '../grab.ts';
import { useViewport } from '../hooks.ts';
import { calibrationRange, canShift, manualCalibration, PRESETS, rangeText, shownCalibration } from '../keys.ts';
import { clock, PHASES, shownPhase } from '../phase.ts';
import type { Phase } from '../phase.ts';
import type { Session } from '../session.ts';
import type { AppState, Preview } from '../state.ts';
import { cleanTitle, UNTITLED } from '../title.ts';
import '../../styles/live.css';
import { KeyValues, Notices } from './controls.tsx';
import { TRAIL_LABEL, TrailStrip } from './LiveRoll.tsx';
import { PipBody, pipLine } from './Pip.tsx';
import type { Pip } from './Pip.tsx';
import { focusRect, PreviewCanvas } from './PreviewCanvas.tsx';
import type { Point } from './PreviewCanvas.tsx';
import { TitleField } from './TitleField.tsx';

const LOW_CONFIDENCE = 0.6;
const NO_KEYBOARD_HINT_S = 8;
const LOW_FPS = 31;
const RATES = [24, 25, 30, 50, 60, 120];
// a still page sends about 1 frame a second
const MIN_SOURCE_FPS = 10;
const MIN_READINGS = 5;
const STILL_FPS = 3;
const STILL_STATES = 3;
const SLOW_FPS = 20;
const SLOW_STATES = 10;
// normally takes about 8 s
const LEARN_LONG_S = 15;

interface Manual {
  image: Preview;
  frameWidth: number;
  frameHeight: number;
  a: Point | null;
  b: Point | null;
  preset: number;
}

export function nominalFps(fps: number): number {
  let best = RATES[0];
  for (const r of RATES) if (Math.abs(fps - r) < Math.abs(fps - best)) best = r;
  return Math.abs(fps - best) <= Math.max(1.5, best * 0.04) ? best : Math.round(fps);
}

export function fpsLine(fps: number): { n: number; text: string; low: boolean; warning: string | null } {
  const n = nominalFps(fps);
  const low = n <= LOW_FPS;
  return { n, text: `每秒 ${n} 帧`, low, warning: low ? `这个视频每秒 ${n} 帧：同一个音连得很快时，可能读成一个音。有每秒 60 帧的版本会更准。` : null };
}

export function liveLine(phase: Phase | null, fps: number | null): string | null {
  if (phase !== 'tracking' && phase !== 'learning') return null;
  return fps === null ? '正在识别音符' : `正在识别音符，画面每秒 ${fpsLine(fps).n} 帧`;
}

export const REPLAY = '键盘改好了：把视频拉回开头再放一遍';

export function keyHint(kind: AppState['kind'], cal: Calibration): string {
  const cs = cal.keys.filter((k) => k.midi % 12 === 0).map((k) => `C${k.midi / 12 - 1}`);
  const labels = cs.length > 1 ? `${cs[0]}–${cs[cs.length - 1]}` : (cs[0] ?? 'C 键');
  const cost = kind === 'file' ? '手动标定后文件会从头重新识别。' : kind === 'capture' ? '手动标定后要把视频拉回开头再放一遍。' : '';
  return `画面上标了 ${labels}，和视频里的 C 键标记对一下：整体差一个八度就点低八度或高八度；键框没套住琴键就手动标定。${cost}`;
}

export function statusLine(kind: AppState['kind'], fps: number | null): string {
  const what = kind === 'capture' ? '可以切回视频标签页，标签页标题会显示进度。放完后点「停止并出谱」，或者等它自己结束。' : kind === 'file' ? '读完自动出谱，也可以点「停止并出谱」提前结束。' : '放完后点「停止并出谱」，或者等它自己结束。';
  return `${liveLine('tracking', fps)}。${what}`;
}

export type Flow = 'ok' | 'still' | 'slow';

export function liveProblems(t: { kind: AppState['kind']; phase: Phase | null; flow: Flow; recorded: number; learning: number }): string[] {
  const out: string[] = [];
  if (t.flow === 'still' && t.kind === 'capture') out.push(t.recorded < 1 ? '画面没在动：请从头播放视频' : '画面没在动：继续播放视频，会接着识别');
  if (t.flow === 'slow') out.push('帧率太低，可能漏音：关掉占 CPU 的程序再试');
  if (t.phase === 'learning' && t.learning >= LEARN_LONG_S && t.flow !== 'still') out.push('还没找到下落的音符：确认视频在播放、键盘没被挡住');
  return out;
}

export function shownFps(shown: number | null, next: number | null): number | null {
  return shown !== null && next !== null && fpsLine(shown).text === fpsLine(next).text ? shown : next;
}

// a video element left on a stopped track shows black
export function liveStream(s: Pick<AppState, 'kind' | 'stopping' | 'captureEnded'>, stream: MediaStream | null): MediaStream | null {
  return s.kind === 'capture' && !s.stopping && !s.captureEnded ? stream : null;
}

export class FrameRate {
  private readings: number[] = [];
  private readonly keep: number;

  constructor(keep = 30) {
    this.keep = keep;
  }

  push(fps: number): void {
    if (!(fps >= MIN_SOURCE_FPS)) return;
    this.readings.push(fps);
    if (this.readings.length > this.keep) this.readings.shift();
  }

  value(): number | null {
    const n = this.readings.length;
    if (n < MIN_READINGS) return null;
    const s = [...this.readings].sort((a, b) => a - b);
    return n % 2 ? s[n >> 1] : (s[n / 2 - 1] + s[n / 2]) / 2;
  }
}

export class LitLog {
  private items: { t: number; lit: Uint8Array }[] = [];

  add(t: number, lit: Uint8Array): void {
    const last = this.items[this.items.length - 1];
    if (last && t === last.t) return;
    if (last && t < last.t) this.items = [];
    this.items.push({ t, lit });
    if (this.items.length > 32) this.items.shift();
  }

  find(t: number): Uint8Array | null {
    for (let i = this.items.length - 1; i >= 0; i--) if (this.items[i].t === t) return this.items[i].lit;
    return null;
  }
}

function useSourceFps(live: LiveState | null): number | null {
  const rate = useRef(new FrameRate());
  const [fps, setFps] = useState<number | null>(null);
  useEffect(() => {
    if (!live) return;
    rate.current.push(live.fps);
    const next = rate.current.value();
    setFps((shown) => shownFps(shown, next));
  }, [live]);
  return fps;
}

export class FrameFlow {
  private still = 0;
  private slow = 0;

  push(fps: number, phase: LiveState['phase']): Flow {
    if (phase !== 'tracking' && phase !== 'learning') {
      this.still = 0;
      this.slow = 0;
      return 'ok';
    }
    this.still = fps < STILL_FPS ? this.still + 1 : 0;
    this.slow = fps >= STILL_FPS && fps < SLOW_FPS ? this.slow + 1 : 0;
    if (this.still >= STILL_STATES) return 'still';
    return this.slow >= SLOW_STATES ? 'slow' : 'ok';
  }
}

function useFrameFlow(live: LiveState | null): Flow {
  const flow = useRef(new FrameFlow());
  const [now, setNow] = useState<Flow>('ok');
  useEffect(() => {
    if (live) setNow(flow.current.push(live.fps, live.phase));
  }, [live]);
  return now;
}

function dotOf(phase: Phase | null): string {
  if (phase === 'tracking') return 'rec';
  return phase === 'paused' || phase === 'away' ? 'warn' : '';
}

function Status(props: { state: AppState; live: LiveState | null; time?: boolean }) {
  const { state, live } = props;
  const phase = shownPhase(state.phase, live?.phase ?? null);
  const label = state.stopping ? '正在停止' : phase ? PHASES[phase].label : '准备中';
  const p = state.progress;
  const time = p && p.total > 0 ? `${clock(p.done)} / ${clock(p.total)}` : clock(live?.videoTime ?? 0);
  return (
    <span className="status">
      <span className={`dot ${state.stopping ? '' : dotOf(phase)}`} aria-hidden="true" />
      <span className="label-text">{label}</span>
      {props.time !== false && <span className="time">{time}</span>}
    </span>
  );
}

function sourceLine(s: AppState): string {
  if (s.kind === 'demo') return '演示数据';
  if (!s.source) return s.kind === 'file' ? '视频文件' : '采集';
  if (s.source.kind === 'file') return `视频文件 · ${s.source.name}`;
  if (s.source.kind === 'score') return `乐谱文件 · ${s.source.name}`;
  if (s.source.kind === 'audio') return `按声音识别 · ${s.source.name}`;
  const where = { browser: '标签页', window: '窗口', monitor: '整个屏幕', unknown: '画面' }[s.source.surface];
  const label = cleanTitle(s.source.label);
  return `采集 · ${where}${label ? ` · ${label}` : ''}`;
}

function numbers(live: LiveState | null, sourceFps: number | null, cal: Calibration | null): [string, string][] {
  const rows: [string, string][] = [['有效帧率', live ? `每秒 ${live.fps.toFixed(1)} 帧` : '–']];
  if (sourceFps !== null) rows.push(['视频帧率', fpsLine(sourceFps).text]);
  rows.push(['下落速度', live && live.speed > 0 ? `每秒 ${Math.round(live.speed)} 像素` : '测量中']);
  rows.push(['已读帧数', live ? String(live.frames) : '0']);
  if (cal) rows.push(['键盘', cal.source === 'manual' ? '手动标定' : `自动识别，把握 ${Math.round(Math.min(cal.confidence, cal.rangeConfidence) * 100)}%`]);
  return rows;
}

export function AnalysisView(props: {
  state: AppState;
  session: Session | null;
  onStop: () => void;
  onCancel: () => void;
  onCalibration: (c: Calibration, preview?: Preview) => void;
  onOctave: (lowest: number) => void;
  onTitle: (t: string) => void;
  pip: Pip;
  onPip: () => void;
}) {
  const { state, pip } = props;
  const live = state.live;
  const cal = useMemo(() => state.calibration && shownCalibration(state.calibration, state.octave), [state.calibration, state.octave]);
  const [manual, setManual] = useState<Manual | null>(null);
  const [grabbing, setGrabbing] = useState(false);
  const [grabError, setGrabError] = useState<string | null>(null);
  const [replay, setReplay] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [videoSize, setVideoSize] = useState<{ w: number; h: number } | null>(null);
  const [stopFrame, setStopFrame] = useState<Preview | null>(null);
  const [top, setTop] = useState(48);
  const root = useRef<HTMLDivElement>(null);
  const liveVideo = useRef<HTMLVideoElement | null>(null);
  const litLog = useRef(new LitLog());
  const sourceFps = useSourceFps(live);
  const flow = useFrameFlow(live);
  const viewport = useViewport();
  const onVideoSize = useCallback((w: number, h: number) => setVideoSize((s) => (s && s.w === w && s.h === h ? s : { w, h })), []);
  const phase = shownPhase(state.phase, live?.phase ?? null);
  const learnFrom = useRef<number | null>(null);

  useEffect(() => {
    const t0 = performance.now();
    const id = setInterval(() => setElapsed((performance.now() - t0) / 1000), 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (phase !== 'learning') learnFrom.current = null;
    else learnFrom.current ??= elapsed;
  }, [phase, elapsed]);

  useEffect(() => {
    if (live) litLog.current.add(live.t, live.lit);
  }, [live]);

  useLayoutEffect(() => {
    const el = root.current;
    if (el) setTop(Math.round(el.getBoundingClientRect().top + scrollY));
  }, []);

  if (state.error) {
    const explained = explainError(state.error.message);
    const detail = [explained ? state.error.message : '', state.error.detail ?? ''].filter(Boolean).join('\n');
    return (
      <div className="error-view" role="alert">
        <h2>分析没能继续</h2>
        <p>{explained ?? state.error.message}</p>
        {detail && <pre className="detail">{detail}</pre>}
        <button type="button" className="btn primary" onClick={props.onCancel}>
          返回开始页
        </button>
      </div>
    );
  }

  const stream = liveStream(state, props.session?.stream ?? null);
  const frame = state.kind === 'file' ? state.frame : null;

  const stop = () => {
    const video = liveVideo.current;
    try {
      if (stream && video && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.videoWidth) setStopFrame(grabFromVideo(video).preview);
    } finally {
      props.onStop();
    }
  };

  const startManual = async () => {
    setGrabError(null);
    const video = liveVideo.current;
    const fromVideo = !!stream && !!video && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA;
    if (!fromVideo && state.preview && cal) {
      setManual({ image: state.preview, frameWidth: cal.frameWidth, frameHeight: cal.frameHeight, a: null, b: null, preset: presetIndex(cal) });
      return;
    }
    setGrabbing(true);
    try {
      let g: GrabbedFrame | null = null;
      if (fromVideo && video) g = grabFromVideo(video);
      else if (props.session?.stream) g = await grabFromStream(props.session.stream);
      else if (props.session?.file) g = await grabFromFile(props.session.file);
      if (!g) throw new Error('没有可用的画面');
      setManual({ image: g.preview, frameWidth: g.frameWidth, frameHeight: g.frameHeight, a: null, b: null, preset: cal ? presetIndex(cal) : 0 });
    } catch (e) {
      setGrabError(`取不到画面：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setGrabbing(false);
    }
  };
  const locked = state.stopping || state.captureEnded || grabbing;

  const candidate = manual?.a && manual.b ? buildManual(manual, cal) : null;
  const bitmapSize = frame && frame.bitmap.width > 0 ? { w: frame.bitmap.width, h: frame.bitmap.height } : null;
  const shape = cal ? { w: cal.frameWidth, h: cal.frameHeight } : ((state.kind === 'capture' ? videoSize : bitmapSize) ?? { w: 16, h: 9 });
  const still = stopFrame ?? state.preview;
  const view = !manual && cal ? focusRect(cal, true) : null;
  const layout = stageLayout(viewport.width, viewport.height, top);
  const octaveSet = !!cal && cal !== state.calibration;
  const lowConfidence = !!cal && !octaveSet && (cal.confidence < LOW_CONFIDENCE || cal.rangeConfidence < LOW_CONFIDENCE);
  const searching = !cal && (phase === 'calibrating' || phase === 'decoding' || phase === null);
  const lost = searching && elapsed > NO_KEYBOARD_HINT_S;
  const fits = (l: Uint8Array | null) => (l && cal && l.length === cal.keys.length ? l : null);
  const lit = frame ? fits(live && live.t === frame.t ? live.lit : litLog.current.find(frame.t)) : fits(live?.lit ?? null);
  const rate = sourceFps === null ? null : fpsLine(sourceFps);
  const hint = state.phaseMessage ?? (phase === 'tracking' ? statusLine(state.kind, sourceFps) : phase ? PHASES[phase].hint : '');
  const progress = state.progress && state.progress.total > 0 ? Math.min(1, state.progress.done / state.progress.total) : null;
  const problems = [
    ...liveProblems({ kind: state.kind, phase, flow, recorded: live?.videoTime ?? 0, learning: learnFrom.current === null ? 0 : elapsed - learnFrom.current }),
    ...(replay ? [REPLAY] : []),
  ];
  const warnings = warningItems(live?.warnings ?? []);
  const learning = phase === 'learning';
  const notes = warnings.length > 0 && (
    <section aria-labelledby="warn-title">
      <h2 id="warn-title">提示</h2>
      <Notices items={warnings} tone="warn" />
    </section>
  );

  return (
    <div ref={root} className="analysis">
      <div className="analysis-bar">
        <div className="analysis-source">
          <span className="label">{sourceLine(state)}</span>
          <TitleField value={state.title === UNTITLED ? '' : state.title} placeholder="给乐谱起个名字，可以边播边填" onCommit={props.onTitle} />
        </div>
        <div className="analysis-tools">
          <Status state={state} live={live} />
          {pip.supported && state.kind !== 'file' && (
            <button type="button" className="btn ghost pip-toggle" title="开一个始终在最上面的小窗，显示进度和「停止并出谱」，切到视频标签页也看得到" onClick={props.onPip}>
              {pip.win ? '关闭悬浮窗' : '打开悬浮窗'}
            </button>
          )}
          <button type="button" className="btn ghost" onClick={props.onCancel}>
            取消
          </button>
          <button type="button" className={`btn${manual ? '' : ' primary'}`} disabled={state.stopping} onClick={stop}>
            {state.stopping ? '正在整理…' : '停止并出谱'}
          </button>
        </div>
        {progress !== null && (
          <div
            className="analysis-progress"
            style={{ width: `${(progress * 100).toFixed(1)}%` }}
            role="progressbar"
            aria-label="读取进度"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(progress * 100)}
          />
        )}
      </div>

      <div className="analysis-body">
        <div className="analysis-main">
          <PreviewCanvas
            image={manual ? manual.image : still}
            bitmap={frame?.bitmap ?? null}
            stream={stream}
            videoRef={liveVideo}
            onVideoSize={onVideoSize}
            frameWidth={manual ? manual.frameWidth : shape.w}
            frameHeight={manual ? manual.frameHeight : shape.h}
            maxHeight={layout.previewMax}
            view={view ?? undefined}
            calibration={manual ? candidate : cal}
            lit={manual ? null : lit}
            clustered={state.clustered}
            picking={
              manual
                ? {
                    a: manual.a,
                    b: manual.b,
                    onPick: (p) => setManual((m) => (m ? (!m.a || m.b ? { ...m, a: p, b: null } : { ...m, b: p }) : m)),
                  }
                : undefined
            }
            caption={!manual && !cal ? (state.kind === 'capture' ? '正在找键盘：回到视频标签页，从头开始播放' : '正在找键盘…') : undefined}
            placeholder={cal ? '键盘已标定，这里暂时没有预览画面。' : state.kind === 'capture' ? '回到视频标签页，从头开始播放。找到键盘后这里会显示标定结果。' : '正在找键盘…'}
            strip={cal ? (g) => <TrailStrip {...g} calibration={cal} live={live} notes={state.liveNotes} /> : undefined}
          />
          {cal && !manual && <p className="trail-caption">{TRAIL_LABEL}</p>}
        </div>

        <aside className="side">
          {(state.captureEnded && !state.vision) || pip.error || grabError ? (
            <section>
              {state.captureEnded && !state.vision && <div className="notice">共享已停止，正在整理已识别的部分。</div>}
              {pip.error && (
                <div className="notice warn" title={pip.error.detail}>
                  {pip.error.text}
                </div>
              )}
              {grabError && <div className="notice warn">{grabError}</div>}
            </section>
          ) : null}
          {manual ? (
            <section aria-labelledby="manual-title">
              <h2 id="manual-title">手动标定键盘</h2>
              <ol className="steps">
                <li className={manual.a ? 'done' : 'now'}>点最左边那个键的左上角（琴键顶端，音符落下的地方）</li>
                <li className={manual.b ? 'done' : manual.a ? 'now' : ''}>点最右边那个键的右下角（白键底部）</li>
              </ol>
              <label className="field">
                <span className="label">键盘大小</span>
                <select value={manual.preset} onChange={(e) => setManual({ ...manual, preset: Number(e.currentTarget.value) })}>
                  {PRESETS.map((p, i) => (
                    <option key={p.keys} value={i}>
                      {rangeText(p.lowest, p.highest, p.keys)}
                    </option>
                  ))}
                </select>
              </label>
              <p className="hint">
                点完后画面上会画出每个键的位置，对齐了再确认。{state.kind === 'file' ? '确认后文件会从头重新识别。' : state.kind === 'capture' ? '确认后之前读到的部分不算，要把视频拉回开头再放一遍。' : ''}
              </p>
              <div className="row">
                <button
                  type="button"
                  className="btn primary"
                  disabled={!candidate || state.stopping}
                  onClick={() => {
                    if (candidate) {
                      props.onCalibration(candidate, manual.image);
                      if (state.kind === 'capture') setReplay(true);
                    }
                    setManual(null);
                  }}
                >
                  使用这个键盘
                </button>
                <button type="button" className="btn" disabled={!manual.a} onClick={() => setManual({ ...manual, a: null, b: null })}>
                  重新点
                </button>
                <button type="button" className="btn ghost" onClick={() => setManual(null)}>
                  取消
                </button>
              </div>
            </section>
          ) : (
            <>
              <section>
                {hint && <p className="live-line">{hint}</p>}
                {problems.map((p) => (
                  <div key={p} className="notice warn">
                    {p}
                  </div>
                ))}
                {rate?.warning && <p className="hint">{rate.warning}</p>}
                <details className="live-details">
                  <summary>详情</summary>
                  <KeyValues rows={numbers(live, sourceFps, cal)} />
                </details>
              </section>
              {learning && notes}
              <section aria-labelledby="keyboard-title">
                <h2 id="keyboard-title">键盘</h2>
                {cal ? (
                  <>
                    <p className="keyboard-range">{calibrationRange(cal)}</p>
                    {lowConfidence && <div className="notice warn">不太确定是哪个八度：对一下画面上的 C 键标记，不对就点低八度或高八度。</div>}
                    <p className="hint">{keyHint(state.kind, cal)}</p>
                    <div className="row">
                      <button type="button" className="btn small" disabled={!canShift(cal, -12)} onClick={() => props.onOctave(cal.lowest - 12)}>
                        低八度
                      </button>
                      <button type="button" className="btn small" disabled={!canShift(cal, 12)} onClick={() => props.onOctave(cal.lowest + 12)}>
                        高八度
                      </button>
                      <button type="button" className="btn ghost small" disabled={locked} onClick={startManual}>
                        {grabbing ? '正在取画面…' : '手动标定'}
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <p className="keyboard-range">未找到</p>
                    <p className="side-hint">{lost ? '还没找到键盘。确认整排琴键都在画面里、视频正在播放；找不到的话可以手动标定。' : '找到键盘后会显示琴键范围。'}</p>
                    <div className="row">
                      <button type="button" className={`btn small${lost ? '' : ' ghost'}`} disabled={locked} onClick={startManual}>
                        {grabbing ? '正在取画面…' : '手动标定'}
                      </button>
                    </div>
                  </>
                )}
              </section>
              {!learning && notes}
            </>
          )}
        </aside>
      </div>
      {pip.win &&
        createPortal(
          <PipBody
            title={state.title || 'keyfall'}
            status={<Status state={state} live={live} time={false} />}
            line={pipLine('running', problems, phase)}
            warn={problems.length > 0}
            action={{ label: state.stopping ? '正在整理…' : '停止并出谱', disabled: state.stopping, onClick: stop }}
          />,
          pip.win.document.body,
        )}
    </div>
  );
}

const BAR_H = 56;
const CAPTION_H = 24;

// paddings follow the 1080 and 860 px breakpoints in app.css
function stageLayout(vw: number, vh: number, top: number): { previewMax: number } {
  const pad = vw >= 1080 ? 24 : 16;
  return { previewMax: Math.max(200, vh - top - BAR_H - 2 * pad - CAPTION_H) };
}

function presetIndex(cal: Calibration): number {
  const i = PRESETS.findIndex((p) => p.keys === cal.keys.length && p.lowest === cal.lowest);
  return i < 0 ? 0 : i;
}

function buildManual(m: Manual, previous: Calibration | null): Calibration | null {
  if (!m.a || !m.b) return null;
  const p = PRESETS[m.preset];
  if (Math.abs(m.b.x - m.a.x) < 20 || Math.abs(m.b.y - m.a.y) < 4) return null;
  return manualCalibration({
    frameWidth: m.frameWidth,
    frameHeight: m.frameHeight,
    left: m.a.x,
    right: m.b.x,
    top: m.a.y,
    bottom: m.b.y,
    lowest: p.lowest,
    highest: p.highest,
    waterfallTop: previous && previous.frameWidth === m.frameWidth ? previous.waterfall.y : 0,
  });
}
