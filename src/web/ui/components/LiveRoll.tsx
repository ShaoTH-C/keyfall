import { useEffect, useRef } from 'react';
import type { Calibration, KeyGeom, LiveNote, LiveState } from '../../../core/contracts.ts';
import { midiName } from '../../../core/vision/keyboard.ts';
import { cssVar } from '../hooks.ts';
import { chip, drawGuide, HIT } from '../overlay.ts';
import type { StripGeometry } from './PreviewCanvas.tsx';
import { tr } from '../../../core/lang.ts';

const MAX_ROW_S = 0.5;
const STATE_MS = 100;
// source px per second
const FALLBACK_SPEED = 400;
const KEEP_S = 12;
export const TRAIL_LABEL = tr('识别出的音和上面同速下落：绿是右手，蓝是左手，灰是亮过的键。对不上就是漏了', 'What was read, falling at the speed of the video: green is the right hand, blue the left, grey a key that lit up. Where the two differ, a note was missed');
const BG = '#0b0d10';
const LANE = 'rgba(255, 255, 255, 0.05)';
const GRID = 'rgba(255, 255, 255, 0.12)';
const LIT = 'rgba(255, 255, 255, 0.3)';
const NO_HAND = '#e8e6e3';

export interface TrailRow {
  t: number;
  lit: Uint8Array;
}

export interface LiveNotes {
  notes: LiveNote[];
  t: number;
}

export class LiveTrail {
  rows: TrailRow[] = [];
  version = 0;
  private readonly keep: number;
  private wall = NaN;
  private rate = 1;
  private gapMs = 100;
  private shown = NaN;

  constructor(keep = KEEP_S) {
    this.keep = keep;
  }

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
    while (this.rows.length > 1 && this.rows[0].t < t - this.keep) this.rows.shift();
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

// one rect per span, rows drawn one by one leave seams inside held notes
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

export function runSpan(run: { t0: number; t1: number; v?: number }, d: number, pps: number): { top: number; bottom: number } {
  return { top: (d - run.t1) * pps, bottom: (d - run.t0) * pps };
}

export function laneX(k: KeyGeom, vx: number, scale: number): { x0: number; x1: number } {
  return { x0: (k.x0 - vx) * scale, x1: (k.x1 - vx) * scale };
}

export function keyAt(cal: Calibration, x: number, vx: number, scale: number): KeyGeom | null {
  let white: KeyGeom | null = null;
  for (const k of cal.keys) {
    const l = laneX(k, vx, scale);
    if (x < l.x0 || x >= l.x1) continue;
    if (k.black) return k;
    white = k;
  }
  return white;
}

export function handColor(hand: LiveNote['hand'], c: { rh: string; lh: string }): string {
  return hand === 'R' ? c.rh : hand === 'L' ? c.lh : NO_HAND;
}

interface Colors {
  rh: string;
  lh: string;
}

function paint(ctx: CanvasRenderingContext2D, g: StripGeometry, cal: Calibration, rows: TrailRow[], d: number, pps: number, notes: LiveNotes | null, colors: Colors): void {
  const { width, height, scale, vx } = g;
  ctx.fillStyle = BG;
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = LANE;
  for (const k of cal.keys) {
    if (!k.black) continue;
    const l = laneX(k, vx, scale);
    ctx.fillRect(l.x0, 0, l.x1 - l.x0, height);
  }
  ctx.fillStyle = GRID;
  for (const k of cal.keys) if (k.midi % 12 === 0) ctx.fillRect(Math.round(laneX(k, vx, scale).x0), 0, 1, height);

  const lane = (k: KeyGeom): { x0: number; w: number } => {
    const l = laneX(k, vx, scale);
    const x0 = l.x0 + (k.black ? 0 : 1);
    return { x0, w: Math.max(1, l.x1 - x0 - (k.black ? 0 : 1)) };
  };
  if (rows.length && Number.isFinite(d)) {
    ctx.fillStyle = LIT;
    for (const pass of [false, true]) {
      for (let i = 0; i < cal.keys.length; i++) {
        const k = cal.keys[i];
        if (k.black !== pass) continue;
        const { x0, w } = lane(k);
        for (const run of litRuns(rows, i, d)) {
          const s = runSpan(run, d, pps);
          if (s.top >= height) continue;
          ctx.fillRect(x0, s.top, w, Math.min(s.bottom, height) - s.top);
        }
      }
    }
  }
  if (notes && Number.isFinite(d)) {
    for (const pass of [false, true]) {
      for (const n of notes.notes) {
        const k = cal.keys[n.key];
        if (!k || k.black !== pass) continue;
        const s = runSpan({ t0: n.onset, t1: n.offset }, d, pps);
        if (s.top >= height || s.bottom <= 0) continue;
        const { x0, w } = lane(k);
        ctx.globalAlpha = 0.6 + 0.4 * n.confidence;
        ctx.fillStyle = handColor(n.hand, colors);
        ctx.fillRect(x0, Math.max(0, s.top), w, Math.min(s.bottom, height) - Math.max(0, s.top));
      }
    }
    ctx.globalAlpha = 1;
  }

  ctx.fillStyle = HIT;
  ctx.fillRect((cal.keyboard.x - vx) * scale, 0, cal.keyboard.w * scale, 1);

  if (g.guide !== null) {
    drawGuide(ctx, g.guide, height);
    const k = keyAt(cal, g.guide, vx, scale);
    if (k) chip(ctx, midiName(k.midi), g.guide, height - 4, true);
  }
}

export function TrailStrip(props: StripGeometry & { calibration: Calibration; live: LiveState | null; notes: LiveNotes | null }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const trail = useRef(new LiveTrail());
  const pushed = useRef<LiveState | null>(null);
  const speed = useRef(FALLBACK_SPEED);
  const guide = useRef(props.guide);
  guide.current = props.guide;
  const notes = useRef(props.notes);
  notes.current = props.notes;
  const { calibration: cal, live, width, height, scale, vx } = props;

  useEffect(() => {
    if (!live) return;
    if (live.speed > 0) speed.current = live.speed;
    if (live !== pushed.current && live.lit.length === cal.keys.length) {
      pushed.current = live;
      trail.current.push(live.videoTime, live.lit, performance.now());
    }
  }, [live, cal]);

  useEffect(() => {
    const c = canvas.current;
    if (!c || !width || !height) return;
    const dpr = devicePixelRatio || 1;
    c.width = Math.round(width * dpr);
    c.height = Math.round(height * dpr);
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const colors: Colors = { rh: cssVar(c, '--rh') || '#4cc38a', lh: cssVar(c, '--lh') || '#6aa0ff' };
    let id = 0;
    let shown = { t: NaN, version: -1, pps: NaN, guide: null as number | null, notes: null as LiveNotes | null };
    const frame = () => {
      id = requestAnimationFrame(frame);
      const tr = trail.current;
      const t = tr.at(performance.now());
      const pps = speed.current * scale;
      const next = { t, version: tr.version, pps, guide: guide.current, notes: notes.current };
      if (next.version === shown.version && next.pps === shown.pps && next.guide === shown.guide && next.notes === shown.notes && (t === shown.t || (Number.isNaN(t) && Number.isNaN(shown.t)))) return;
      shown = next;
      paint(ctx, { width, height, scale, vx, guide: next.guide }, cal, tr.rows, t, pps, next.notes, colors);
    };
    frame();
    return () => cancelAnimationFrame(id);
  }, [width, height, scale, vx, cal]);

  return <canvas ref={canvas} style={{ width: `${width}px`, height: `${height}px` }} role="img" aria-label={TRAIL_LABEL} />;
}
