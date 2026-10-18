import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import type { Calibration, ImportedScore, ImportHints, ScoreOptions, VisionConfig } from '../../core/contracts.ts';
import { RenderClient } from '../render/client.ts';
import type { FromAnalysis } from '../protocol.ts';
import { isPlain, isSimplified, PLAIN, sameArrange, toArrangeOptions } from './arrange.ts';
import type { ArrangeUi } from './arrange.ts';
import { AboutDialog } from './components/AboutDialog.tsx';
import { AnalysisView } from './components/AnalysisView.tsx';
import { Footer, Header } from './components/Header.tsx';
import pkg from '../../../package.json?raw';
import { ResultsView } from './components/ResultsView.tsx';
import { StartView, visionConfigFor } from './components/StartView.tsx';
import type { PlaybackRate } from './components/StartView.tsx';
import type { Corrections } from './corrections.ts';
import { fromHints, toScoreOptions } from './corrections.ts';
import { explainError } from './explain.ts';
import { clock, PHASES, shownPhase } from './phase.ts';
import { CaptureCancelled, NOT_PICKED, readScore, Session } from './session.ts';
import { baseKey, INITIAL, noteCount, reduce, shownXml } from './state.ts';
import type { Pages, Preview, RenderFailure, ScoreFile, ScoreRequest, SourceKind } from './state.ts';
import { applyTheme, loadTheme } from './theme.ts';
import type { ThemeChoice } from './theme.ts';
import { cleanTitle, scoreTitle, UNTITLED } from './title.ts';

const DEMO = new URLSearchParams(location.search).has('demo');

function learnedUrls(): { modelUrl: string; wasmBase: string } {
  return { modelUrl: new URL('vendor/keyfall-ml/roll-seg-v1.onnx', document.baseURI).href, wasmBase: new URL('vendor/onnxruntime/', document.baseURI).href };
}
const BASE_TITLE = document.title;
const VERSION = (JSON.parse(pkg) as { version: string }).version;
const PAGE_CACHE = 4;

export type EngineState = { status: 'loading' } | { status: 'ready'; version: string } | { status: 'failed'; message: string };

function credits(h: ImportHints | undefined): Pick<ScoreOptions, 'subtitle' | 'composer' | 'arranger'> {
  if (!h) return {};
  const o: Pick<ScoreOptions, 'subtitle' | 'composer' | 'arranger'> = {};
  if (h.subtitle) o.subtitle = h.subtitle;
  if (h.composer) o.composer = h.composer;
  if (h.arranger) o.arranger = h.arranger;
  return o;
}

function editable(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  if (el instanceof HTMLInputElement) return !['checkbox', 'radio', 'button', 'range'].includes(el.type);
  return el.isContentEditable || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT';
}

