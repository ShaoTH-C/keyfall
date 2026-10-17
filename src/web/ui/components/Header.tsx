import type { ThemeChoice } from '../theme.ts';

const THEMES: { value: ThemeChoice; label: string }[] = [
  { value: 'system', label: '跟随系统' },
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' },
];

export function Header(props: { theme: ThemeChoice; onTheme: (t: ThemeChoice) => void; onAbout: () => void }) {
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
        <span className="brand-sub">瀑布流钢琴视频转五线谱</span>
      </div>
      <div className="header-tools">
        <div className="seg" role="radiogroup" aria-label="主题">
          {THEMES.map((t) => (
            <button key={t.value} type="button" role="radio" aria-checked={props.theme === t.value} className={props.theme === t.value ? 'on' : ''} onClick={() => props.onTheme(t.value)}>
              {t.label}
            </button>
          ))}
        </div>
        <button type="button" className="btn ghost" onClick={props.onAbout}>
          关于
        </button>
      </div>
    </header>
  );
}
