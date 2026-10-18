import { useMemo } from 'react';
import type { ReactNode } from 'react';
import type { ImportHints, QNote, Regime, VisionResult } from '../../../core/contracts.ts';
import type { RenderClient } from '../../render/client.ts';
import type { EngineState } from '../App.tsx';
import { diffMarks } from '../arrange.ts';
import type { ArrangeUi } from '../arrange.ts';
import type { Corrections } from '../corrections.ts';
import { explainError, explainWarning } from '../explain.ts';
import { bpmText, keyName, pickupBeats, REGIME_LABEL, signatureText, spellingText, timeText } from '../music.ts';
import { clock } from '../phase.ts';
import { noteCount, originalScore, scoreStatus } from '../state.ts';
import type { AppState, Pages, RenderFailure } from '../state.ts';
import { ArrangePanel } from './ArrangePanel.tsx';
import { CorrectionPanel } from './CorrectionPanel.tsx';
import { Downloads } from './Downloads.tsx';
import { Player } from './Player.tsx';
import { ScorePages } from './ScorePages.tsx';
import type { ScoreEdit } from './ScorePages.tsx';
import { TitleField } from './TitleField.tsx';

const SCHEME: Record<VisionResult['colorScheme'], string> = {
  hands: '两种颜色分左右手',
  single: '单色',
  tracks: '多种颜色（按音轨）',
  pitch: '按音高着色',
};

const HANDS: Record<ImportHints['hands'], string> = {
  tracks: '左右手按文件里的音轨',
  staves: '左右手按文件里的谱表',
  none: '文件没分左右手，按音高分配',
};

const FORMAT = { midi: 'MIDI', musicxml: 'MusicXML' } as const;

const FILE_REGIME: Record<Regime, string> = {
  quantised: '对齐网格',
  performance: '真人演奏（速度有起伏）',
};

