import { Fragment, useMemo, useState } from 'react';
import type { EditReason, ImportHints, QNote, Regime, ScoreSummary, VisionResult } from '../../../core/contracts.ts';
import { gradeBand, gradeText } from '../../../core/arrange/grades.ts';
import type { RenderClient } from '../../render/client.ts';
import type { EngineState } from '../App.tsx';
import { diffMarks, difficultyName, isSimplified, LEVELS } from '../arrange.ts';
import type { ArrangeUi } from '../arrange.ts';
import type { Corrections } from '../corrections.ts';
import { explainError, TEMPO_ASSUMED, warningItems } from '../explain.ts';
import { bpmText, keyName, pickupBeats, REGIME_LABEL, signatureText, spellingText, timeText } from '../music.ts';
import { clock } from '../phase.ts';
import { PlayLink } from '../playlink.ts';
import { assumedTempo, noteCount, originalScore, scoreStatus, tempoAssumed } from '../state.ts';
import type { AppState, Pages, RenderFailure } from '../state.ts';
import { ArrangePanel } from './ArrangePanel.tsx';
import { KeyValues, Notices } from './controls.tsx';
import { CorrectionPanel } from './CorrectionPanel.tsx';
import { Downloads } from './Downloads.tsx';
import { Player } from './Player.tsx';
import { ScorePages } from './ScorePages.tsx';
import type { ScoreEdit, ScoreView } from './ScorePages.tsx';
import { TitleField } from './TitleField.tsx';

const SCHEME: Record<VisionResult['colorScheme'], string> = {
  hands: '两种颜色分左右手',
  single: '单色',
  tracks: '多种颜色（按音轨）',
  pitch: '按音高着色',
};

const HANDS: Record<ImportHints['hands'], string> = {
  tracks: '左右手按音轨分。',
  staves: '左右手按谱表分。',
  none: '文件里没有左右手信息，左右手是按音型和手位自动分的。',
};

const FILE_REGIME: Record<Regime, string> = {
  quantised: '拍子整齐',
  performance: '真人演奏，速度有起伏',
};

const DYNAMICS: Record<NonNullable<ScoreSummary['dynamics']>, string> = {
  audio: '从声音里读的强弱（f、p、渐强渐弱）',
  velocity: '按文件里的力度（f、p、渐强渐弱）',
  none: '没有：画面里看不出强弱，采集时分享标签页的声音才有',
};
const DYNAMICS_NONE_FILE = '没有：文件里的力度都一样';

const LOOSE_GRID_MS = 20;

type Tab = 'arrange' | 'fix' | 'info';

const TABS: { value: Tab; label: string }[] = [
  { value: 'arrange', label: '简化' },
  { value: 'fix', label: '修正' },
  { value: 'info', label: '信息' },
];

const TAB_KEY = 'keyfall.tab';

function storedTab(): Tab | null {
  try {
    const v = sessionStorage.getItem(TAB_KEY);
    return v === 'arrange' || v === 'fix' || v === 'info' ? v : null;
  } catch {
    return null;
  }
}

function storeTab(t: Tab): void {
  try {
    sessionStorage.setItem(TAB_KEY, t);
  } catch {
    // storage blocked
  }
}

function signed(n: number): string {
  return `${n > 0 ? '+' : '−'}${Math.abs(n)}`;
}

function sourceText(s: AppState): string {
  if (s.kind === 'demo') return '演示数据';
  if (s.source?.kind === 'score' || s.source?.kind === 'file') return `来自文件 ${s.source.name}`;
  return '来自采集';
}

