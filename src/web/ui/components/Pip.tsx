import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { Phase } from '../phase.ts';
import { noteCount } from '../state.ts';
import type { AppState } from '../state.ts';
import { tr } from '../../../core/lang.ts';

interface DocumentPip {
  requestWindow(options: { width: number; height: number }): Promise<Window>;
}

function pipApi(): DocumentPip | null {
  return (globalThis as { documentPictureInPicture?: DocumentPip }).documentPictureInPicture ?? null;
}

function copyStyles(target: Document): void {
  for (const sheet of Array.from(document.styleSheets)) {
    let css = '';
    try {
      css = Array.from(sheet.cssRules, (r) => r.cssText).join('\n');
    } catch {
      continue; // cross-origin sheet
    }
    const el = target.createElement('style');
    el.textContent = css;
    target.head.append(el);
  }
}

export interface Pip {
  supported: boolean;
  win: Window | null;
  error: { text: string; detail: string } | null;
  open(quiet?: boolean): Promise<void>;
  close(): void;
}

export function usePip(onUserClose: () => void): Pip {
  const [win, setWin] = useState<Window | null>(null);
  const [error, setError] = useState<Pip['error']>(null);
  const current = useRef<Window | null>(null);
  const ours = useRef(new WeakSet<Window>());
  const userClose = useRef(onUserClose);
  userClose.current = onUserClose;

  const shut = useCallback((w: Window | null) => {
    if (!w) return;
    ours.current.add(w);
    w.close();
  }, []);

  const open = useCallback(
    async (quiet = false) => {
      const api = pipApi();
      if (!api) return;
      setError(null);
      const prev = current.current;
      if (prev) ours.current.add(prev);
      let w: Window;
      try {
        w = await api.requestWindow({ width: 340, height: 236 });
      } catch (e) {
        if (!quiet) setError({ text: tr('悬浮窗打不开，再点一次「打开悬浮窗」试试。', 'The floating window did not open. Press "Floating window" again.'), detail: e instanceof Error ? e.message : String(e) });
        return;
      }
      copyStyles(w.document);
      w.document.documentElement.lang = document.documentElement.lang;
      w.document.title = 'keyfall';
      w.document.body.className = 'pip-body';
      w.addEventListener(
        'pagehide',
        () => {
          if (current.current === w) current.current = null;
          setWin((c) => (c === w ? null : c));
          if (!ours.current.has(w)) userClose.current();
        },
        { once: true },
      );
      current.current = w;
      setWin(w);
      if (prev && prev !== w && !prev.closed) shut(prev);
    },
    [shut],
  );

  const close = useCallback(() => shut(current.current), [shut]);

  useEffect(() => {
    if (!win) return;
    const sync = () => {
      const t = document.documentElement.getAttribute('data-theme');
      if (t) win.document.documentElement.setAttribute('data-theme', t);
      else win.document.documentElement.removeAttribute('data-theme');
    };
    sync();
    const mo = new MutationObserver(sync);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => mo.disconnect();
  }, [win]);

  useEffect(() => () => shut(current.current), [shut]);

  return { supported: !!pipApi(), win, error, open, close };
}

export type PipStage = 'picking' | 'running' | 'scoring' | 'done' | 'empty' | 'failed';

const LINES: Record<Exclude<PipStage, 'running'>, string> = {
  picking: tr('在弹窗里选正在放视频的标签页', 'Pick the tab that plays the video'),
  scoring: tr('正在生成乐谱，好了会在这里说一声', 'Making the score. This window tells you when it is ready'),
  done: tr('乐谱好了：回到 keyfall 标签页查看', 'The score is ready: go back to the keyfall tab'),
  empty: tr('没有识别到音符：回到 keyfall 标签页看看', 'No notes were found: have a look at the keyfall tab'),
  failed: tr('出错了：回到 keyfall 标签页看看', 'Something went wrong: have a look at the keyfall tab'),
};

export function pipStage(s: Pick<AppState, 'view' | 'error' | 'score' | 'scoreError' | 'vision' | 'imported'>, picking: boolean): PipStage | null {
  if (s.view === 'start') return picking ? 'picking' : null;
  if (s.view === 'analysis') return s.error ? 'failed' : 'running';
  if (!noteCount(s)) return 'empty';
  return s.score ? 'done' : s.scoreError ? 'failed' : 'scoring';
}

export function pipLine(stage: PipStage, problems: string[] = [], phase: Phase | null = null): string | null {
  if (stage !== 'running') return LINES[stage];
  if (problems.length) return problems[0];
  return phase === 'tracking' || phase === 'learning' ? tr('正在识别音符', 'Reading the notes') : null;
}

export function PipBody(props: { title: string; status?: ReactNode; line: string | null; warn?: boolean; action?: { label: string; disabled?: boolean; onClick: () => void } }) {
  return (
    <div className="pip">
      <div className="pip-title">{props.title}</div>
      {props.status}
      {props.line && (props.warn ? <div className="notice warn">{props.line}</div> : <p className="live-line">{props.line}</p>)}
      {props.action && (
        <button type="button" className="btn primary" disabled={props.action.disabled} onClick={props.action.onClick}>
          {props.action.label}
        </button>
      )}
    </div>
  );
}
