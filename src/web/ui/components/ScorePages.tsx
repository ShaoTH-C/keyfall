import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import type { ArrangementReport } from '../../../core/contracts.ts';
import { autoOmitted, noteIdOf, octaveOf, omitNote, omitState, restoreNote, shiftOctave, switchHand } from '../arrange.ts';
import type { ArrangeUi, Marks } from '../arrange.ts';
import { useWidth } from '../hooks.ts';
import { applyMarks, markAll, markOnly, noteAt, piecesOf } from '../notehits.ts';
import { measureAnchors, sameIds, xAt } from '../playhead.ts';
import type { Anchor, HeadTime } from '../playhead.ts';
import type { PlayLink, PlayPosition } from '../playlink.ts';
import { Seg } from './controls.tsx';
import { tr } from '../../../core/lang.ts';

const ZOOMS = [50, 67, 80, 100, 125, 150, 200];
// A4 width at 96 dpi
const PAGE_PX = 794;
const FIT_MAX_PX = 1100;
// .note-menu in app.css
const MENU_PX = 220;
const TIP_DELAY_MS = 400;

export type Zoom = number | 'fit';

export type ScoreView = 'simple' | 'diff' | 'original';

const VIEWS: { value: ScoreView; label: string; title?: string }[] = [
  { value: 'simple', label: tr('简化版', 'Simplified') },
  { value: 'diff', label: tr('对比', 'Compare'), title: tr('原版上标出改动：灰色是删掉的音，蓝色是改过的音', 'The original with the changes marked: grey notes are out, blue ones changed') },
  { value: 'original', label: tr('原版', 'Original') },
];

export interface ScoreEdit {
  diff: boolean;
  marks: Marks | null;
  arrange: ArrangeUi;
  report: ArrangementReport | undefined;
  noteInfo(id: number): { label: string; staff: 1 | 2 } | null;
  onArrange(a: ArrangeUi): void;
}

export interface EditHistory {
  canUndo: boolean;
  canRedo: boolean;
  onUndo(): void;
  onRedo(): void;
}

interface Picked {
  id: number;
  left: number;
  top: number;
}

interface Tip {
  x: number;
  y: number;
  text: string;
}

function omittedNow(edit: ScoreEdit, id: number): boolean {
  if (edit.marks) return edit.marks.omitted.has(id);
  const s = omitState(edit.arrange.user, id);
  if (s) return s === 'omit';
  return !!edit.report?.omitted.includes(id);
}

function NoteMenu(props: { picked: Picked; edit: ScoreEdit }) {
  const { picked, edit } = props;
  const { id } = picked;
  const a = edit.arrange;
  const info = edit.noteInfo(id);
  const omitted = omittedNow(edit, id);
  const octave = octaveOf(a.user, id);
  const apply = (user: ArrangeUi['user']) => edit.onArrange({ ...a, user });
  return (
    <div className="menu note-menu" style={{ left: picked.left, top: picked.top }} role="menu" aria-label={tr('改这个音', 'Change this note')}>
      <div className="note-menu-label">{info ? `${info.label} · ${info.staff === 1 ? tr('右手', 'right hand') : tr('左手', 'left hand')}` : tr('这个音', 'This note')}</div>
      <button type="button" role="menuitem" className="menu-item" disabled={omitted || octave >= 12} onClick={() => apply(shiftOctave(a.user, id, 1))}>
        <b>{tr('升八度', 'Octave up')}</b>
      </button>
      <button type="button" role="menuitem" className="menu-item" disabled={omitted || octave <= -12} onClick={() => apply(shiftOctave(a.user, id, -1))}>
        <b>{tr('降八度', 'Octave down')}</b>
      </button>
      <button type="button" role="menuitem" className="menu-item" disabled={omitted || !info} onClick={() => info && apply(switchHand(a.user, id, info.staff))}>
        <b>{tr('换手', 'Other hand')}</b>
      </button>
      {omitted ? (
        <button type="button" role="menuitem" className="menu-item" onClick={() => apply(restoreNote(a.user, id, autoOmitted(edit.report, id)))}>
          <b>{tr('恢复', 'Put back')}</b>
        </button>
      ) : (
        <button type="button" role="menuitem" className="menu-item" onClick={() => apply(omitNote(a.user, id))}>
          <b>{tr('删掉', 'Remove')}</b>
        </button>
      )}
    </div>
  );
}

