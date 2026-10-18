import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Calibration, LiveState } from '../../../core/contracts.ts';
import { explainError, explainWarning } from '../explain.ts';
import { grabFromFile, grabFromStream } from '../grab.ts';
import type { GrabbedFrame } from '../grab.ts';
import { useViewport } from '../hooks.ts';
import { calibrationRange, canShift, manualCalibration, PRESETS, rangeText, shiftCalibration } from '../keys.ts';
import { clock, PHASES, shownPhase } from '../phase.ts';
import type { Phase } from '../phase.ts';
import type { Session } from '../session.ts';
import type { AppState, Preview } from '../state.ts';
import { cleanTitle, UNTITLED } from '../title.ts';
import { LiveRoll } from './LiveRoll.tsx';
import { usePip } from './Pip.tsx';
import { focusRect, PreviewCanvas } from './PreviewCanvas.tsx';
import type { Point } from './PreviewCanvas.tsx';
import { TitleField } from './TitleField.tsx';

const LOW_CONFIDENCE = 0.6;
const NO_KEYBOARD_HINT_S = 8;

interface Manual {
  image: Preview;
  frameWidth: number;
  frameHeight: number;
  a: Point | null;
  b: Point | null;
  preset: number;
}

function PhasePill(props: { phase: Phase | null; stopping: boolean }) {
  if (props.stopping) return <span className="pill busy">正在停止</span>;
  const p = props.phase ? PHASES[props.phase] : null;
  return <span className={`pill ${p?.tone ?? 'idle'}`}>{p?.label ?? '准备中'}</span>;
}

function Stat(props: { label: string; value: string; unit?: string }) {
  return (
    <div className="stat">
      <span className="stat-label">{props.label}</span>
      <span className="stat-value">
        {props.value}
        {props.unit && <small>{props.unit}</small>}
      </span>
    </div>
  );
}

function sourceLine(s: AppState): string {
  if (s.kind === 'demo') return '演示数据';
  if (!s.source) return s.kind === 'file' ? '本地视频' : '采集';
  if (s.source.kind === 'file') return `文件：${s.source.name}`;
  if (s.source.kind === 'score') return `乐谱文件：${s.source.name}`;
  const where = { browser: '标签页', window: '窗口', monitor: '整个屏幕', unknown: '画面' }[s.source.surface];
  const label = cleanTitle(s.source.label);
  return `采集${where}${label ? `：${label}` : ''}`;
}

function StatusBody(props: { state: AppState; live: LiveState | null; onStop: () => void; compact?: boolean }) {
  const { state, live } = props;
  const phase = shownPhase(state.phase, live?.phase ?? null);
  const p = phase ? PHASES[phase] : null;
  const progress = state.progress && state.progress.total > 0 ? Math.min(1, state.progress.done / state.progress.total) : null;
  return (
    <>
      <div className="status-row">
        <PhasePill phase={phase} stopping={state.stopping} />
        <span className="status-time">{clock(live?.videoTime ?? 0)}</span>
      </div>
      {!props.compact && p?.hint && <p className="status-hint">{state.phaseMessage ?? p.hint}</p>}
      {progress !== null && (
        <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)}>
          <div style={{ width: `${(progress * 100).toFixed(1)}%` }} />
          <span>
            {Math.round(progress * 100)}% · {clock(state.progress?.done ?? 0)} / {clock(state.progress?.total ?? 0)}
          </span>
        </div>
      )}
      <div className="stats">
        <Stat label="有效帧率" value={live ? live.fps.toFixed(1) : '–'} unit="fps" />
        <Stat label="下落速度" value={live && live.speed > 0 ? String(Math.round(live.speed)) : '测量中'} unit={live && live.speed > 0 ? 'px/s' : undefined} />
        {!props.compact && <Stat label="已读帧数" value={live ? String(live.frames) : '0'} />}
        {!props.compact && <Stat label="键盘" value={state.calibration ? calibrationRange(state.calibration) : '未找到'} />}
      </div>
      <button type="button" className="btn primary block" disabled={state.stopping} onClick={props.onStop}>
        {state.stopping ? '正在整理…' : '停止并生成乐谱'}
      </button>
    </>
  );
}

