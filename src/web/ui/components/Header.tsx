import { tr } from '../../../core/lang.ts';
import { switchLang } from '../lang.ts';
import type { ThemeChoice } from '../theme.ts';

const NEXT: Record<ThemeChoice, ThemeChoice> = { system: 'light', light: 'dark', dark: 'system' };
const NAME: Record<ThemeChoice, string> = { system: tr('跟随系统', 'same as the system'), light: tr('浅色', 'light'), dark: tr('深色', 'dark') };

function ThemeIcon(props: { theme: ThemeChoice }) {
  if (props.theme === 'light')
    return (
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="3" />
        <path d="M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1 1M11.6 11.6l1 1M3.4 12.6l1-1M11.6 4.4l1-1" />
      </svg>
    );
  if (props.theme === 'dark')
    return (
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d="M13.5 9.5A5.5 5.5 0 0 1 6.5 2.5a5.5 5.5 0 1 0 7 7z" />
      </svg>
    );
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="5.5" />
      <path d="M8 2.5v11a5.5 5.5 0 0 0 0-11z" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function Header(props: { theme: ThemeChoice; languages: boolean; onTheme: (t: ThemeChoice) => void; onAbout: () => void }) {
  const label = `${tr('主题：', 'Theme: ')}${NAME[props.theme]}`;
  return (
    <header className="header">
      <div className="brand">
        <svg className="brand-mark" viewBox="0 0 24 24" aria-hidden="true">
          <rect x="3" y="3" width="4" height="9" rx="1" />
          <rect x="10" y="3" width="4" height="5" rx="1" />
          <rect x="17" y="3" width="4" height="12" rx="1" />
          <path d="M2 16.5h20v4.5H2z" />
        </svg>
        <span className="brand-name">keyfall</span>
      </div>
      <div className="header-tools">
        {props.languages && (
          <button type="button" className="btn ghost small" lang={tr('en', 'zh-CN')} onClick={switchLang}>
            {tr('English', '中文')}
          </button>
        )}
        <button type="button" className="btn ghost small" onClick={props.onAbout}>
          {tr('关于', 'About')}
        </button>
        <button type="button" className="btn ghost icon" title={label} aria-label={label} onClick={() => props.onTheme(NEXT[props.theme])}>
          <ThemeIcon theme={props.theme} />
        </button>
      </div>
    </header>
  );
}

export function Footer(props: { version: string; onLicenses: () => void }) {
  return (
    <footer className="footer">
      <span>keyfall {props.version}</span>
      <span aria-hidden="true">·</span>
      <span>{tr('MIT 许可', 'MIT license')}</span>
      <span aria-hidden="true">·</span>
      <button type="button" className="link" onClick={props.onLicenses}>
        {tr('第三方组件', 'Third-party parts')}
      </button>
      <span aria-hidden="true">·</span>
      <a className="link" href="https://github.com/ShaoTH-C/keyfall" target="_blank" rel="noreferrer">
        {tr('源码', 'Source')}
      </a>
    </footer>
  );
}
