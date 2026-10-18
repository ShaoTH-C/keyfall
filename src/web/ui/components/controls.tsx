import type { ReactNode } from 'react';

export function Seg<T extends string | number>(props: { value: T; options: { value: T; label: string; title?: string }[]; onChange: (v: T) => void; label: string; disabled?: boolean }) {
  return (
    <div className="seg" role="radiogroup" aria-label={props.label}>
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
      <span className="fix-label" title={props.hint}>
        {props.label}
      </span>
      <div className="fix-control">{props.children}</div>
    </div>
  );
}