function Summary(props: { state: AppState }) {
  const { state } = props;
  const s = state.score?.summary;
  const v = state.vision;
  const trusted = !!state.scoreFile?.trusted;
  const rows: [string, string][] = s
    ? [
        ['速度', `♩ = ${bpmText(s.tempo)}`],
        ['拍号', timeText(s.timeSignature)],
        ['调号', `${keyName(s.keyFifths, s.mode)}（${signatureText(s.keyFifths)}）`],
        ['小节', s.pickupQuarters > 0 ? `${s.measures}（含 ${pickupBeats(s.pickupQuarters, s.timeSignature)} 拍弱起）` : String(s.measures)],
        ['音符', String(s.notes)],
        ['节奏', trusted ? '来自文件的节拍' : (state.imported ? FILE_REGIME : REGIME_LABEL)[s.regime]],
        ...(trusted ? [] : ([['对齐误差', `中位 ${Math.round(s.quantizeErrorMs)} ms`]] as [string, string][])),
      ]
    : [['音符', String(noteCount(state))]];
  const hints = state.imported?.hints;
  const file = state.source?.kind === 'score' ? state.source : null;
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
      {v && (
        <p className="hint">
          分析了 {clock(v.timeline.seconds)} 的视频，{v.timeline.medianFps.toFixed(0)} fps，{SCHEME[v.colorScheme]}。
          {v.timeline.pausedSeconds >= 1 ? ` 暂停 ${Math.round(v.timeline.pausedSeconds)} 秒已跳过。` : ''}
        </p>
      )}
      {hints && (
        <p className="hint">
          {file ? `${FORMAT[file.format]} 文件，` : ''}
          {state.imported?.notes.length} 个音，{HANDS[hints.hands]}。{trusted ? '' : '文件里的时间不在节拍网格上，节拍是重新估计的。'}
          {!trusted && hints.tempoBpm ? `文件标的速度是 ♩ = ${bpmText(hints.tempoBpm)}。` : ''}
        </p>
      )}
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
  if (s.source?.kind === 'score') return `来自乐谱文件 ${s.source.name}`;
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
  onArrange: (a: ArrangeUi) => void;
  onUndo: () => void;
  onRedo: () => void;
  onDiff: (on: boolean) => void;
  onTitle: (t: string) => void;
  onRestart: () => void;
}) {
  const { state, engine } = props;
  const score = state.score;
  const byId = useMemo(() => new Map<number, QNote>((score?.model.notes ?? []).map((n) => [n.id, n])), [score]);
  const report = score?.arrangement;
  const user = state.arrange.user;
  const scoredUser = state.scoredWith.arrange.user;
  const marks = useMemo(() => (state.diff && report ? diffMarks(report, user, scoredUser) : null), [state.diff, report, user, scoredUser]);
  const vision = state.vision;
  const imported = state.imported;

  if (!vision && !imported) {
    return (
      <div className="results">
        {state.error ? (
          <div className="card empty-card">
            <h2>打不开这份乐谱</h2>
            <p title={state.error.detail}>{explainError(state.error.message) ?? state.error.message}</p>
            <button type="button" className="btn primary" onClick={props.onRestart}>
              重新开始
            </button>
          </div>
        ) : (
          <div className="page-msg">
            <span className="spinner" aria-hidden="true" />
            正在读取乐谱…
          </div>
        )}
      </div>
    );
  }

  const empty = noteCount(state) === 0;
  const { busy, renderFailed } = scoreStatus(state, props.pages, props.renderError);
  const scoreError = state.scoreError && (explainError(state.scoreError.message) ?? state.scoreError.message.replace(/^score: /, ''));
  const interrupted = state.interrupted && (explainError(state.interrupted.message) ?? state.interrupted.message);

  const edit: ScoreEdit | null = report
    ? {
        diff: state.diff,
        marks,
        arrange: state.arrange,
        report,
        noteInfo: (id) => {
          const n = byId.get(id);
          return n ? { label: spellingText(n.spelling), staff: n.staff } : null;
        },
        canUndo: state.history.past.length > 0,
        canRedo: state.history.future.length > 0,
        onArrange: props.onArrange,
        onUndo: props.onUndo,
        onRedo: props.onRedo,
        onDiff: props.onDiff,
      }
    : null;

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

  const warnings = [...(score?.warnings ?? []), ...(vision?.warnings ?? imported?.hints.warnings ?? [])];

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
          <Notes warnings={warnings} />
          <button type="button" className="btn primary" onClick={props.onRestart}>
            重新开始
          </button>
        </div>
      ) : (
        <div className="results-body">
          <div className="results-main">
            <Player model={score?.model ?? null} original={originalScore(state)?.model ?? null} title={state.title} busy={busy} />
            <ScorePages svgs={props.pages?.svgs ?? null} busy={busy && !!props.pages} placeholder={placeholder} edit={edit} />
          </div>
          <aside className="results-side">
            {scoreError && props.pages && (
              <div className="notice warn" title={state.scoreError?.detail}>
                重新生成失败，谱面还是上一版：{scoreError}
              </div>
            )}
            {renderFailed && props.pages && <div className="notice warn">这一版乐谱排版失败，谱面还是上一版：{renderFailed}</div>}
            <Summary state={state} />
            <ArrangePanel score={score} scoredWith={state.scoredWith.arrange} arrange={state.arrange} busy={busy} onChange={props.onArrange} />
            <CorrectionPanel
              score={score}
              scoredWith={state.scoredWith.corrections}
              corrections={state.corrections}
              base={state.scoreFile?.base}
              trusted={state.scoreFile?.trusted}
              transpose={state.arrange.transpose}
              busy={busy}
              onChange={props.onCorrect}
            />
            <Downloads
              title={state.title}
              source={state.source}
              score={score}
              vision={vision}
              imported={imported}
              arrange={state.scoredWith.arrange}
              renderer={props.renderer}
              busy={busy}
            />
            <Notes warnings={warnings} />
          </aside>
        </div>
      )}
    </div>
  );
}
