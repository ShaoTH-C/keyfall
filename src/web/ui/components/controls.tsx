import type { ReactNode } from 'react';

export function Seg<T extends string | number>(props: {
  value: T;
  options: { value: T; label: string; title?: string }[];
  onChange: (v: T) => void;
  label: string;
  disabled?: boolean;
  full?: boolean;
}) {
  return (
    <div className={`seg${props.full ? ' full' : ''}`} role="radiogroup" aria-label={props.label}>
      {props.options.map((o) => (
        <button
          key={String(o.value)}
          type="button"
          role="radio"
          aria-checked={props.value === o.value}
          className={props.value === o.value ? 'on' : ''}
          title={o.title}
          disabled={props.disabled}
          onClick={() => props.onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Row(props: { label: string; children: ReactNode; hint?: string }) {
  return (
    <div className="fix-row">
      <span className="fix-label">{props.label}</span>
      <div className="fix-control">{props.children}</div>
      {props.hint && <p className="hint">{props.hint}</p>}
    </div>
  );
}

export function KeyValues(props: { rows: [string, ReactNode][] }) {
  return (
    <dl className="kv">
      {props.rows.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Notices(props: { items: { text: string; title?: string }[]; tone?: 'warn' | 'danger' }) {
  if (!props.items.length) return null;
  const cls = `notice${props.tone ? ` ${props.tone}` : ''}`;
  const head = props.items.slice(0, 3);
  const rest = props.items.slice(3);
  return (
    <div className="notices">
      {head.map((n, i) => (
        <div key={i} className={cls} title={n.title}>
          {n.text}
        </div>
      ))}
      {rest.length > 0 && (
        <details>
          <summary>另外 {rest.length} 条</summary>
          {rest.map((n, i) => (
            <div key={i} className={cls} title={n.title}>
              {n.text}
            </div>
          ))}
        </details>
      )}
    </div>
  );
}
