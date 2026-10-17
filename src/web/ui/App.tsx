import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import type { Calibration } from '../../core/contracts.ts';
import { RenderClient } from '../render/client.ts';
import type { FromAnalysis } from '../protocol.ts';
import { AboutDialog } from './components/AboutDialog.tsx';
import { AnalysisView } from './components/AnalysisView.tsx';
import { Header } from './components/Header.tsx';
import { ResultsView } from './components/ResultsView.tsx';
import { StartView } from './components/StartView.tsx';
import type { Corrections } from './corrections.ts';
import { toScoreOptions } from './corrections.ts';
import { clock, PHASES, shownPhase } from './phase.ts';
import { CaptureCancelled, Session } from './session.ts';
import { INITIAL, reduce } from './state.ts';
import type { Pages, Preview, RenderFailure, SourceKind } from './state.ts';
import { applyTheme, loadTheme } from './theme.ts';
import type { ThemeChoice } from './theme.ts';
import { cleanTitle, UNTITLED } from './title.ts';

const DEMO = new URLSearchParams(location.search).has('demo');
const BASE_TITLE = document.title;

export type EngineState = { status: 'loading' } | { status: 'ready'; version: string } | { status: 'failed'; message: string };

export function App() {
  const [state, dispatch] = useReducer(reduce, INITIAL);
  const [theme, setTheme] = useState<ThemeChoice>(loadTheme);
  const [about, setAbout] = useState(false);
  const [engine, setEngine] = useState<EngineState>({ status: 'loading' });
  const [pages, setPages] = useState<Pages | null>(null);
  const [renderError, setRenderError] = useState<RenderFailure | null>(null);
  const session = useRef<Session | null>(null);
  const renderer = useRef<RenderClient | null>(null);
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => applyTheme(theme), [theme]);

  const ensureRenderer = useCallback((): RenderClient => {
    if (!renderer.current) {
      const r = new RenderClient(document.baseURI);
      renderer.current = r;
      r.ready.then(
        (version) => setEngine({ status: 'ready', version }),
        (e: unknown) => setEngine({ status: 'failed', message: e instanceof Error ? e.message : String(e) }),
      );
    }
    return renderer.current;
  }, []);

  useEffect(() => () => renderer.current?.dispose(), []);

  const onMessage = useCallback((msg: FromAnalysis) => dispatch({ type: 'msg', msg }), []);

  const adopt = useCallback(
    (s: Session, kind: SourceKind, title?: string) => {
      if (session.current !== s) session.current?.close();
      session.current = s;
      ensureRenderer();
      setPages(null);
      setRenderError(null);
      dispatch({ type: 'begin', kind, title });
    },
    [ensureRenderer],
  );

  const reset = useCallback(() => {
    session.current?.close();
    session.current = null;
    setPages(null);
    setRenderError(null);
    dispatch({ type: 'reset' });
  }, []);

  const startCapture = useCallback(async () => {
    const s = new Session(onMessage);
    try {
      await s.capture(() => dispatch({ type: 'capture-ended' }));
    } catch (e) {
      s.close();
      dispatch({ type: 'notice', notice: e instanceof CaptureCancelled ? '没有选择要采集的标签页或窗口。' : `无法开始采集：${e instanceof Error ? e.message : String(e)}` });
      return;
    }
    adopt(s, 'capture');
  }, [adopt, onMessage]);

  const openFile = useCallback(
    (file: File) => {
      const s = new Session(onMessage);
      adopt(s, 'file', cleanTitle(file.name) || UNTITLED);
      s.open(file);
    },
    [adopt, onMessage],
  );

  const startDemo = useCallback(() => {
    const s = new Session(onMessage);
    adopt(s, 'demo');
    s.demo().catch((e: unknown) => dispatch({ type: 'msg', msg: { type: 'error', message: '演示数据加载失败', detail: String(e) } }));
  }, [adopt, onMessage]);

  const stop = useCallback(() => {
    dispatch({ type: 'stopping' });
    session.current?.stop();
  }, []);

  const setCalibration = useCallback((c: Calibration, preview?: Preview) => {
    if (preview) dispatch({ type: 'preview', preview });
    session.current?.setCalibration(c);
  }, []);

  const requestScore = useCallback((title: string, c: Corrections) => {
    const s = session.current;
    if (!s) return;
    dispatch({ type: 'request-score', corrections: c });
    s.score(toScoreOptions(title || UNTITLED, c), c.pitchShift);
  }, []);

  const vision = state.vision;
  useEffect(() => {
    if (vision?.notes.length) requestScore(stateRef.current.title, stateRef.current.corrections);
  }, [vision, requestScore]);

  const score = state.score;
  useEffect(() => {
    if (!score) return;
    let live = true;
    const r = ensureRenderer();
    r.render(score.musicxml, { target: 'screen' }).then(
      (svgs) => {
        if (!live) return;
        setPages({ musicxml: score.musicxml, svgs });
        setRenderError(null);
      },
      (e: unknown) => {
        if (live) setRenderError({ musicxml: score.musicxml, message: e instanceof Error ? e.message : String(e) });
      },
    );
    return () => {
      live = false;
    };
  }, [score, ensureRenderer]);

  const unsaved = (state.view === 'analysis' && !state.error) || (state.view === 'results' && !!state.vision?.notes.length);
  useEffect(() => {
    if (!unsaved) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    addEventListener('beforeunload', warn);
    return () => removeEventListener('beforeunload', warn);
  }, [unsaved]);

  const phase = shownPhase(state.phase, state.live?.phase ?? null);
  const second = Math.floor(state.live?.videoTime ?? 0);
  useEffect(() => {
    if (state.view === 'analysis' && phase) document.title = `${PHASES[phase].label} ${clock(second)} · keyfall`;
    else if (state.view === 'results') document.title = `${state.title || UNTITLED} · keyfall`;
    else document.title = BASE_TITLE;
  }, [state.view, state.title, phase, second]);

  const discard = useCallback(
    (question: string) => {
      const s = stateRef.current;
      const worth = (s.live?.frames ?? 0) > 300 || !!s.vision?.notes.length;
      if (!worth || confirm(question)) reset();
    },
    [reset],
  );

  const correct = useCallback(
    (c: Corrections) => {
      dispatch({ type: 'corrections', corrections: c });
      requestScore(stateRef.current.title, c);
    },
    [requestScore],
  );

  const retitle = useCallback(
    (title: string) => {
      const t = title.trim() || UNTITLED;
      if (t === stateRef.current.title) return;
      dispatch({ type: 'title', title: t });
      if (stateRef.current.vision?.notes.length) requestScore(t, stateRef.current.corrections);
    },
    [requestScore],
  );

  return (
    <div className="app">
      <Header theme={theme} onTheme={setTheme} onAbout={() => setAbout(true)} />
      {DEMO && (
        <div className="demo-banner" role="status">
          演示模式：画面和音符来自预置数据，不读取任何视频。去掉网址里的 ?demo 即回到正常模式。
        </div>
      )}
      <main className="main">
        {state.view === 'start' && (
          <StartView demo={DEMO} notice={state.notice} onCapture={startCapture} onFile={openFile} onDemo={startDemo} onDismissNotice={() => dispatch({ type: 'notice', notice: null })} />
        )}
        {state.view === 'analysis' && (
          <AnalysisView
            state={state}
            session={session.current}
            onStop={stop}
            onCancel={() => (state.error ? reset() : discard('放弃这次分析？已经记录的内容不会保留。'))}
            onCalibration={setCalibration}
            onTitle={retitle}
          />
        )}
        {state.view === 'results' && (
          <ResultsView
            state={state}
            engine={engine}
            pages={pages}
            renderError={renderError}
            renderer={renderer.current}
            onCorrect={correct}
            onTitle={retitle}
            onRestart={() => discard('回到开始页？这份乐谱不会保存，需要的话先下载。')}
          />
        )}
      </main>
      {about && <AboutDialog engine={engine} onClose={() => setAbout(false)} />}
    </div>
  );
}
