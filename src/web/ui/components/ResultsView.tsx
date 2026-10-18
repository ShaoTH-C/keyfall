import type { ReactNode } from 'react';
import type { ScoreResult, VisionResult } from '../../../core/contracts.ts';
import type { RenderClient } from '../../render/client.ts';
import type { EngineState } from '../App.tsx';
import type { Corrections } from '../corrections.ts';
import { explainError, explainWarning } from '../explain.ts';
import { bpmText, keyName, pickupBeats, REGIME_LABEL, signatureText, timeText } from '../music.ts';
import { clock } from '../phase.ts';
import { scoreStatus } from '../state.ts';
import type { AppState, Pages, RenderFailure } from '../state.ts';
import { CorrectionPanel } from './CorrectionPanel.tsx';
import { Downloads } from './Downloads.tsx';
import { Player } from './Player.tsx';
import { ScorePages } from './ScorePages.tsx';
import { TitleField } from './TitleField.tsx';

const SCHEME: Record<VisionResult['colorScheme'], string> = {
  hands: '两种颜色分左右手',
  single: '单色',
  tracks: '多种颜色（按音轨）',
  pitch: '按音高着色',
};

function Summary(props: { score: ScoreResult | null; vision: VisionResult }) {
  const s = props.score?.summary;
  const v = props.vision;
  const rows: [string, string][] = s
    ? [
        ['速度', `♩ = ${bpmText(s.tempo)}`],
        ['拍号', timeText(s.timeSignature)],
        ['调号', `${keyName(s.keyFifths, s.mode)}（${signatureText(s.keyFifths)}）`],
        ['小节', s.pickupQuarters > 0 ? `${s.measures}（含 ${pickupBeats(s.pickupQuarters, s.timeSignature)} 拍弱起）` : String(s.measures)],
        ['音符', String(s.notes)],
        ['节奏', REGIME_LABEL[s.regime]],
        ['对齐误差', `中位 ${Math.round(s.quantizeErrorMs)} ms`],
      ]
    : [['音符', String(v.notes.length)]];
  return (
    <section className="card summary" aria-labelledby="summary-title">
      <h2 id="summary-title">概要</h2>
      <dl>
        {rows.map(([k, val]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{val}</dd>
          </div>
        ))}
      </dl>
      <p className="hint">
        分析了 {clock(v.timeline.seconds)} 的视频，{v.timeline.medianFps.toFixed(0)} fps，{SCHEME[v.colorScheme]}。
        {v.timeline.pausedSeconds >= 1 ? ` 暂停 ${Math.round(v.timeline.pausedSeconds)} 秒已跳过。` : ''}
      </p>
    </section>
  );
}

function Warning(props: { text: string }) {
  const shown = explainWarning(props.text);
  return <li title={shown === props.text ? undefined : props.text}>{shown}</li>;
}

function Notes(props: { warnings: string[] }) {
  if (!props.warnings.length) return null;
  const [first, ...rest] = props.warnings;
  return (
    <section className="card">
      <h2>提示</h2>
      <ul className="warnings">
        <Warning text={first} />
      </ul>
      {rest.length > 0 && (
        <details>
          <summary>另外 {rest.length} 条</summary>
          <ul className="warnings">
            {rest.map((w, i) => (
              <Warning key={i} text={w} />
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function sourceText(s: AppState): string {
  if (s.kind === 'demo') return '演示数据';
  if (s.source?.kind === 'file') return `来自文件 ${s.source.name}`;
  return '来自采集';
}

export function ResultsView(props: {
  state: AppState;
  engine: EngineState;
  pages: Pages | null;
  renderError: RenderFailure | null;
  renderer: RenderClient | null;
  onCorrect: (c: Corrections) => void;
  onTitle: (t: string) => void;
  onRestart: () => void;
}) {
  const { state, engine } = props;
  const vision = state.vision;
  if (!vision) return null;
  const score = state.score;
  const empty = vision.notes.length === 0;
  const { busy, renderFailed } = scoreStatus(state, props.pages, props.renderError);
  const scoreError = state.scoreError && (explainError(state.scoreError.message) ?? state.scoreError.message.replace(/^score: /, ''));
  const interrupted = state.interrupted && (explainError(state.interrupted.message) ?? state.interrupted.message);

  let placeholder: ReactNode;
  if (engine.status === 'failed') placeholder = <div className="page-msg warn">排版引擎加载失败：{engine.message}</div>;
  else if (renderFailed) placeholder = <div className="page-msg warn">乐谱排版失败：{renderFailed}</div>;
  else if (scoreError)
    placeholder = (
      <div className="page-msg warn" title={state.scoreError?.detail}>
        乐谱生成失败：{scoreError}
      </div>
    );
  else
    placeholder = (
      <div className="page-msg">
        <span className="spinner" aria-hidden="true" />
        {engine.status === 'loading' ? '正在加载排版引擎（约 2.3 MB，只下载一次）…' : '正在生成乐谱…'}
      </div>
    );

  return (
    <div className="results">
      <div className="results-head">
        <div className="results-title">
          <span className="eyebrow">{sourceText(state)}</span>
          <TitleField value={state.title} onCommit={props.onTitle} />
        </div>
        <button type="button" className="btn" onClick={props.onRestart}>
          重新开始
        </button>
      </div>

      {interrupted && (
        <div className="notice warn" role="alert" title={state.interrupted?.detail ?? state.interrupted?.message}>
          分析中途出错，下面只有出错前记录到的部分：{interrupted}
        </div>
      )}

      {empty ? (
        <div className="card empty-card">
          <h2>没有识别到音符</h2>
          <p>常见原因：视频没有在播放、键盘被遮住、画面里不是下落音符式的视频，或者清晰度太低。</p>
          <Notes warnings={vision.warnings} />
          <button type="button" className="btn primary" onClick={props.onRestart}>
            重新开始
          </button>
        </div>
      ) : (
        <div className="results-body">
          <div className="results-main">
            <ScorePages svgs={props.pages?.svgs ?? null} busy={busy && !!props.pages} placeholder={placeholder} />
            <Player model={score?.model ?? null} title={state.title} busy={busy} />
          </div>
          <aside className="results-side">
            {scoreError && props.pages && (
              <div className="notice warn" title={state.scoreError?.detail}>
                重新生成失败，谱面还是上一版：{scoreError}
              </div>
            )}
            {renderFailed && props.pages && <div className="notice warn">这一版乐谱排版失败，谱面还是上一版：{renderFailed}</div>}
            <Summary score={score} vision={vision} />
            <CorrectionPanel score={score} scoredWith={state.scoredWith} corrections={state.corrections} busy={busy} onChange={props.onCorrect} />
            <Downloads title={state.title} source={state.source} score={score} vision={vision} renderer={props.renderer} busy={busy} />
            <Notes warnings={[...(score?.warnings ?? []), ...vision.warnings]} />
          </aside>
        </div>
      )}
    </div>
  );
}
