import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Calibration, ImportedScore, ImportHints, ScoreOptions } from '../../core/contracts.ts';
import { RenderClient } from '../render/client.ts';
import type { FromAnalysis } from '../protocol.ts';
import { isPlain, isSimplified, PLAIN, sameArrange, toArrangeOptions } from './arrange.ts';
import type { ArrangeUi } from './arrange.ts';
import { AboutDialog } from './components/AboutDialog.tsx';
import { AnalysisView } from './components/AnalysisView.tsx';
import { Footer, Header } from './components/Header.tsx';
import pkg from '../../../package.json?raw';
import { PipBody, pipLine, pipStage, usePip } from './components/Pip.tsx';
import { ResultsView } from './components/ResultsView.tsx';
import { StartView, visionConfigFor } from './components/StartView.tsx';
import type { Corrections } from './corrections.ts';
import { fromHints, toScoreOptions } from './corrections.ts';
import { explainError } from './explain.ts';
import { clock, PHASES, shownPhase } from './phase.ts';
import { CaptureCancelled, deniedBySystem, NOT_PICKED, readScore, Session } from './session.ts';
import { baseKey, INITIAL, noteCount, reduce, shownXml } from './state.ts';
import type { Notice, Pages, Preview, RenderFailure, ScoreFile, ScoreRequest, SourceKind } from './state.ts';
import { applyTheme, loadTheme } from './theme.ts';
import type { ThemeChoice } from './theme.ts';
import { cleanTitle, scoreTitle, UNTITLED } from './title.ts';
import { tr } from '../../core/lang.ts';

const DEMO = new URLSearchParams(location.search).has('demo');

function learnedUrls(): { modelUrl: string; wasmBase: string } {
  return { modelUrl: new URL('vendor/keyfall-ml/roll-seg-v1.onnx', document.baseURI).href, wasmBase: new URL('vendor/onnxruntime/', document.baseURI).href };
}
const BASE_TITLE = document.title;
const VERSION = (JSON.parse(pkg) as { version: string }).version;
const PAGE_CACHE = 4;
const PIP_KEY = 'keyfall.pip';

function pipWanted(): boolean {
  try {
    return localStorage.getItem(PIP_KEY) !== 'off';
  } catch {
    return true;
  }
}

function storePip(on: boolean): void {
  try {
    localStorage.setItem(PIP_KEY, on ? 'on' : 'off');
  } catch {
    // storage blocked
  }
}

export type EngineState = { status: 'loading' } | { status: 'ready'; version: string } | { status: 'failed'; message: string };

function credits(h: ImportHints | undefined): Pick<ScoreOptions, 'subtitle' | 'composer' | 'arranger'> {
  if (!h) return {};
  const o: Pick<ScoreOptions, 'subtitle' | 'composer' | 'arranger'> = {};
  if (h.subtitle) o.subtitle = h.subtitle;
  if (h.composer) o.composer = h.composer;
  if (h.arranger) o.arranger = h.arranger;
  return o;
}

