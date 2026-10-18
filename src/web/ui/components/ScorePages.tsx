import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import type { ArrangementReport } from '../../../core/contracts.ts';
import { autoOmitted, countText, noteIdOf, octaveOf, omitNote, omitState, restoreNote, shiftOctave, switchHand, userCounts } from '../arrange.ts';
import type { ArrangeUi, Marks } from '../arrange.ts';
import { useWidth } from '../hooks.ts';
import { applyMarks, markOnly, noteAt, piecesOf } from '../notehits.ts';

const ZOOMS = [50, 67, 80, 100, 125, 150, 200];
// A4 width at 96 dpi
const PAGE_PX = 794;
const GUTTER = 32;
const FIT_MAX_PX = 1100;
const MENU_PX = 460;

export type Zoom = number | 'fit';

export interface ScoreEdit {
  diff: boolean;
  marks: Marks | null;
  arrange: ArrangeUi;
  report: ArrangementReport | undefined;
  noteInfo(id: number): { label: string; staff: 1 | 2 } | null;
  canUndo: boolean;
  canRedo: boolean;
  onArrange(a: ArrangeUi): void;
  onUndo(): void;
  onRedo(): void;
  onDiff(on: boolean): void;
}

interface Picked {
  id: number;
  left: number;
  top: number;
}

function omittedNow(edit: ScoreEdit, id: number): boolean {
  if (edit.marks) return edit.marks.omitted.has(id);
  const s = omitState(edit.arrange.user, id);
  if (s) return s === 'omit';
  return !!edit.report?.omitted.includes(id);
}

function NoteMenu(props: { picked: Picked; edit: ScoreEdit; onClose: () => void }) {
  const { picked, edit } = props;
  const { id } = picked;
  const a = edit.arrange;
  const info = edit.noteInfo(id);
  const omitted = omittedNow(edit, id);
  const octave = octaveOf(a.user, id);
  const apply = (user: ArrangeUi['user']) => edit.onArrange({ ...a, user });
  return (
    <div className="note-menu" style={{ left: picked.left, top: picked.top }} role="toolbar" aria-label="改这个音">
      <span className="note-menu-label">{info ? `${info.label} · ${info.staff === 1 ? '右手' : '左手'}` : '这个音'}</span>
      <button type="button" className="btn small" disabled={omitted || octave >= 12} onClick={() => apply(shiftOctave(a.user, id, 1))}>
        升八度
      </button>
      <button type="button" className="btn small" disabled={omitted || octave <= -12} onClick={() => apply(shiftOctave(a.user, id, -1))}>
        降八度
      </button>
      <button type="button" className="btn small" disabled={omitted || !info} onClick={() => info && apply(switchHand(a.user, id, info.staff))}>
        换手
      </button>
      {omitted ? (
        <button type="button" className="btn small" onClick={() => apply(restoreNote(a.user, id, autoOmitted(edit.report, id)))}>
          恢复
        </button>
      ) : (
        <button type="button" className="btn small" onClick={() => apply(omitNote(a.user, id))}>
          删除
        </button>
      )}
      <button type="button" className="btn ghost small" onClick={props.onClose}>
        关闭
      </button>
    </div>
  );
}

function EditBar(props: { edit: ScoreEdit; busy: boolean }) {
  const { edit } = props;
  const n = userCounts(edit.arrange.user);
  return (
    <div className="edit-bar">
      <label className="check">
        <input type="checkbox" checked={edit.diff} onChange={(e) => edit.onDiff(e.currentTarget.checked)} />
        <span>显示被删的音（灰色）</span>
      </label>
      <div className="edit-tools">
        <button type="button" className="btn small" disabled={!edit.canUndo} title="Ctrl+Z" onClick={edit.onUndo}>
          撤销
        </button>
        <button type="button" className="btn small" disabled={!edit.canRedo} title="Ctrl+Shift+Z" onClick={edit.onRedo}>
          重做
        </button>
        <button type="button" className="btn small" disabled={!edit.arrange.user.length} onClick={() => edit.onArrange({ ...edit.arrange, user: [] })}>
          清除手动修改
        </button>
        <span className="edit-count">
          {countText(n.omitted, n.restored)}
          {n.changed ? `，改了 ${n.changed} 个` : ''}
        </span>
      </div>
      <p className="hint edit-hint">
        {edit.diff ? '点灰色的音恢复，点黑色的音删掉。' : '点音符删掉它。'}Shift+点击：移八度、换手。
        {props.busy ? ' 正在更新谱面…' : ''}
      </p>
      {edit.diff && (
        <p className="legend">
          <span className="swatch omitted" aria-hidden="true" />
          灰色：删掉的音
          <span className="swatch changed" aria-hidden="true" />
          蓝色：改过的音（移八度、换手、延长）
        </p>
      )}
    </div>
  );
}

