import { useEffect, useRef } from 'react';
import type { Calibration, LiveState } from '../../../core/contracts.ts';
import { cssVar, useThemeVersion, useWidth } from '../hooks.ts';
import { litColor } from '../overlay.ts';

const MAX_ROLL_H = 132;
const STRIP_H = 34;
const GAP = 4;
const PX_PER_S = 20;
const KEEP_S = MAX_ROLL_H / PX_PER_S + 1;
const MAX_ROW_S = 0.5;
const STATE_MS = 100;

export interface TrailRow {
  t: number;
  lit: Uint8Array;
}

export class LiveTrail {
  rows: TrailRow[] = [];
  version = 0;
  private wall = NaN;
  private rate = 1;
  private gapMs = 100;
  private shown = NaN;

  push(t: number, lit: Uint8Array, wall: number): void {
    let prev: TrailRow | undefined = this.rows[this.rows.length - 1];
    if (prev && (t < prev.t || lit.length !== prev.lit.length)) {
      this.reset();
      prev = undefined;
    }
    const dw = wall - this.wall;
    if (prev && dw > 0) {
      // after a stall two states can arrive 1 ms apart
      const k = 0.5 * Math.min(1, dw / STATE_MS);
      this.rate = (1 - k) * this.rate + k * Math.min(50, Math.max(0, (t - prev.t) / (dw / 1000)));
      this.gapMs = 0.75 * this.gapMs + 0.25 * Math.min(1000, Math.max(20, dw));
    }
    if (prev && t === prev.t) this.rows[this.rows.length - 1] = { t, lit };
    else this.rows.push({ t, lit });
    this.wall = wall;
    while (this.rows.length > 1 && this.rows[0].t < t - KEEP_S) this.rows.shift();
    this.version++;
  }

  at(wall: number): number {
    const last = this.rows[this.rows.length - 1];
    if (!last) return NaN;
    const ahead = (Math.min(Math.max(0, wall - this.wall), 1.5 * this.gapMs) / 1000) * this.rate;
    const t = last.t + ahead;
    if (!(this.shown >= t)) this.shown = t;
    return this.shown;
  }

  reset(): void {
    this.rows = [];
    this.wall = NaN;
    this.rate = 1;
    this.gapMs = 100;
    this.shown = NaN;
    this.version++;
  }
}

export interface LitRun {
  t0: number;
  t1: number;
  v: number;
}

export function litRuns(rows: TrailRow[], key: number, d: number): LitRun[] {
  const end = (r: number) => Math.min(r + 1 < rows.length ? rows[r + 1].t : d, rows[r].t + MAX_ROW_S);
  const out: LitRun[] = [];
  let r = 0;
  while (r < rows.length) {
    const v = rows[r].lit[key];
    if (!v) {
      r++;
      continue;
    }
    const t0 = rows[r].t;
    let t1 = end(r);
    while (r + 1 < rows.length && rows[r + 1].lit[key] === v && t1 === rows[r + 1].t) t1 = end(++r);
    r++;
    if (t1 > t0) out.push({ t0, t1, v });
  }
  return out;
}

interface Palette {
  bg: string;
  lane: string;
  grid: string;
  black: string;
  white: string;
  line: string;
}

function palette(el: Element): Palette {
  return {
    bg: cssVar(el, '--roll-bg'),
    lane: cssVar(el, '--roll-lane'),
    grid: cssVar(el, '--roll-grid'),
    black: cssVar(el, '--key-black'),
    white: cssVar(el, '--key-white'),
    line: cssVar(el, '--key-line'),
  };
}

