import type { PianoKey, PianoLayout } from './keyboard.ts';
import { BLACK_LENGTH, keyAt, noteName } from './keyboard.ts';
import type { BarLine, PlayNote, Timeline } from './timeline.ts';
import { visibleRange } from './timeline.ts';

export interface Palette {
  bg: string;
  lane: string;
  grid: string;
  bar: string;
  barText: string;
  keyWhite: string;
  keyBlack: string;
  keyLine: string;
  keyText: string;
  felt: string;
  rh: string;
  rhDark: string;
  lh: string;
  lhDark: string;
  ghost: string;
  edge: string;
}

export interface Frame {
  width: number;
  height: number;
  lookAhead: number;
}

const FELT = 3;
const GAP = 2;
const FONT = '11px "Segoe UI", "Microsoft YaHei UI", system-ui, sans-serif';

export function keyboardHeight(layout: PianoLayout, height: number): number {
  return Math.round(Math.min(110, Math.max(48, layout.whiteWidth * 4.6, height * 0.16)));
}

export function noteY(s: number, t: number, rollH: number, lookAhead: number): number {
  return rollH - ((s - t) / lookAhead) * rollH;
}

export function darken(color: string, f: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(color.trim());
  if (!m) return color;
  const n = parseInt(m[1], 16);
  const c = (s: number) => Math.round(((n >> s) & 255) * (1 - f));
  return `rgb(${c(16)}, ${c(8)}, ${c(0)})`;
}

function firstBarFrom(bars: BarLine[], t: number): number {
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].sec < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function bar(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') ctx.roundRect(x, y, w, h, Math.max(0, Math.min(r, w / 2, h / 2)));
  else ctx.rect(x, y, w, h);
}

function laneX(k: PianoKey): [number, number] {
  const inset = k.black ? 0.5 : Math.max(1, k.w * 0.06);
  return [k.x + inset, k.w - 2 * inset];
}

export function litKeys(tl: Timeline, t: number): Map<number, 1 | 2> {
  const lit = new Map<number, 1 | 2>();
  const [i0, i1] = visibleRange(tl.notes, tl.longest, t, t + 1e-6);
  for (let i = i0; i < i1; i++) {
    const n = tl.notes[i];
    if (n.start <= t && t < n.end) lit.set(n.pitch, n.staff);
  }
  return lit;
}

export function drawWaterfall(ctx: CanvasRenderingContext2D, tl: Timeline, t: number, layout: PianoLayout, pal: Palette, f: Frame): void {
  const { width, height, lookAhead } = f;
  const kbH = keyboardHeight(layout, height);
  const rollH = Math.max(1, height - kbH - FELT);
  const y = (s: number) => noteY(s, t, rollH, lookAhead);

  ctx.fillStyle = pal.bg;
  ctx.fillRect(0, 0, width, rollH);
  ctx.fillStyle = pal.lane;
  for (const k of layout.blacks) ctx.fillRect(k.x, 0, k.w, rollH);
  ctx.fillStyle = pal.grid;
  for (const k of layout.whites) if (k.midi % 12 === 0 && k.x > 0) ctx.fillRect(Math.round(k.x), 0, 1, rollH);

  ctx.font = FONT;
  ctx.textBaseline = 'bottom';
  ctx.textAlign = 'left';
  const t1 = t + lookAhead;
  for (let i = firstBarFrom(tl.bars, t); i < tl.bars.length && tl.bars[i].sec <= t1; i++) {
    const b = tl.bars[i];
    const yy = Math.round(y(b.sec));
    ctx.fillStyle = pal.bar;
    ctx.fillRect(0, yy, width, 1);
    if (b.number > 0 && yy > 14) {
      ctx.fillStyle = pal.barText;
      ctx.fillText(String(b.number), 4, yy - 2);
    }
  }

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, width, rollH);
  ctx.clip();
  const r = Math.min(4, layout.whiteWidth * 0.25);
  const draw = (n: PlayNote, ghost: boolean, black: boolean) => {
    const k = keyAt(layout, n.pitch);
    if (!k || k.black !== black) return;
    const top = y(n.end) + GAP;
    const bottom = y(n.start);
    if (bottom < 0 || top > rollH) return;
    const h = Math.max(3, bottom - top);
    const [x, w] = laneX(k);
    bar(ctx, x, bottom - h, w, h, r);
    if (ghost) {
      ctx.globalAlpha = 0.28;
      ctx.fillStyle = pal.ghost;
      ctx.fill();
      ctx.globalAlpha = 0.75;
      ctx.strokeStyle = pal.ghost;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.globalAlpha = 1;
      return;
    }
    ctx.fillStyle = n.staff === 2 ? (black ? pal.lhDark : pal.lh) : black ? pal.rhDark : pal.rh;
    ctx.fill();
    ctx.strokeStyle = pal.edge;
    ctx.lineWidth = 1;
    ctx.stroke();
  };
  for (const black of [false, true]) {
    const [g0, g1] = visibleRange(tl.ghosts, tl.longest, t, t1);
    for (let i = g0; i < g1; i++) if (tl.ghosts[i].end > t) draw(tl.ghosts[i], true, black);
    const [i0, i1] = visibleRange(tl.notes, tl.longest, t, t1);
    for (let i = i0; i < i1; i++) if (tl.notes[i].end > t) draw(tl.notes[i], false, black);
  }
  ctx.restore();

  ctx.fillStyle = pal.felt;
  ctx.fillRect(0, rollH, width, FELT);
  const top = rollH + FELT;
  const lit = litKeys(tl, t);
  const color = (k: PianoKey) => {
    const s = lit.get(k.midi);
    if (!s) return null;
    return s === 2 ? (k.black ? pal.lhDark : pal.lh) : k.black ? pal.rhDark : pal.rh;
  };
  for (const k of layout.whites) {
    ctx.fillStyle = color(k) ?? pal.keyWhite;
    ctx.fillRect(k.x, top, k.w, kbH);
    ctx.fillStyle = pal.keyLine;
    if (k.x > 0) ctx.fillRect(Math.round(k.x), top, 1, kbH);
  }
  if (layout.whiteWidth >= 15) {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillStyle = pal.keyText;
    for (const k of layout.whites) if (k.midi % 12 === 0 && !lit.has(k.midi)) ctx.fillText(noteName(k.midi), k.x + k.w / 2, top + kbH - 4);
  }
  const bh = Math.round(kbH * BLACK_LENGTH);
  for (const k of layout.blacks) {
    ctx.fillStyle = color(k) ?? pal.keyBlack;
    ctx.fillRect(k.x, top, k.w, bh);
  }
  ctx.fillStyle = pal.keyLine;
  ctx.fillRect(0, height - 1, width, 1);
}
