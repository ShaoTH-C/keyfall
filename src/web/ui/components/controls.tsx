import type { ReactNode } from 'react';
import { tr } from '../../../core/lang.ts';

export function Seg<T extends string | number>(props: {
  value: T;
  options: { value: T; label: string; title?: string }[];
  onChange: (v: T) => void;
  label: string;
  disabled?: boolean;
  full?: boolean;
  className?: string;
}) {
  return (
    <div className={`seg${props.full ? ' full' : ''}${props.className ? ` ${props.className}` : ''}`} role="radiogroup" aria-label={props.label}>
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

const SHOWN = 3;

export function Notices(props: { items: { text: string; title?: string; fold?: boolean }[]; tone?: 'warn' | 'danger' }) {
  if (!props.items.length) return null;
  const cls = `notice${props.tone ? ` ${props.tone}` : ''}`;
  const open = props.items.filter((n) => !n.fold);
  const head = open.slice(0, SHOWN);
  const rest = [...open.slice(SHOWN), ...props.items.filter((n) => n.fold)];
  return (
    <div className="notices">
      {head.map((n, i) => (
        <div key={i} className={cls} title={n.title}>
          {n.text}
        </div>
      ))}
      {rest.length > 0 && (
        <details>
          <summary>{tr(`详情（${rest.length} 条）`, `Details (${rest.length})`)}</summary>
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
