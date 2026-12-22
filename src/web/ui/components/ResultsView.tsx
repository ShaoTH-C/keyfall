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
import { tr } from '../../../core/lang.ts';

const SCHEME: Record<VisionResult['colorScheme'], string> = {
  hands: tr('两种颜色分左右手', 'two colours for the two hands'),
  single: tr('单色', 'one colour'),
  tracks: tr('多种颜色（按音轨）', 'several colours, one per track'),
  pitch: tr('按音高着色', 'coloured by pitch'),
};

const HANDS: Record<ImportHints['hands'], string> = {
  tracks: tr('左右手按音轨分。', 'The hands follow the tracks.'),
  staves: tr('左右手按谱表分。', 'The hands follow the staves.'),
  none: tr('文件里没有左右手信息，左右手是按音型和手位自动分的。', 'The file does not name the hands, so they were split by pattern and position.'),
};

const FILE_REGIME: Record<Regime, string> = {
  quantised: tr('拍子整齐', 'even beat'),
  performance: tr('真人演奏，速度有起伏', 'live performance, the tempo moves'),
};

const DYNAMICS: Record<NonNullable<ScoreSummary['dynamics']>, string> = {
  audio: tr('从声音里读的强弱（f、p、渐强渐弱）', 'read from the sound (f, p, hairpins)'),
  velocity: tr('按文件里的力度（f、p、渐强渐弱）', 'from the velocities in the file (f, p, hairpins)'),
  none: tr('没有：画面里看不出强弱，采集时分享标签页的声音才有', 'none: the picture does not show them; share the sound of the tab to get them'),
};
const DYNAMICS_NONE_FILE = tr('没有：文件里的力度都一样', 'none: every velocity in the file is the same');

const LOOSE_GRID_MS = 20;

type Tab = 'arrange' | 'fix' | 'info';

const TABS: { value: Tab; label: string }[] = [
  { value: 'arrange', label: tr('简化', 'Simplify') },
  { value: 'fix', label: tr('修正', 'Correct') },
  { value: 'info', label: tr('信息', 'Info') },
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
  if (s.kind === 'demo') return tr('演示数据', 'Demo data');
  if (s.source?.kind === 'score' || s.source?.kind === 'file') return `${tr('来自文件', 'From')} ${s.source.name}`;
  return tr('来自采集', 'From a capture');
}