function paint(ctx: CanvasRenderingContext2D, width: number, rollH: number, cal: Calibration | null, rows: TrailRow[], d: number, lit: Uint8Array | null, p: Palette, clustered: boolean): void {
  ctx.fillStyle = p.bg;
  ctx.fillRect(0, 0, width, rollH);
  ctx.clearRect(0, rollH, width, GAP + STRIP_H);
  if (!cal) return;
  const kb = cal.keyboard;
  const xs = (x: number) => ((x - kb.x) / kb.w) * width;
  const color = (v: number) => litColor(v, clustered);

  ctx.fillStyle = p.lane;
  for (const k of cal.keys) if (k.black) ctx.fillRect(xs(k.x0), 0, xs(k.x1) - xs(k.x0), rollH);
  ctx.fillStyle = p.grid;
  for (const k of cal.keys) if (k.midi % 12 === 0) ctx.fillRect(Math.round(xs(k.x0)), 0, 1, rollH);

  if (rows.length) {
    for (const pass of [false, true]) {
      for (let i = 0; i < cal.keys.length; i++) {
        const k = cal.keys[i];
        if (k.black !== pass) continue;
        const x0 = xs(k.x0) + (pass ? 0 : 1);
        const w = Math.max(1, xs(k.x1) - x0 - (pass ? 0 : 1));
        for (const run of litRuns(rows, i, d)) {
          const bottom = rollH - (d - run.t1) * PX_PER_S;
          if (bottom <= 0) continue;
          const top = rollH - (d - run.t0) * PX_PER_S;
          ctx.fillStyle = color(run.v);
          ctx.fillRect(x0, top, w, bottom - top);
        }
      }
    }
  }

  const top = rollH + GAP;
  for (let i = 0; i < cal.keys.length; i++) {
    const k = cal.keys[i];
    if (k.black) continue;
    ctx.fillStyle = lit?.[i] ? color(lit[i]) : p.white;
    ctx.fillRect(xs(k.x0), top, xs(k.x1) - xs(k.x0), STRIP_H);
    ctx.fillStyle = p.line;
    ctx.fillRect(Math.round(xs(k.x0)), top, 1, STRIP_H);
  }
  for (let i = 0; i < cal.keys.length; i++) {
    const k = cal.keys[i];
    if (!k.black) continue;
    ctx.fillStyle = lit?.[i] ? color(lit[i]) : p.black;
    ctx.fillRect(xs(k.x0), top, xs(k.x1) - xs(k.x0), Math.round(STRIP_H * 0.62));
  }
  ctx.strokeStyle = p.line;
  ctx.strokeRect(0.5, top + 0.5, width - 1, STRIP_H - 1);
}

export function LiveRoll(props: { calibration: Calibration | null; live: LiveState | null; clustered: boolean; height: number }) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const trail = useRef(new LiveTrail());
  const pushed = useRef<LiveState | null>(null);
  const lit = useRef<Uint8Array | null>(null);
  const width = useWidth(box);
  const theme = useThemeVersion();
  const { calibration: cal, live, clustered } = props;
  const rollH = Math.min(MAX_ROLL_H, props.height - 2 - GAP - STRIP_H);

  useEffect(() => {
    const fits = !!live && !!cal && live.lit.length === cal.keys.length;
    lit.current = fits && live ? live.lit : null;
    if (fits && live && live !== pushed.current) {
      pushed.current = live;
      trail.current.push(live.videoTime, live.lit, performance.now());
    } else {
      trail.current.version++;
    }
  }, [live, cal]);

  useEffect(() => {
    const c = canvas.current;
    if (!c || !width) return;
    const dpr = devicePixelRatio || 1;
    c.width = Math.round(width * dpr);
    c.height = Math.round((rollH + GAP + STRIP_H) * dpr);
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const p = palette(c);
    let id = 0;
    let shownT = NaN;
    let shownVersion = -1;
    const frame = () => {
      id = requestAnimationFrame(frame);
      const tr = trail.current;
      const t = tr.at(performance.now());
      if (tr.version === shownVersion && (t === shownT || (Number.isNaN(t) && Number.isNaN(shownT)))) return;
      shownT = t;
      shownVersion = tr.version;
      paint(ctx, width, rollH, cal, tr.rows, t, lit.current, p, clustered);
    };
    frame();
    return () => cancelAnimationFrame(id);
  }, [width, rollH, cal, theme, clustered]);

  return (
    <div ref={box} className="roll">
      <canvas ref={canvas} style={{ width: `${width}px`, height: `${rollH + GAP + STRIP_H}px` }} aria-label="实时检测到的琴键" role="img" />
    </div>
  );
}