function captureNotice(e: unknown): Notice {
  if (e instanceof CaptureCancelled) return { text: NOT_PICKED };
  if (deniedBySystem(e)) return { text: tr('系统没有允许浏览器录屏：在「系统设置 › 隐私与安全性 › 屏幕录制」里勾上 Chrome，再点一次「选择标签页」。', 'The system does not let the browser record the screen. Turn on Chrome under System Settings › Privacy & Security › Screen Recording, then press "Choose a tab" again.') };
  return { text: tr('采集没能开始。换成「打开视频文件」试试。', 'The capture did not start. Try opening a video file instead.'), detail: e instanceof Error ? e.message : String(e) };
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
  const [picking, setPicking] = useState(false);
  const session = useRef<Session | null>(null);
  const starts = useRef(0);
  const renderer = useRef<RenderClient | null>(null);
  const rendered = useRef(new Map<string, string[]>());
  const stateRef = useRef(state);
  stateRef.current = state;
  const pip = usePip(() => {
    if (stateRef.current.view !== 'results') storePip(false);
  });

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
  const { open: openPip, close: closePip } = pip;

  const adopt = useCallback(
    (s: Session, kind: SourceKind, title?: string, scoreFile?: ScoreFile) => {
      starts.current++;
      if (session.current !== s) session.current?.close();
      session.current = s;
      if (kind !== 'capture') closePip();
      ensureRenderer();
      setPages(null);
      setRenderError(null);
      rendered.current.clear();
      dispatch({ type: 'begin', kind, title, scoreFile });
    },
    [ensureRenderer, closePip],
  );

  const reset = useCallback(() => {
    starts.current++;
    session.current?.close();
    session.current = null;
    closePip();
    setPages(null);
    setRenderError(null);
    rendered.current.clear();
    dispatch({ type: 'reset' });
  }, [closePip]);

  const startCapture = useCallback(async () => {
    const s = new Session(onMessage);
    // capture() before the floating window, it may use up the click
    const picked = s.capture(() => dispatch({ type: 'capture-ended' }), visionConfigFor(learnedUrls));
    const opening = pipWanted() ? openPip(true) : Promise.resolve();
    setPicking(true);
    try {
      await picked;
    } catch (e) {
      s.close();
      void opening.then(closePip);
      dispatch({ type: 'notice', notice: captureNotice(e) });
      return;
    } finally {
      setPicking(false);
    }
    adopt(s, 'capture');
  }, [adopt, onMessage, openPip, closePip]);

  const togglePip = useCallback(() => {
    storePip(!pip.win);
    if (pip.win) closePip();
    else void openPip();
  }, [pip.win, openPip, closePip]);

  const openFile = useCallback(
    (file: File) => {
      const s = new Session(onMessage);
      adopt(s, 'file', cleanTitle(file.name) || UNTITLED);
      s.open(file, visionConfigFor(learnedUrls));
    },
    [adopt, onMessage],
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
        dispatch({ type: 'notice', notice: { text: `${tr('读不了这个乐谱文件：', 'This score file cannot be read: ')}${explainError(message) ?? message}` } });
        return;
      }
      if (ticket !== starts.current) return;
      if (!parsed.source.notes.length) {
        dispatch({ type: 'notice', notice: { text: tr(`${file.name} 里没有音符。`, `There are no notes in ${file.name}.`) } });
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
    s.demo().catch((e: unknown) => dispatch({ type: 'msg', msg: { type: 'error', message: tr('演示数据加载失败', 'The demo data did not load'), detail: String(e) } }));
  }, [adopt, onMessage]);

  const stop = useCallback(() => {
    dispatch({ type: 'stopping' });
    session.current?.stop();
  }, []);

  const setCalibration = useCallback((c: Calibration, preview?: Preview) => {
    if (preview) dispatch({ type: 'preview', preview });
    dispatch({ type: 'octave', lowest: null });
    session.current?.setCalibration(c);
  }, []);

  const setOctave = useCallback((lowest: number) => dispatch({ type: 'octave', lowest }), []);

  const send = useCallback((r: ScoreRequest) => {
    const s = session.current;
    if (!s) return;
    dispatch({ type: 'request-score', request: r });
    const a = r.arrange;
    const options = { ...toScoreOptions(r.title || UNTITLED, r.corrections, { chords: a.chords }), ...credits(stateRef.current.imported?.hints) };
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

  const stage = pipStage(state, picking);
  const ended = !!pip.win && stage !== null && stage !== 'picking' && stage !== 'running';
  useEffect(() => {
    if (!ended) return;
    const seen = () => {
      if (document.visibilityState === 'visible') closePip();
    };
    seen();
    document.addEventListener('visibilitychange', seen);
    return () => document.removeEventListener('visibilitychange', seen);
  }, [ended, closePip]);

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
        <Header theme={theme} languages={state.view === 'start'} onTheme={setTheme} onAbout={() => setAbout('about')} />
        {DEMO && (
          <div className="demo-bar" role="status">
            {tr('演示数据：画面和音符来自预置数据，不读任何视频。去掉网址里的 ?demo 回到正常模式。', 'Demo data: picture and notes are canned, no video is read. Remove ?demo from the address for the real thing.')}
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
          />
        )}
        {state.view === 'analysis' && (
          <AnalysisView
            state={state}
            session={session.current}
            onStop={stop}
            onCancel={() => (state.error ? reset() : discard(tr('放弃这次识别？已经识别的内容不会保留。', 'Stop here? What was read so far is thrown away.')))}
            onCalibration={setCalibration}
            onOctave={setOctave}
            onTitle={retitle}
            pip={pip}
            onPip={togglePip}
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
            onRestart={() => (state.error ? reset() : discard(tr('回到开始页？这份乐谱不会保存，需要的话先下载。', 'Back to the start page? This score is not saved, so download it first if you want it.')))}
          />
        )}
      </main>
      {state.view !== 'analysis' && <Footer version={VERSION} onLicenses={() => setAbout('licenses')} />}
      {about && <AboutDialog licenses={about === 'licenses'} onClose={() => setAbout(null)} />}
      {pip.win &&
        stage &&
        stage !== 'running' &&
        createPortal(
          <PipBody
            title={stage === 'picking' ? 'keyfall' : state.title || 'keyfall'}
            line={pipLine(stage)}
            warn={stage === 'empty' || stage === 'failed'}
            action={stage === 'picking' || stage === 'scoring' ? undefined : { label: tr('关闭', 'Close'), onClick: closePip }}
          />,
          pip.win.document.body,
        )}
    </div>
  );
}