function meta(state: AppState): { parts: string[]; variant: string | null } {
  const s = state.score?.summary;
  const parts = s ? [`♩ = ${bpmText(s.tempo)}`, timeText(s.timeSignature), keyName(s.keyFifths, s.mode), tr(`${s.measures} 小节`, `${s.measures} bars`), tr(`${s.notes} 个音`, `${s.notes} notes`)] : [tr(`${noteCount(state)} 个音`, `${noteCount(state)} notes`)];
  parts.push(sourceText(state));
  const a = state.scoredWith.arrange;
  let variant: string | null = null;
  if (isSimplified(a)) variant = `${tr('简化：', 'Simplified: ')}${a.level > 0 ? LEVELS[a.level].label : tr('手动修改', 'by hand')}${a.transpose ? tr(`（移调 ${signed(a.transpose)}）`, ` (transposed ${signed(a.transpose)})`) : ''}`;
  else if (a.transpose) variant = `${tr('移调', 'Transposed')} ${signed(a.transpose)}`;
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
  const at = assumed ? tr(`，按 ♩ = ${bpmText(assumed)} 算`, `, at ♩ = ${bpmText(assumed)}`) : '';
  const rows: [string, string][] = s
    ? [
        [tr('速度', 'Tempo'), `♩ = ${bpmText(s.tempo)}`],
        [tr('拍号', 'Time signature'), timeText(s.timeSignature)],
        [tr('调号', 'Key'), tr(`${keyName(s.keyFifths, s.mode)}（${signatureText(s.keyFifths)}）`, `${keyName(s.keyFifths, s.mode)} (${signatureText(s.keyFifths)})`)],
        [tr('小节', 'Bars'), s.pickupQuarters > 0 ? tr(`${s.measures}（含 ${pickupBeats(s.pickupQuarters, s.timeSignature)} 拍弱起）`, `${s.measures}, with a pickup of ${pickupBeats(s.pickupQuarters, s.timeSignature)}`) : String(s.measures)],
        [tr('音符', 'Notes'), String(s.notes)],
        [tr('节奏', 'Rhythm'), trusted ? tr('来自文件的节拍', 'the beats in the file') : (state.imported ? FILE_REGIME : REGIME_LABEL)[s.regime]],
        ...(shown ? ([[tr('难度', 'Difficulty'), `${shown.grade ? `${difficultyName(gradeBand(shown.grade.rounded))}${tr('，', ', ')}${gradeText(shown.grade)}` : difficultyName(shown.level)}${at}`]] as [string, string][]) : []),
        ...(s.dynamics ? ([[tr('强弱', 'Dynamics'), s.dynamics === 'none' && state.imported ? DYNAMICS_NONE_FILE : DYNAMICS[s.dynamics]]] as [string, string][]) : []),
      ]
    : [[tr('音符', 'Notes'), String(noteCount(state))]];
  const hints = state.imported?.hints;
  const file = state.source?.kind === 'score' ? state.source : null;
  const fileWarnings = (v?.warnings ?? hints?.warnings ?? []).filter((w) => !(tempoAssumed(state) && TEMPO_ASSUMED.test(w)));
  const items = warningItems([...(state.score?.warnings ?? []), ...fileWarnings]);
  if (assumed) items.unshift({ text: tr(`文件里没写速度，先按 ♩ = ${bpmText(assumed)} 算，可以在「修正」里改。`, `The file gives no tempo: ♩ = ${bpmText(assumed)} is assumed. You can set it under "Correct".`), fold: false });
  const loose = s && !trusted && s.quantizeErrorMs > LOOSE_GRID_MS ? Math.round(s.quantizeErrorMs) : null;
  return (
    <div className="tab-body info">
      {v && <p className="side-hint">{tr('先播一遍听听。拍子和小节线最容易判错，在「修正」里改；谱上点一个音可以删掉。', 'Play it once. The beat and the bar lines go wrong most often; fix them under "Correct". Click a note in the score to remove it.')}</p>}
      <KeyValues rows={rows} />
      {loose !== null && <div className="notice warn">{tr(`音符和拍子对得不太齐（差 ${loose} ms），拍子可能判错，看看「修正」。`, `The notes do not sit well on the beat (${loose} ms off). The beat may be wrong, see "Correct".`)}</div>}
      {v && (
        <p className="hint">
          {tr(`分析了 ${clock(v.timeline.seconds)} 的视频，每秒 ${v.timeline.medianFps.toFixed(0)} 帧，${SCHEME[v.colorScheme]}。`, `Read ${clock(v.timeline.seconds)} of video at ${v.timeline.medianFps.toFixed(0)} frames a second, ${SCHEME[v.colorScheme]}.`)}
          {v.timeline.pausedSeconds >= 1 ? tr(`暂停 ${Math.round(v.timeline.pausedSeconds)} 秒已跳过。`, ` ${Math.round(v.timeline.pausedSeconds)} s of pauses were skipped.`) : ''}
        </p>
      )}
      {hints && (
        <p className="hint">
          {file ? tr(`从 ${file.name} 导入，`, `Imported from ${file.name}. `) : ''}
          {HANDS[hints.hands]}
          {!trusted && hints.tempoBpm ? tr(`文件标的速度是 ♩ = ${bpmText(hints.tempoBpm)}。`, ` The file says ♩ = ${bpmText(hints.tempoBpm)}.`) : ''}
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
        <TitleField value={state.title} onCommit={props.onTitle} title={tr('点一下改标题', 'Click to change the title')} />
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
          {tr('重新开始', 'Start over')}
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
              <h2>{tr('打不开这份乐谱', 'This score cannot be opened')}</h2>
              <p title={state.error.detail}>{explainError(state.error.message) ?? state.error.message}</p>
              <button type="button" className="btn" onClick={props.onRestart}>
                {tr('重新开始', 'Start over')}
              </button>
            </div>
          ) : (
            <>
              <div className="busy-line" aria-hidden="true" />
              <div className="page-msg">{tr('正在读取乐谱…', 'Reading the score…')}</div>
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
  if (engine.status === 'failed') errors.push({ text: `${tr('排版引擎加载失败：', 'The engraver did not load: ')}${engine.message}` });
  if (renderFailed) errors.push({ text: props.pages ? tr(`这一版乐谱排版失败，谱面还是上一版：${renderFailed}`, `This version could not be drawn, the page still shows the last one: ${renderFailed}`) : tr(`乐谱排版失败：${renderFailed}`, `The score could not be drawn: ${renderFailed}`) });
  if (scoreError) errors.push({ text: props.pages ? tr(`重新生成失败，谱面还是上一版：${scoreError}`, `Making the score again failed, the page still shows the last one: ${scoreError}`) : tr(`乐谱生成失败：${scoreError}`, `The score could not be made: ${scoreError}`), title: state.scoreError?.detail });
  const waiting = !props.pages && !errors.length;
  const placeholder = waiting ? <div className="page-msg">{engine.status === 'loading' ? tr('正在加载排版引擎（约 2.3 MB，只下载一次）…', 'Loading the engraver (about 2.3 MB, only once)…') : tr('正在生成乐谱…', 'Making the score…')}</div> : null;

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
                  {tr('分析中途出错，下面只有出错前识别到的部分：', 'The analysis broke off. Below is only what was read before that: ')}
          {interrupted}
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
              <h2>{tr('没有识别到音符', 'No notes were found')}</h2>
              <p>{tr('常见原因：视频没有在播放、键盘被遮住、画面里不是下落音符式的视频，或者清晰度太低。', 'The usual reasons: the video was not playing, something covered the keyboard, it is not a falling-notes video, or the quality is too low.')}</p>
              <button type="button" className="btn" onClick={props.onRestart}>
                {tr('重新开始', 'Start over')}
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
        <aside className="side-panel" aria-label={tr('乐谱设置', 'Score settings')}>
          <div className="tabs" role="tablist">
            {TABS.map((t) => (
              <button key={t.value} type="button" role="tab" aria-selected={tab === t.value} onClick={() => pickTab(t.value)}>
                {t.label}
              </button>
            ))}
          </div>
          {tab === 'arrange' && (
            <>
              {assumed && report && <p className="side-hint tab-note">{tr(`文件里没写速度，难度先按 ♩ = ${bpmText(assumed)} 算，可以在「修正」里改。`, `The file gives no tempo; the difficulty assumes ♩ = ${bpmText(assumed)}. You can set it under "Correct".`)}</p>}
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