export function AnalysisView(props: {
  state: AppState;
  session: Session | null;
  onStop: () => void;
  onCancel: () => void;
  onCalibration: (c: Calibration, preview?: Preview) => void;
  onTitle: (t: string) => void;
}) {
  const { state } = props;
  const cal = state.calibration;
  const live = state.live;
  const [manual, setManual] = useState<Manual | null>(null);
  const [grabbing, setGrabbing] = useState(false);
  const [grabError, setGrabError] = useState<string | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const pip = usePip();
  const viewport = useViewport();

  useEffect(() => {
    const t0 = performance.now();
    const id = setInterval(() => setElapsed((performance.now() - t0) / 1000), 1000);
    return () => clearInterval(id);
  }, []);

  if (state.error) {
    const explained = explainError(state.error.message);
    const detail = [explained ? state.error.message : '', state.error.detail ?? ''].filter(Boolean).join('\n');
    return (
      <div className="analysis">
        <div className="card error-card" role="alert">
          <h2>分析没能继续</h2>
          <p>{explained ?? state.error.message}</p>
          {detail && <pre className="detail">{detail}</pre>}
          <button type="button" className="btn primary" onClick={props.onCancel}>
            返回开始页
          </button>
        </div>
      </div>
    );
  }

  const startManual = async () => {
    setGrabError(null);
    if (state.preview && cal) {
      setManual({ image: state.preview, frameWidth: cal.frameWidth, frameHeight: cal.frameHeight, a: null, b: null, preset: presetIndex(cal) });
      return;
    }
    setGrabbing(true);
    try {
      let g: GrabbedFrame | null = null;
      if (props.session?.stream) g = await grabFromStream(props.session.stream);
      else if (props.session?.file) g = await grabFromFile(props.session.file);
      if (!g) throw new Error('没有可用的画面');
      setManual({ image: g.preview, frameWidth: g.frameWidth, frameHeight: g.frameHeight, a: null, b: null, preset: 0 });
    } catch (e) {
      setGrabError(`取不到画面：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setGrabbing(false);
    }
  };
  const locked = state.stopping || grabbing;

  const candidate = manual?.a && manual.b ? buildManual(manual, cal) : null;
  const view = !manual && cal && state.preview ? focusRect(cal) : null;
  const aspect = manual ? manual.frameWidth / manual.frameHeight : view ? view.w / view.h : 16 / 9;
  const layout = stageLayout(viewport.width, viewport.height, aspect);
  const lowConfidence = !!cal && (cal.confidence < LOW_CONFIDENCE || cal.rangeConfidence < LOW_CONFIDENCE);
  const phase = shownPhase(state.phase, live?.phase ?? null);
  const searching = !cal && (phase === 'calibrating' || phase === 'decoding' || phase === null);

  return (
    <div className="analysis" style={{ maxWidth: layout.total }}>
      <div className="analysis-head">
        <div className="analysis-source">
          <span className="eyebrow">{sourceLine(state)}</span>
          <TitleField value={state.title === UNTITLED ? '' : state.title} placeholder="给乐谱起个名字（可以边播边填）" onCommit={props.onTitle} />
        </div>
        <div className="analysis-head-tools">
          {pip.supported && state.kind !== 'file' && (
            <button type="button" className="btn ghost" onClick={() => (pip.win ? pip.close() : void pip.open())}>
              {pip.win ? '关闭悬浮窗' : '打开悬浮窗'}
            </button>
          )}
          <button type="button" className="btn ghost" onClick={props.onCancel}>
            取消
          </button>
        </div>
      </div>

      {state.captureEnded && !state.vision && <div className="notice">共享已停止，正在整理已记录的部分。</div>}
      {pip.error && <div className="notice warn">{pip.error}</div>}

      <div className="analysis-body" style={{ gridTemplateColumns: layout.side ? `minmax(0, 1fr) ${layout.side}px` : 'minmax(0, 1fr)' }}>
        <div className="analysis-main">
          {manual ? (
            <PreviewCanvas
              image={manual.image}
              frameWidth={manual.frameWidth}
              frameHeight={manual.frameHeight}
              calibration={candidate}
              lit={null}
              picking={{
                a: manual.a,
                b: manual.b,
                onPick: (p) => setManual((m) => (m ? (!m.a || m.b ? { ...m, a: p, b: null } : { ...m, b: p }) : m)),
              }}
            />
          ) : (
            <PreviewCanvas
              image={state.preview}
              frameWidth={cal?.frameWidth ?? 16}
              frameHeight={cal?.frameHeight ?? 9}
              view={view ?? undefined}
              calibration={cal}
              lit={live && cal && live.lit.length === cal.keys.length ? live.lit : null}
              clustered={state.clustered}
              placeholder={
                <div className="preview-wait">
                  <span className="spinner" aria-hidden="true" />
                  <span>
                    {cal
                      ? '键盘已标定，这里暂时没有预览画面。'
                      : state.kind === 'capture'
                        ? '回到视频标签页，从头开始播放。找到键盘后这里会显示标定结果。'
                        : '正在找键盘…'}
                  </span>
                </div>
              }
            />
          )}
          <LiveRoll calibration={cal} live={manual ? null : live} clustered={state.clustered} />
        </div>

        <aside className="analysis-side">
          {manual ? (
            <div className="card">
              <h2>手动标定键盘</h2>
              <ol className="steps">
                <li className={manual.a ? 'done' : 'now'}>点最左边那个键的左上角（琴键顶端，音符落下的地方）</li>
                <li className={manual.b ? 'done' : manual.a ? 'now' : ''}>点最右边那个键的右下角（白键底部）</li>
              </ol>
              <label className="field">
                <span>键盘大小</span>
                <select value={manual.preset} onChange={(e) => setManual({ ...manual, preset: Number(e.currentTarget.value) })}>
                  {PRESETS.map((p, i) => (
                    <option key={p.keys} value={i}>
                      {rangeText(p.lowest, p.highest, p.keys)}
                    </option>
                  ))}
                </select>
              </label>
              <p className="hint">
                点完后画面上会画出每个键的位置，对齐了再确认。{state.kind === 'file' && '确认后文件会从头重新分析。'}
              </p>
              <div className="row">
                <button
                  type="button"
                  className="btn primary"
                  disabled={!candidate || state.stopping}
                  onClick={() => {
                    if (candidate) props.onCalibration(candidate, manual.image);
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
            </div>
          ) : (
            <>
              <div className="card status">
                <StatusBody state={state} live={live} onStop={props.onStop} />
              </div>
              <div className={`card keyboard-card${lowConfidence ? ' warn' : ''}`}>
                <h2>键盘</h2>
                {cal ? (
                  <>
                    <p className="keyboard-range">{calibrationRange(cal)}</p>
                    <p className="hint">
                      {[
                        cal.source === 'manual' ? '手动标定' : `自动识别，把握 ${Math.round(Math.min(cal.confidence, cal.rangeConfidence) * 100)}%`,
                        lowConfidence ? '把握不大：请核对画面上的 C 键标注，八度不对就点下面的按钮' : '',
                        state.kind === 'file' ? '改八度或手动标定会让文件从头重新分析' : '',
                      ]
                        .filter(Boolean)
                        .join('。') + '。'}
                    </p>
                    <div className="row">
                      <button type="button" className="btn" disabled={locked || !canShift(cal, -12)} onClick={() => props.onCalibration(shiftCalibration(cal, -12))}>
                        低八度
                      </button>
                      <button type="button" className="btn" disabled={locked || !canShift(cal, 12)} onClick={() => props.onCalibration(shiftCalibration(cal, 12))}>
                        高八度
                      </button>
                      <button type="button" className={`btn${lowConfidence ? ' primary' : ' ghost'}`} disabled={locked} onClick={startManual}>
                        {grabbing ? '正在取画面…' : '手动标定'}
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <p className="hint">
                      {searching && elapsed > NO_KEYBOARD_HINT_S
                        ? '还没找到键盘。确认整排琴键都在画面里、视频正在播放；找不到的话可以手动标定。'
                        : '找到键盘后会显示琴键范围。'}
                    </p>
                    <button type="button" className={`btn${searching && elapsed > NO_KEYBOARD_HINT_S ? ' primary' : ''}`} disabled={locked} onClick={startManual}>
                      {grabbing ? '正在取画面…' : '手动标定'}
                    </button>
                  </>
                )}
                {grabError && <p className="hint warn">{grabError}</p>}
              </div>
              {live && live.warnings.length > 0 && (
                <div className="card">
                  <h2>提示</h2>
                  <ul className="warnings">
                    {live.warnings.map((w) => {
                      const shown = explainWarning(w);
                      return (
                        <li key={w} title={shown === w ? undefined : w}>
                          {shown}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </>
          )}
        </aside>
      </div>
      {pip.win &&
        createPortal(
          <div className="pip">
            <div className="pip-title">{state.title || 'keyfall'}</div>
            <StatusBody state={state} live={live} onStop={props.onStop} compact />
          </div>,
          pip.win.document.body,
        )}
    </div>
  );
}

const MAX_WIDTH = 1320;
const GAP = 16;
const CHROME_HEIGHT = 410;

function stageLayout(vw: number, vh: number, aspect: number): { side: number; total: number } {
  const side = vw <= 860 ? 0 : vw <= 1080 ? 290 : 320;
  const outer = Math.min(MAX_WIDTH, vw - (vw <= 860 ? 32 : 48));
  const room = outer - (side ? side + GAP : 0);
  const stage = Math.round(Math.min(room, Math.max(480, (vh - CHROME_HEIGHT) * aspect)));
  return { side, total: side ? stage + GAP + side : outer };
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
