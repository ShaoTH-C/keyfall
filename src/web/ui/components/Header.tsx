import type { ThemeChoice } from '../theme.ts';

const NEXT: Record<ThemeChoice, ThemeChoice> = { system: 'light', light: 'dark', dark: 'system' };
const NAME: Record<ThemeChoice, string> = { system: '跟随系统', light: '浅色', dark: '深色' };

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

export function Header(props: { theme: ThemeChoice; onTheme: (t: ThemeChoice) => void; onAbout: () => void }) {
  const label = `主题：${NAME[props.theme]}`;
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
        <button type="button" className="btn ghost small" onClick={props.onAbout}>
          关于
        </button>
        <button type="button" className="btn ghost icon" title={label} aria-label={label} onClick={() => props.onTheme(NEXT[props.theme])}>
          <ThemeIcon theme={props.theme} />
        </button>
      </div>
    </header>
  );
}

const UPDATES: [string, string][] = [['10 月 17 日', '加入 MIDI 和 MusicXML 导入、简化谱、试听']];

export function Footer(props: { version: string; onLicenses: () => void }) {
  const [date, what] = UPDATES[0];
  return (
    <footer className="footer">
      <span>keyfall {props.version}</span>
      <span aria-hidden="true">·</span>
      <span>视频和文件只在这台电脑上处理</span>
      <span aria-hidden="true">·</span>
      <span>MIT 许可</span>
      <span aria-hidden="true">·</span>
      <button type="button" className="link" onClick={props.onLicenses}>
        第三方组件
      </button>
      <span aria-hidden="true">·</span>
      <span>
        最近更新：{date}，{what}
      </span>
    </footer>
  );
}