export function ScorePages(props: {
  svgs: string[] | null;
  busy: boolean;
  placeholder: ReactNode;
  edit?: ScoreEdit | null;
  history?: EditHistory | null;
  view?: { value: ScoreView; onChange: (v: ScoreView) => void } | null;
  highlight?: ReadonlySet<number> | null;
  link?: PlayLink | null;
}) {
  const box = useRef<HTMLDivElement>(null);
  const barMark = useRef<HTMLDivElement>(null);
  const playhead = useRef<HTMLDivElement>(null);
  const measures = useRef<Element[]>([]);
  const shownBar = useRef(-1);
  const width = useWidth(box);
  const [zoom, setZoom] = useState<Zoom>('fit');
  const [picked, setPicked] = useState<Picked | null>(null);
  const [tip, setTip] = useState<Tip | null>(null);
  const hot = useRef<number | null>(null);
  const frame = useRef(0);
  const tipTimer = useRef(0);
  const showTip = (t: Tip | null) => {
    clearTimeout(tipTimer.current);
    setTip(null);
    if (t) tipTimer.current = window.setTimeout(() => setTip(t), TIP_DELAY_MS);
  };
  const fitPx = Math.max(320, Math.min(width, FIT_MAX_PX));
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
    showTip(null);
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

  const highlight = props.highlight ?? null;
  useLayoutEffect(() => {
    if (box.current) markAll(box.current, 'lit', highlight);
  }, [props.svgs, highlight]);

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

  useEffect(
    () => () => {
      cancelAnimationFrame(frame.current);
      clearTimeout(tipTimer.current);
    },
    [],
  );

  // the n-th engraved measure is the player's n-th bar
  useLayoutEffect(() => {
    measures.current = box.current ? [...box.current.querySelectorAll('.page g.measure')] : [];
    shownBar.current = -1;
  }, [props.svgs]);

  const link = props.link ?? null;
  useEffect(() => {
    if (!link) return;
    const anchors = new Map<number, Anchor[]>();
    let anchorsFor = -1;
    let sounding: number[] = [];
    const anchorsOf = (i: number, el: Element, c: DOMRect, root: HTMLDivElement): Anchor[] => {
      if (anchorsFor !== link.timelineVersion) {
        anchors.clear();
        anchorsFor = link.timelineVersion;
      }
      const known = anchors.get(i);
      if (known) return known;
      const tl = link.timeline;
      const bar = tl?.bars[i];
      const r = el.getBoundingClientRect();
      const dx = root.scrollLeft - c.left;
      const heads: HeadTime[] = [];
      let left = r.right;
      for (const g of el.querySelectorAll('g.note, g.rest')) {
        const hr = (g.querySelector(':scope > g.notehead') ?? g).getBoundingClientRect();
        if (!hr.width) continue;
        left = Math.min(left, hr.left);
        const id = g.classList.contains('note') ? noteIdOf(g.id) : null;
        const t = id === null ? undefined : tl?.onset.get(id);
        if (t !== undefined) heads.push({ t, x: hr.left + dx });
      }
      const a = bar ? measureAnchors(bar.start, bar.end, left + dx, r.right + dx, heads) : [{ t: 0, x: left + dx }];
      anchors.set(i, a);
      return a;
    };
    const light = (ids: number[]) => {
      if (sameIds(ids, sounding)) return;
      const root = box.current;
      if (root) {
        for (const id of sounding) for (const el of piecesOf(root, id)) el.classList.remove('sounding');
        for (const id of ids) for (const el of piecesOf(root, id)) el.classList.add('sounding');
      }
      sounding = ids;
    };
    const markBar = (p: PlayPosition | null) => {
      const root = box.current;
      const m = barMark.current;
      const h = playhead.current;
      if (!root || !m || !h) return;
      const el = p ? measures.current[p.bar] : undefined;
      m.hidden = h.hidden = !p || !el;
      if (!p || !el) {
        shownBar.current = -1;
        light([]);
        return;
      }
      const r = el.getBoundingClientRect();
      const c = root.getBoundingClientRect();
      const left = r.left - c.left + root.scrollLeft;
      const top = r.top - c.top + root.scrollTop;
      Object.assign(m.style, { left: `${left}px`, top: `${top}px`, width: `${r.width}px`, height: `${r.height}px` });
      const x = xAt(anchorsOf(p.bar, el, c, root), p.t);
      Object.assign(h.style, { left: `${(Number.isFinite(x) ? x : left) - 1}px`, top: `${top}px`, height: `${r.height}px` });
      light(p.sounding);
      if (p.playing && p.bar !== shownBar.current) {
        const above = root.parentElement?.querySelector('.score-toolbar')?.getBoundingClientRect().bottom ?? 0;
        const dock = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--dock')) || 0;
        if (r.top < above || r.bottom > innerHeight - dock) el.scrollIntoView({ block: 'center' });
      }
      shownBar.current = p.bar;
    };
    const off = link.subscribe(markBar);
    return () => {
      off();
      light([]);
    };
  }, [link, props.svgs, pagePx]);

  const seekAt = (x: number, y: number): void => {
    if (!link?.seekBar) return;
    const i = measures.current.findIndex((el) => {
      const r = el.getBoundingClientRect();
      return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
    });
    if (i >= 0) link.seekBar(i);
  };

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
      const el = id === null ? null : piecesOf(root, id)[0];
      if (!el) return showTip(null);
      const head = (el.querySelector(':scope > g.notehead') ?? el).getBoundingClientRect();
      const r = root.getBoundingClientRect();
      if (!edit.diff && omittedNow(edit, id as number)) return showTip(null);
      const text = restoring ? tr('点一下恢复 · 右键更多', 'Click to put it back · right-click for more') : edit.diff ? tr('点一下删掉 · 右键更多', 'Click to remove · right-click for more') : tr('点一下删掉（可撤销）· 右键更多', 'Click to remove (you can undo) · right-click for more');
      showTip({ x: head.left + head.width / 2 - r.left + root.scrollLeft, y: head.top - r.top + root.scrollTop - 6, text });
    });
  };

  const contextMenu = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (!edit || (e.target as Element).closest('.note-menu')) return;
    const id = noteAt(e);
    if (id === null) return;
    e.preventDefault();
    setPicked(place(id));
  };

  const leave = () => {
    const root = box.current;
    cancelAnimationFrame(frame.current);
    hot.current = null;
    showTip(null);
    if (!root) return;
    markOnly(root, 'hot-omit', null);
    markOnly(root, 'hot-restore', null);
    root.classList.remove('on-note');
  };

  const click = (e: ReactMouseEvent<HTMLDivElement>) => {
    const root = box.current;
    if (!root || (e.target as Element).closest('.note-menu')) return;
    const id = edit ? noteAt(e) : null;
    if (!edit || id === null) {
      if (picked) setPicked(null);
      else seekAt(e.clientX, e.clientY);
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
    showTip(null);
    markOnly(root, 'hot-omit', null);
    markOnly(root, 'hot-restore', null);
    if (picked?.id === id) setPicked(null);
    edit.onArrange({ ...a, user });
  };

  return (
    <>
      <div className="score-toolbar">
        {props.busy && <div className="busy-line" aria-hidden="true" />}
        <div className="score-toolbar-left">
          <span>{n ? tr(`共 ${n} 页`, `${n} page${n > 1 ? 's' : ''}`) : ' '}</span>
          {props.view && <Seg label={tr('谱面', 'Score view')} value={props.view.value} options={VIEWS} onChange={props.view.onChange} />}
          {props.history && (
            <>
              <button type="button" className="btn ghost icon" disabled={!edit || !props.history.canUndo} onClick={props.history.onUndo} aria-label={tr('撤销', 'Undo')} title={tr('撤销（Ctrl+Z）', 'Undo (Ctrl+Z)')}>
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M3.5 6.5h6a3 3 0 0 1 0 6H7M6 3.5l-3 3 3 3" />
                </svg>
              </button>
              <button type="button" className="btn ghost icon" disabled={!edit || !props.history.canRedo} onClick={props.history.onRedo} aria-label={tr('重做', 'Redo')} title={tr('重做（Ctrl+Shift+Z）', 'Redo (Ctrl+Shift+Z)')}>
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M12.5 6.5h-6a3 3 0 0 0 0 6H9M10 3.5l3 3-3 3" />
                </svg>
              </button>
            </>
          )}
        </div>
        <div className="zoom" role="group" aria-label={tr('缩放', 'Zoom')}>
          <button type="button" className="btn ghost icon" onClick={() => step(-1)} disabled={percent <= ZOOMS[0]} aria-label={tr('缩小', 'Zoom out')} title={tr('缩小', 'Zoom out')}>
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M3.5 8h9" />
            </svg>
          </button>
          <span className="zoom-value">{percent}%</span>
          <button type="button" className="btn ghost icon" onClick={() => step(1)} disabled={percent >= ZOOMS[ZOOMS.length - 1]} aria-label={tr('放大', 'Zoom in')} title={tr('放大', 'Zoom in')}>
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M3.5 8h9M8 3.5v9" />
            </svg>
          </button>
          <button type="button" className={`btn ghost small${zoom === 'fit' ? ' on' : ''}`} aria-pressed={zoom === 'fit'} onClick={() => setZoom('fit')}>
            {tr('适合宽度', 'Fit width')}
          </button>
        </div>
      </div>
      <div
        ref={box}
        className={`pages${props.busy ? ' busy' : ''}${edit ? ' editable' : ''}${edit?.diff ? ' diff' : ''}`}
        onPointerMove={edit ? hover : undefined}
        onPointerLeave={edit ? leave : undefined}
        // shift+click would select text across the page
        onMouseDown={edit ? (e) => e.shiftKey && e.preventDefault() : undefined}
        onClick={edit || link ? click : undefined}
        onContextMenu={edit ? contextMenu : undefined}
      >
        <div ref={barMark} className="bar-mark" hidden />
        <div ref={playhead} className="playhead" hidden />
        {props.svgs
          ? props.svgs.map((svg, i) => (
              <figure key={i} className="page-wrap" style={{ width: `${pagePx}px` }}>
                {/* our own Verovio SVG, text in it is XML-escaped */}
                <div className="page" dangerouslySetInnerHTML={{ __html: svg }} />
                <figcaption>
                  {tr(`第 ${i + 1} / ${n} 页`, `Page ${i + 1} of ${n}`)}
                </figcaption>
              </figure>
            ))
          : props.placeholder}
        {edit && picked && <NoteMenu picked={picked} edit={edit} />}
        {tip && !picked && (
          <div className="tip" style={{ left: tip.x, top: tip.y }} role="tooltip">
            {tip.text}
          </div>
        )}
      </div>
    </>
  );
}