function meta(state: AppState): { parts: string[]; variant: string | null } {
  const s = state.score?.summary;
  const parts = s ? [`♩ = ${bpmText(s.tempo)}`, timeText(s.timeSignature), keyName(s.keyFifths, s.mode), `${s.measures} 小节`, `${s.notes} 个音`] : [`${noteCount(state)} 个音`];
  parts.push(sourceText(state));
  const a = state.scoredWith.arrange;
  let variant: string | null = null;
  if (isSimplified(a)) variant = `简化：${a.level > 0 ? LEVELS[a.level].label : '手动修改'}${a.transpose ? `（移调 ${signed(a.transpose)}）` : ''}`;
  else if (a.transpose) variant = `移调 ${signed(a.transpose)}`;
  return { parts, variant };
}

function InfoTab(props: { state: AppState }) {
  const { state } = props;
  const s = state.score?.summary;
  const v = state.vision;
  const trusted = !!state.scoreFile?.trusted;
  const report = state.score?.arrangement;
  const shown = report ? (isSimplified(state.scoredWith.arrange) ? report.after : report.before) : null;
  const assumed = assumedTempo(state);
  const at = assumed ? `，按 ♩ = ${bpmText(assumed)} 算` : '';
  const rows: [string, string][] = s
    ? [
        ['速度', `♩ = ${bpmText(s.tempo)}`],
        ['拍号', timeText(s.timeSignature)],
        ['调号', `${keyName(s.keyFifths, s.mode)}（${signatureText(s.keyFifths)}）`],
        ['小节', s.pickupQuarters > 0 ? `${s.measures}（含 ${pickupBeats(s.pickupQuarters, s.timeSignature)} 拍弱起）` : String(s.measures)],
        ['音符', String(s.notes)],
        ['节奏', trusted ? '来自文件的节拍' : (state.imported ? FILE_REGIME : REGIME_LABEL)[s.regime]],
        ...(shown ? ([['难度', `${shown.grade ? `${difficultyName(gradeBand(shown.grade.rounded))}，${gradeText(shown.grade)}` : difficultyName(shown.level)}${at}`]] as [string, string][]) : []),
        ...(s.dynamics ? ([['强弱', s.dynamics === 'none' && state.imported ? DYNAMICS_NONE_FILE : DYNAMICS[s.dynamics]]] as [string, string][]) : []),
      ]
    : [['音符', String(noteCount(state))]];
  const hints = state.imported?.hints;
  const file = state.source?.kind === 'score' ? state.source : null;
  const fileWarnings = (v?.warnings ?? hints?.warnings ?? []).filter((w) => !(tempoAssumed(state) && TEMPO_ASSUMED.test(w)));
  const items = warningItems([...(state.score?.warnings ?? []), ...fileWarnings]);
  if (assumed) items.unshift({ text: `文件里没写速度，先按 ♩ = ${bpmText(assumed)} 算，可以在「修正」里改。`, fold: false });
  const loose = s && !trusted && s.quantizeErrorMs > LOOSE_GRID_MS ? Math.round(s.quantizeErrorMs) : null;
  return (
    <div className="tab-body info">
      {v && <p className="side-hint">先播一遍听听。拍子和小节线最容易判错，在「修正」里改；谱上点一个音可以删掉。</p>}
      <KeyValues rows={rows} />
      {loose !== null && <div className="notice warn">音符和拍子对得不太齐（差 {loose} ms），拍子可能判错，看看「修正」。</div>}
      {v && (
        <p className="hint">
          分析了 {clock(v.timeline.seconds)} 的视频，每秒 {v.timeline.medianFps.toFixed(0)} 帧，{SCHEME[v.colorScheme]}。
          {v.timeline.pausedSeconds >= 1 ? `暂停 ${Math.round(v.timeline.pausedSeconds)} 秒已跳过。` : ''}
        </p>
      )}
      {hints && (
        <p className="hint">
          {file ? `从 ${file.name} 导入，` : ''}
          {HANDS[hints.hands]}
          {!trusted && hints.tempoBpm ? `文件标的速度是 ♩ = ${bpmText(hints.tempoBpm)}。` : ''}
        </p>
      )}
      <Notices items={items} tone="warn" />
    </div>
  );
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
  const [tab, setTab] = useState<Tab>(() => storedTab() ?? (state.kind === 'score' ? 'arrange' : 'info'));
  const [plainOriginal, setPlainOriginal] = useState(false);
  const [focus, setFocus] = useState<EditReason | null>(null);
  const link = useMemo(() => new PlayLink(), []);
  const byId = useMemo(() => new Map<number, QNote>((score?.model.notes ?? []).map((n) => [n.id, n])), [score]);
  const report = score?.arrangement;
  const user = state.arrange.user;
  const scoredUser = state.scoredWith.arrange.user;
  const view: ScoreView = state.diff ? (plainOriginal ? 'original' : 'diff') : 'simple';
  const marks = useMemo(() => (view === 'diff' && report ? diffMarks(report, user, scoredUser) : null), [view, report, user, scoredUser]);
  const focused = useMemo(() => (view === 'diff' && focus && report ? new Set(report.edits.filter((e) => e.reason === focus).map((e) => e.id)) : null), [view, focus, report]);
  const vision = state.vision;
  const imported = state.imported;
  const m = meta(state);

  const pickTab = (t: Tab) => {
    setTab(t);
    storeTab(t);
  };

  const setView = (v: ScoreView) => {
    setPlainOriginal(v === 'original');
    props.onDiff(v !== 'simple');
  };

  const bar = (
    <div className="results-bar">
      <div className="results-title">
        <TitleField value={state.title} onCommit={props.onTitle} title="点一下改标题" />
        <p className="results-meta">
          {m.parts.map((p, i) => (
            <Fragment key={i}>
              {i > 0 && ' · '}
              <span>{p}</span>
            </Fragment>
          ))}
          {m.variant && <span className="variant"> · {m.variant}</span>}
        </p>
      </div>
      <div className="results-tools">
        <button type="button" className="btn ghost" onClick={props.onRestart}>
          重新开始
        </button>
        <Downloads
          title={state.title}
          source={state.source}
          score={score}
          original={originalScore(state)}
          vision={vision}
          imported={imported}
          arrange={state.scoredWith.arrange}
          pitchShift={state.corrections.pitchShift}
          renderer={props.renderer}
          busy={scoreStatus(state, props.pages, props.renderError).busy}
        />
      </div>
    </div>
  );

  if (!vision && !imported) {
    return (
      <div className="results">
        {bar}
        <div className="score-col">
          {state.error ? (
            <div className="empty-view">
              <h2>打不开这份乐谱</h2>
              <p title={state.error.detail}>{explainError(state.error.message) ?? state.error.message}</p>
              <button type="button" className="btn" onClick={props.onRestart}>
                重新开始
              </button>
            </div>
          ) : (
            <>
              <div className="busy-line" aria-hidden="true" />
              <div className="page-msg">正在读取乐谱…</div>
            </>
          )}
        </div>
      </div>
    );
  }

  const empty = noteCount(state) === 0;
  const { busy, renderFailed } = scoreStatus(state, props.pages, props.renderError);
  const scoreError = state.scoreError && (explainError(state.scoreError.message) ?? state.scoreError.message.replace(/^score: /, ''));
  const interrupted = state.interrupted && (explainError(state.interrupted.message) ?? state.interrupted.message);
  const simplified = isSimplified(state.scoredWith.arrange);
  const assumed = assumedTempo(state);

  const edit: ScoreEdit | null =
    report && view !== 'original'
      ? {
          diff: view === 'diff',
          marks,
          arrange: state.arrange,
          report,
          noteInfo: (id) => {
            const n = byId.get(id);
            return n ? { label: spellingText(n.spelling), staff: n.staff } : null;
          },
          onArrange: props.onArrange,
        }
      : null;
  const history = report ? { canUndo: state.history.past.length > 0, canRedo: state.history.future.length > 0, onUndo: props.onUndo, onRedo: props.onRedo } : null;

  const errors: { text: string; title?: string }[] = [];
  if (engine.status === 'failed') errors.push({ text: `排版引擎加载失败：${engine.message}` });
  if (renderFailed) errors.push({ text: props.pages ? `这一版乐谱排版失败，谱面还是上一版：${renderFailed}` : `乐谱排版失败：${renderFailed}` });
  if (scoreError) errors.push({ text: props.pages ? `重新生成失败，谱面还是上一版：${scoreError}` : `乐谱生成失败：${scoreError}`, title: state.scoreError?.detail });
  const waiting = !props.pages && !errors.length;
  const placeholder = waiting ? <div className="page-msg">{engine.status === 'loading' ? '正在加载排版引擎（约 2.3 MB，只下载一次）…' : '正在生成乐谱…'}</div> : null;

  const toBar = (i: number) => {
    const el = document.querySelectorAll('.pages .page g.measure')[i];
    el?.scrollIntoView({ block: 'center' });
  };

  const onFocus = (r: EditReason | null) => {
    setFocus(r);
    if (r && view !== 'diff') setView('diff');
  };

  return (
    <div className="results">
      {bar}
      <div className="results-body">
        <div className="score-col">
          {(interrupted || errors.length > 0) && (
            <div className="notices">
              {interrupted && (
                <div className="notice warn" role="alert" title={state.interrupted?.detail ?? state.interrupted?.message}>
                  分析中途出错，下面只有出错前识别到的部分：{interrupted}
                </div>
              )}
              {errors.map((e) => (
                <div key={e.text} className="notice danger" role="alert" title={e.title}>
                  {e.text}
                </div>
              ))}
            </div>
          )}
          {empty ? (
            <div className="empty-view">
              <h2>没有识别到音符</h2>
              <p>常见原因：视频没有在播放、键盘被遮住、画面里不是下落音符式的视频，或者清晰度太低。</p>
              <button type="button" className="btn" onClick={props.onRestart}>
                重新开始
              </button>
            </div>
          ) : (
            <ScorePages
              svgs={props.pages?.svgs ?? null}
              busy={busy || waiting}
              placeholder={placeholder}
              edit={edit}
              history={history}
              view={simplified && report ? { value: view, onChange: setView } : null}
              highlight={focused}
              link={link}
            />
          )}
        </div>
        <aside className="side-panel" aria-label="乐谱设置">
          <div className="tabs" role="tablist">
            {TABS.map((t) => (
              <button key={t.value} type="button" role="tab" aria-selected={tab === t.value} onClick={() => pickTab(t.value)}>
                {t.label}
              </button>
            ))}
          </div>
          {tab === 'arrange' && (
            <>
              {assumed && report && <p className="side-hint tab-note">文件里没写速度，难度先按 ♩ = {bpmText(assumed)} 算，可以在「修正」里改。</p>}
              <ArrangePanel
                score={score}
                scoredWith={state.scoredWith.arrange}
                arrange={state.arrange}
                view={simplified ? view : 'simple'}
                busy={busy}
                onChange={props.onArrange}
                onBar={toBar}
                focus={focus}
                onFocus={onFocus}
              />
            </>
          )}
          {tab === 'fix' && (
            <CorrectionPanel
              score={score}
              scoredWith={state.scoredWith.corrections}
              corrections={state.corrections}
              base={state.scoreFile?.base}
              trusted={state.scoreFile?.trusted}
              tempoAssumed={tempoAssumed(state)}
              transpose={state.arrange.transpose}
              busy={busy}
              onChange={props.onCorrect}
            />
          )}
          {tab === 'info' && <InfoTab state={state} />}
        </aside>
      </div>
      {!empty && <Player model={score?.model ?? null} original={originalScore(state)?.model ?? null} title={state.title} busy={busy} link={link} demo={state.kind === 'demo'} />}
    </div>
  );
}