export function App() {
  const [state, dispatch] = useReducer(reduce, INITIAL);
  const [theme, setTheme] = useState<ThemeChoice>(loadTheme);
  const [about, setAbout] = useState<'about' | 'licenses' | null>(null);
  const [engine, setEngine] = useState<EngineState>({ status: 'loading' });
  const [pages, setPages] = useState<Pages | null>(null);
  const [renderError, setRenderError] = useState<RenderFailure | null>(null);
  const session = useRef<Session | null>(null);
  const starts = useRef(0);
  const renderer = useRef<RenderClient | null>(null);
  const rendered = useRef(new Map<string, string[]>());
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
    (s: Session, kind: SourceKind, title?: string, scoreFile?: ScoreFile) => {
      starts.current++;
      if (session.current !== s) session.current?.close();
      session.current = s;
      ensureRenderer();
      setPages(null);
      setRenderError(null);
      rendered.current.clear();
      dispatch({ type: 'begin', kind, title, scoreFile });
    },
    [ensureRenderer],
  );

  const reset = useCallback(() => {
    starts.current++;
    session.current?.close();
    session.current = null;
    setPages(null);
    setRenderError(null);
    rendered.current.clear();
    dispatch({ type: 'reset' });
  }, []);

  const [learned, setLearned] = useState<boolean>(() => {
    try {
      return localStorage.getItem('keyfall.learned') === '1';
    } catch {
      return false;
    }
  });
  const toggleLearned = useCallback((v: boolean) => {
    setLearned(v);
    try {
      localStorage.setItem('keyfall.learned', v ? '1' : '0');
    } catch {
      // private mode
    }
  }, []);
  const [rate, setRate] = useState<PlaybackRate>(1);
  const [captureRate, setCaptureRate] = useState(1);
  const visionConfig = useCallback((kind: 'capture' | 'file'): Partial<VisionConfig> => visionConfigFor(kind, { learned, rate }, learnedUrls), [learned, rate]);

  const startCapture = useCallback(async () => {
    const s = new Session(onMessage);
    const config = visionConfig('capture');
    try {
      await s.capture(() => dispatch({ type: 'capture-ended' }), config);
    } catch (e) {
      s.close();
      dispatch({ type: 'notice', notice: e instanceof CaptureCancelled ? NOT_PICKED : `采集没能开始：${e instanceof Error ? e.message : String(e)}` });
      return;
    }
    setCaptureRate(config.playbackRate ?? 1);
    adopt(s, 'capture');
  }, [adopt, onMessage, visionConfig]);

  const openFile = useCallback(
    (file: File) => {
      const s = new Session(onMessage);
      adopt(s, 'file', cleanTitle(file.name) || UNTITLED);
      s.open(file, visionConfig('file'));
    },
    [adopt, onMessage, visionConfig],
  );

  const openScore = useCallback(
    async (file: File) => {
      const ticket = ++starts.current;
      let parsed: ImportedScore;
      try {
        parsed = await readScore(file);
      } catch (e) {
        if (ticket !== starts.current) return;
        const message = e instanceof Error ? e.message : String(e);
        dispatch({ type: 'notice', notice: `读不了这个乐谱文件：${explainError(message) ?? message}` });
        return;
      }
      if (ticket !== starts.current) return;
      if (!parsed.source.notes.length) {
        dispatch({ type: 'notice', notice: `${file.name} 里没有音符。` });
        return;
      }
      const trusted = !!parsed.source.rhythm;
      const s = new Session(onMessage);
      adopt(s, 'score', scoreTitle(file.name, parsed.hints.title), { format: parsed.format, trusted, base: fromHints(parsed.hints, trusted) });
      s.openScore(file, parsed);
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

  const send = useCallback((r: ScoreRequest) => {
    const s = session.current;
    if (!s) return;
    dispatch({ type: 'request-score', request: r });
    const a = r.arrange;
    const options = { ...toScoreOptions(r.title || UNTITLED, r.corrections, { transpose: a.transpose, chords: a.chords }), ...credits(stateRef.current.imported?.hints) };
    s.score(options, r.corrections.pitchShift, toArrangeOptions(a));
  }, []);

  const ensureBase = useCallback(
    (r: ScoreRequest) => {
      if (!isSimplified(r.arrange)) return;
      const key = baseKey(r);
      const s = stateRef.current;
      if (s.base?.key === key || s.pending.some((p) => baseKey(p) === key && (p.base || !isSimplified(p.arrange)))) return;
      send({ corrections: r.corrections, arrange: { ...PLAIN, transpose: r.arrange.transpose, chords: r.arrange.chords }, title: r.title, base: true });
    },
    [send],
  );

  const requestScore = useCallback(
    (title: string, c: Corrections, a: ArrangeUi) => {
      const r: ScoreRequest = { corrections: c, arrange: a, title };
      send(r);
      ensureBase(r);
    },
    [send, ensureBase],
  );

  const showDiff = useCallback(
    (on: boolean) => {
      dispatch({ type: 'diff', on });
      const s = stateRef.current;
      const latest = [...s.pending].reverse().find((p) => !p.base) ?? s.scoredWith;
      if (on) ensureBase(latest);
    },
    [ensureBase],
  );

  const vision = state.vision;
  const imported = state.imported;
  useEffect(() => {
    if (vision?.notes.length || imported?.notes.length) requestScore(stateRef.current.title, stateRef.current.corrections, stateRef.current.arrange);
  }, [vision, imported, requestScore]);

  const shown = shownXml(state);
  useEffect(() => {
    if (!shown) return;
    const cache = rendered.current;
    const hit = cache.get(shown);
    if (hit) {
      setPages({ musicxml: shown, svgs: hit });
      setRenderError(null);
      return;
    }
    let live = true;
    ensureRenderer()
      .render(shown, { target: 'screen' })
      .then(
        (svgs) => {
          cache.set(shown, svgs);
          if (cache.size > PAGE_CACHE) cache.delete(cache.keys().next().value as string);
          if (!live) return;
          setPages({ musicxml: shown, svgs });
          setRenderError(null);
        },
        (e: unknown) => {
          if (live) setRenderError({ musicxml: shown, message: e instanceof Error ? e.message : String(e) });
        },
      );
    return () => {
      live = false;
    };
  }, [shown, ensureRenderer]);

  const edited = state.view === 'results' && !!state.imported && !isPlain(state.arrange);
  const unsaved = (state.view === 'analysis' && !state.error) || (state.view === 'results' && !!state.vision?.notes.length) || edited;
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
      const worth = (s.live?.frames ?? 0) > 300 || !!s.vision?.notes.length || (!!s.imported && !isPlain(s.arrange));
      if (!worth || confirm(question)) reset();
    },
    [reset],
  );

  const correct = useCallback(
    (c: Corrections) => {
      dispatch({ type: 'corrections', corrections: c });
      requestScore(stateRef.current.title, c, stateRef.current.arrange);
    },
    [requestScore],
  );

  const rearrange = useCallback(
    (a: ArrangeUi) => {
      if (sameArrange(a, stateRef.current.arrange)) return;
      dispatch({ type: 'arrange', arrange: a });
      requestScore(stateRef.current.title, stateRef.current.corrections, a);
    },
    [requestScore],
  );

  const undo = useCallback(() => {
    const s = stateRef.current;
    const prev = s.history.past.at(-1);
    if (!prev) return;
    dispatch({ type: 'undo' });
    requestScore(s.title, s.corrections, prev);
  }, [requestScore]);

  const redo = useCallback(() => {
    const s = stateRef.current;
    const next = s.history.future[0];
    if (!next) return;
    dispatch({ type: 'redo' });
    requestScore(s.title, s.corrections, next);
  }, [requestScore]);

  const inResults = state.view === 'results';
  useEffect(() => {
    if (!inResults) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || editable(e.target)) return;
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) undo();
      else if ((k === 'z' && e.shiftKey) || k === 'y') redo();
      else return;
      e.preventDefault();
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [inResults, undo, redo]);

  const retitle = useCallback(
    (title: string) => {
      const t = title.trim() || UNTITLED;
      if (t === stateRef.current.title) return;
      dispatch({ type: 'title', title: t });
      if (noteCount(stateRef.current)) requestScore(t, stateRef.current.corrections, stateRef.current.arrange);
    },
    [requestScore],
  );

  return (
    <div className={`app${DEMO ? ' with-demo' : ''}`}>
      <div className="top">
        <Header theme={theme} onTheme={setTheme} onAbout={() => setAbout('about')} />
        {DEMO && (
          <div className="demo-bar" role="status">
            演示数据：画面和音符来自预置数据，不读任何视频。去掉网址里的 ?demo 回到正常模式。
          </div>
        )}
      </div>
      <main className="main">
        {state.view === 'start' && (
          <StartView
            demo={DEMO}
            notice={state.notice}
            onCapture={startCapture}
            onFile={openFile}
            onScore={openScore}
            onDemo={startDemo}
            onDismissNotice={() => dispatch({ type: 'notice', notice: null })}
            learned={learned}
            onLearned={toggleLearned}
            rate={rate}
            onRate={setRate}
          />
        )}
        {state.view === 'analysis' && (
          <AnalysisView
            state={state}
            session={session.current}
            onStop={stop}
            onCancel={() => (state.error ? reset() : discard('放弃这次分析？已经记录的内容不会保留。'))}
            onCalibration={setCalibration}
            onTitle={retitle}
            playbackRate={state.kind === 'capture' ? captureRate : 1}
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
            onArrange={rearrange}
            onUndo={undo}
            onRedo={redo}
            onDiff={showDiff}
            onTitle={retitle}
            onRestart={() => (state.error ? reset() : discard('回到开始页？这份乐谱不会保存，需要的话先下载。'))}
          />
        )}
      </main>
      {state.view !== 'analysis' && <Footer version={VERSION} onLicenses={() => setAbout('licenses')} />}
      {about && <AboutDialog engine={engine} licenses={about === 'licenses'} onClose={() => setAbout(null)} />}
    </div>
  );
}