export function ScorePages(props: { svgs: string[] | null; busy: boolean; placeholder: ReactNode; edit?: ScoreEdit | null }) {
  const box = useRef<HTMLDivElement>(null);
  const width = useWidth(box);
  const [zoom, setZoom] = useState<Zoom>('fit');
  const [picked, setPicked] = useState<Picked | null>(null);
  const hot = useRef<number | null>(null);
  const frame = useRef(0);
  const fitPx = Math.max(320, Math.min(width - GUTTER, FIT_MAX_PX));
  const pagePx = zoom === 'fit' ? fitPx : Math.round((PAGE_PX * zoom) / 100);
  const percent = Math.round((pagePx / PAGE_PX) * 100);
  const step = (dir: 1 | -1) => {
    const next = dir > 0 ? ZOOMS.find((z) => z > percent + 1) : [...ZOOMS].reverse().find((z) => z < percent - 1);
    if (next) setZoom(next);
  };
  const n = props.svgs?.length ?? 0;
  const edit = props.svgs ? (props.edit ?? null) : null;

  const place = (id: number): Picked | null => {
    const root = box.current;
    if (!root) return null;
    const el = piecesOf(root, id)[0];
    if (!el) return null;
    const head = (el.querySelector(':scope > g.notehead') ?? el).getBoundingClientRect();
    const r = root.getBoundingClientRect();
    const right = root.scrollLeft + root.clientWidth - MENU_PX - 8;
    return { id, left: Math.max(8, Math.min(head.left - r.left + root.scrollLeft - 12, right)), top: head.bottom - r.top + root.scrollTop + 10 };
  };

  useLayoutEffect(() => {
    const root = box.current;
    if (!root) return;
    hot.current = null;
    if (!picked) return markOnly(root, 'picked', null);
    const next = place(picked.id);
    if (!next) return setPicked(null);
    markOnly(root, 'picked', picked.id);
    if (next.left !== picked.left || next.top !== picked.top) setPicked(next);
  }, [props.svgs, pagePx, picked?.id]);

  const marks = edit?.marks ?? null;
  useLayoutEffect(() => {
    if (box.current) applyMarks(box.current, marks);
  }, [props.svgs, marks]);

  const user = edit?.arrange.user;
  useLayoutEffect(() => {
    const root = box.current;
    if (!root) return;
    for (const el of root.querySelectorAll('g.note.will-omit')) {
      const id = noteIdOf(el.id);
      if (id === null || !user || omitState(user, id) !== 'omit') el.classList.remove('will-omit');
    }
  }, [props.svgs, user]);

  useEffect(() => {
    if (!picked) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setPicked(null);
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [picked]);

  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  const hover = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!edit || e.pointerType === 'touch') return;
    const { target, clientX, clientY } = e;
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      const root = box.current;
      if (!root) return;
      const id = (target as Element).closest?.('.note-menu') ? null : noteAt({ target, clientX, clientY });
      if (id === hot.current) return;
      hot.current = id;
      const restoring = id !== null && edit.diff && omittedNow(edit, id);
      markOnly(root, 'hot-omit', restoring ? null : id);
      markOnly(root, 'hot-restore', restoring ? id : null);
      root.classList.toggle('on-note', id !== null);
    });
  };

  const leave = () => {
    const root = box.current;
    cancelAnimationFrame(frame.current);
    hot.current = null;
    if (!root) return;
    markOnly(root, 'hot-omit', null);
    markOnly(root, 'hot-restore', null);
    root.classList.remove('on-note');
  };

  const click = (e: ReactMouseEvent<HTMLDivElement>) => {
    const root = box.current;
    if (!edit || !root || (e.target as Element).closest('.note-menu')) return;
    const id = noteAt(e);
    if (id === null) {
      if (picked) setPicked(null);
      return;
    }
    if (e.shiftKey) {
      setPicked(place(id));
      return;
    }
    const a = edit.arrange;
    const omitted = omittedNow(edit, id);
    if (!edit.diff && omitted) return;
    const user = omitted ? restoreNote(a.user, id, autoOmitted(edit.report, id)) : omitNote(a.user, id);
    if (!edit.marks) for (const el of piecesOf(root, id)) el.classList.add('will-omit');
    hot.current = null;
    markOnly(root, 'hot-omit', null);
    markOnly(root, 'hot-restore', null);
    if (picked?.id === id) setPicked(null);
    edit.onArrange({ ...a, user });
  };

  return (
    <div className="score">
      <div className="score-bar">
        <span className="score-count">{n ? `共 ${n} 页` : ' '}</span>
        <div className="zoom" role="group" aria-label="缩放">
          <button type="button" className="btn small" onClick={() => step(-1)} disabled={percent <= ZOOMS[0]} aria-label="缩小">
            −
          </button>
          <span className="zoom-value">{percent}%</span>
          <button type="button" className="btn small" onClick={() => step(1)} disabled={percent >= ZOOMS[ZOOMS.length - 1]} aria-label="放大">
            +
          </button>
          <button type="button" className={`btn small${zoom === 'fit' ? ' on' : ''}`} onClick={() => setZoom('fit')}>
            适合宽度
          </button>
        </div>
      </div>
      {edit && <EditBar edit={edit} busy={props.busy} />}
      <div
        ref={box}
        className={`pages${props.busy ? ' busy' : ''}${props.busy && !marks ? ' fade' : ''}${edit ? ' editable' : ''}${edit?.diff ? ' diff' : ''}`}
        onPointerMove={edit ? hover : undefined}
        onPointerLeave={edit ? leave : undefined}
        // shift+click would select text across the page
        onMouseDown={edit ? (e) => e.shiftKey && e.preventDefault() : undefined}
        onClick={edit ? click : undefined}
      >
        {props.busy && <div className="busy-bar" aria-hidden="true" />}
        {props.svgs
          ? props.svgs.map((svg, i) => (
              <figure key={i} className="page-wrap" style={{ width: `${pagePx}px` }}>
                {/* our own Verovio SVG, text in it is XML-escaped */}
                <div className="page" dangerouslySetInnerHTML={{ __html: svg }} />
                <figcaption>
                  第 {i + 1} / {n} 页
                </figcaption>
              </figure>
            ))
          : props.placeholder}
        {edit && picked && <NoteMenu picked={picked} edit={edit} onClose={() => setPicked(null)} />}
      </div>
    </div>
  );
}
