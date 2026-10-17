import { useCallback, useEffect, useState } from 'react';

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

export function usePip(): { supported: boolean; win: Window | null; error: string | null; open(): Promise<void>; close(): void } {
  const [win, setWin] = useState<Window | null>(null);
  const [error, setError] = useState<string | null>(null);

  const open = useCallback(async () => {
    const api = pipApi();
    if (!api) return;
    setError(null);
    let w: Window;
    try {
      w = await api.requestWindow({ width: 340, height: 236 });
    } catch (e) {
      setError(`悬浮窗打不开：${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    copyStyles(w.document);
    w.document.documentElement.lang = 'zh-CN';
    w.document.title = 'keyfall';
    w.document.body.className = 'pip-body';
    w.addEventListener('pagehide', () => setWin(null), { once: true });
    setWin(w);
  }, []);

  const close = useCallback(() => win?.close(), [win]);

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
    return () => {
      mo.disconnect();
      win.close();
    };
  }, [win]);

  return { supported: !!pipApi(), win, error, open, close };
}
