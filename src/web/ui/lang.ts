import { currentLang, setLang } from '../../core/lang.ts';
import type { Lang } from '../../core/lang.ts';

const KEY = 'keyfall.lang';

function saved(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function pickLang(stored: string | null, browser: string): Lang {
  if (stored === 'zh' || stored === 'en') return stored;
  return /^zh\b/i.test(browser) ? 'zh' : 'en';
}

export function switchLang(): void {
  try {
    localStorage.setItem(KEY, currentLang() === 'zh' ? 'en' : 'zh');
  } catch {
    return;
  }
  location.reload();
}

// main.tsx imports this file first, the panels read it while loading
setLang(pickLang(saved(), navigator.language));
document.documentElement.lang = currentLang() === 'zh' ? 'zh-CN' : 'en';
if (currentLang() === 'en') {
  document.title = 'keyfall · piano videos to sheet music';
  document.querySelector('meta[name="description"]')?.setAttribute('content', 'Turns falling-notes piano videos into sheet music and MIDI, in the browser.');
}
