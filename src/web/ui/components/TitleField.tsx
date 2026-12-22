import { useEffect, useState } from 'react';
import { tr } from '../../../core/lang.ts';

export function TitleField(props: { value: string; onCommit: (v: string) => void; placeholder?: string; title?: string }) {
  const [draft, setDraft] = useState(props.value);
  useEffect(() => setDraft(props.value), [props.value]);
  return (
    <input
      className="title-input"
      value={draft}
      maxLength={80}
      aria-label={tr('乐谱标题', 'Score title')}
      placeholder={props.placeholder}
      title={props.title}
      spellCheck={false}
      onChange={(e) => setDraft(e.currentTarget.value)}
      onBlur={() => props.onCommit(draft)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape') {
          const el = e.currentTarget;
          setDraft(props.value);
          requestAnimationFrame(() => el.blur());
        }
      }}
    />
  );
}
