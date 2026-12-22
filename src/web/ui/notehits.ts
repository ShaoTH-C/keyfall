// heads are about 9 px wide and hollow ones miss a DOM hit, so nearest wins
import { noteIdOf } from './arrange.ts';
import type { Marks } from './arrange.ts';

export interface Head {
  id: number;
  el: Element;
  // in page widths
  x: number;
  y: number;
}

export interface PageIndex {
  heads: Head[];
  byId: Map<number, Element[]>;
}

export const HIT_RADIUS = 0.011;

const indexes = new WeakMap<Element, PageIndex>();

export function pageIndex(page: Element): PageIndex | null {
  const svg = page.querySelector('svg');
  if (!svg) return null;
  const known = indexes.get(svg);
  if (known) return known;
  const box = page.getBoundingClientRect();
  if (!box.width) return null;
  const heads: Head[] = [];
  const byId = new Map<number, Element[]>();
  for (const g of svg.querySelectorAll('g.note')) {
    const id = noteIdOf(g.id);
    if (id === null) continue;
    const list = byId.get(id);
    if (list) list.push(g);
    else byId.set(id, [g]);
    const r = (g.querySelector(':scope > g.notehead') ?? g).getBoundingClientRect();
    if (!r.width && !r.height) continue;
    heads.push({ id, el: g, x: (r.left + r.width / 2 - box.left) / box.width, y: (r.top + r.height / 2 - box.top) / box.width });
  }
  const idx = { heads, byId };
  indexes.set(svg, idx);
  return idx;
}

export function nearestHead(idx: PageIndex, x: number, y: number, radius = HIT_RADIUS): Head | null {
  let best: Head | null = null;
  let bd = radius * radius;
  for (const h of idx.heads) {
    const dx = h.x - x;
    const dy = h.y - y;
    const d = dx * dx + dy * dy;
    if (d < bd) {
      bd = d;
      best = h;
    }
  }
  return best;
}

export function noteAt(e: { target: EventTarget | null; clientX: number; clientY: number }): number | null {
  const t = e.target as Element | null;
  const page = t?.closest?.('.page');
  if (!page) return null;
  const direct = t?.closest?.('g.note');
  if (direct) {
    const id = noteIdOf(direct.id);
    if (id !== null) return id;
  }
  const idx = pageIndex(page);
  if (!idx) return null;
  const box = page.getBoundingClientRect();
  return nearestHead(idx, (e.clientX - box.left) / box.width, (e.clientY - box.top) / box.width)?.id ?? null;
}

export function piecesOf(root: Element, id: number): Element[] {
  const out: Element[] = [];
  for (const page of root.querySelectorAll('.page')) {
    const idx = pageIndex(page);
    const list = idx?.byId.get(id);
    if (list) out.push(...list);
  }
  return out;
}

export function applyMarks(root: Element, marks: Marks | null): void {
  for (const g of root.querySelectorAll('.page g.note')) {
    const id = noteIdOf(g.id);
    g.classList.toggle('omit', !!marks && id !== null && marks.omitted.has(id));
    g.classList.toggle('changed', !!marks && id !== null && marks.changed.has(id));
  }
  for (const group of root.querySelectorAll('.page g.chord, .page g.beam')) {
    const notes = group.querySelectorAll('g.note');
    let all = !!marks && notes.length > 0;
    for (let i = 0; all && i < notes.length; i++) all = notes[i].classList.contains('omit');
    group.classList.toggle('omit', all);
  }
}

export function markOnly(root: Element, cls: string, id: number | null): void {
  for (const el of root.querySelectorAll(`g.note.${cls}`)) el.classList.remove(cls);
  if (id !== null) for (const el of piecesOf(root, id)) el.classList.add(cls);
}

export function markAll(root: Element, cls: string, ids: ReadonlySet<number> | null): void {
  for (const g of root.querySelectorAll('.page g.note')) {
    const id = noteIdOf(g.id);
    g.classList.toggle(cls, !!ids && id !== null && ids.has(id));
  }
}
