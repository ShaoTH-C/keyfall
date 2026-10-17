import type { Calibration, KeyGeom } from '../../core/contracts.ts';

// index is lit value - 1
export const CLUSTER_COLORS = ['#f5a524', '#3b82f6', '#22c55e', '#e5489b', '#8b5cf6', '#14b8a6'];
export const LIT_UNKNOWN = '#2dd4bf';

export function litColor(lit: number, clustered: boolean): string {
  return clustered ? CLUSTER_COLORS[(lit - 1) % CLUSTER_COLORS.length] : LIT_UNKNOWN;
}

const REGION = 'rgba(34, 211, 238, 0.95)';
const REGION_FILL = 'rgba(34, 211, 238, 0.08)';
const HIT = '#ff4d6d';
const KEY_LINE = 'rgba(14, 116, 220, 0.85)';

function fillKey(ctx: CanvasRenderingContext2D, cal: Calibration, i: number, s: number): void {
  const k = cal.keys[i];
  const top = cal.keyboard.y;
  if (k.black) {
    ctx.fillRect(k.x0 * s, top * s, (k.x1 - k.x0) * s, (cal.blackBottomY - top) * s);
    return;
  }
  const bottom = top + cal.keyboard.h;
  const left: KeyGeom | undefined = cal.keys[i - 1];
  const right: KeyGeom | undefined = cal.keys[i + 1];
  const x0 = left?.black ? Math.max(k.x0, left.x1) : k.x0;
  const x1 = right?.black ? Math.min(k.x1, right.x0) : k.x1;
  ctx.fillRect(k.x0 * s, cal.blackBottomY * s, (k.x1 - k.x0) * s, (bottom - cal.blackBottomY) * s);
  ctx.fillRect(x0 * s, top * s, (x1 - x0) * s, (cal.blackBottomY - top) * s);
}

function tag(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color: string): void {
  ctx.font = '600 11px "Segoe UI", "Microsoft YaHei UI", sans-serif';
  const w = ctx.measureText(text).width + 8;
  ctx.fillStyle = 'rgba(8, 12, 18, 0.72)';
  ctx.fillRect(x, y - 15, w, 16);
  ctx.fillStyle = color;
  ctx.fillText(text, x + 4, y - 3);
}

export interface OverlayOptions {
  scale: number;
  lit?: Uint8Array | null;
  clustered?: boolean;
  labels?: boolean;
}

export function drawOverlay(ctx: CanvasRenderingContext2D, cal: Calibration, o: OverlayOptions): void {
  const s = o.scale;
  const kb = cal.keyboard;
  const wf = cal.waterfall;
  ctx.save();
  ctx.lineWidth = 1.5;
  ctx.fillStyle = REGION_FILL;
  ctx.fillRect(wf.x * s, wf.y * s, wf.w * s, wf.h * s);
  ctx.setLineDash([6, 4]);
  ctx.strokeStyle = REGION;
  ctx.strokeRect(wf.x * s + 0.75, wf.y * s + 0.75, wf.w * s - 1.5, wf.h * s - 1.5);
  ctx.setLineDash([]);

  if (o.lit) {
    ctx.globalAlpha = 0.72;
    for (let i = 0; i < cal.keys.length; i++) {
      if (!o.lit[i]) continue;
      ctx.fillStyle = litColor(o.lit[i], !!o.clustered);
      fillKey(ctx, cal, i, s);
    }
    ctx.globalAlpha = 1;
  }

  ctx.lineWidth = 1;
  ctx.strokeStyle = KEY_LINE;
  ctx.beginPath();
  for (const k of cal.keys) {
    if (k.black) continue;
    const x = Math.round(k.x0 * s) + 0.5;
    ctx.moveTo(x, kb.y * s);
    ctx.lineTo(x, (kb.y + kb.h) * s);
  }
  ctx.stroke();
  for (const k of cal.keys) {
    if (!k.black) continue;
    ctx.strokeRect(k.x0 * s + 0.5, kb.y * s + 0.5, (k.x1 - k.x0) * s - 1, (cal.blackBottomY - kb.y) * s - 1);
  }

  ctx.lineWidth = 1.5;
  ctx.strokeStyle = REGION;
  ctx.strokeRect(kb.x * s + 0.75, kb.y * s + 0.75, kb.w * s - 1.5, kb.h * s - 1.5);
  ctx.lineWidth = 2;
  ctx.strokeStyle = HIT;
  ctx.beginPath();
  ctx.moveTo(kb.x * s, cal.hitY * s);
  ctx.lineTo((kb.x + kb.w) * s, cal.hitY * s);
  ctx.stroke();

  if (o.labels !== false) {
    ctx.font = '600 11px "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    for (const k of cal.keys) {
      if (k.midi % 12 !== 0) continue;
      const x = ((k.x0 + k.x1) / 2) * s;
      const y = (kb.y + kb.h) * s - 4;
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
      ctx.strokeText(`C${k.midi / 12 - 1}`, x, y);
      ctx.fillStyle = k.midi === 60 ? '#d11a4a' : '#0b1220';
      ctx.fillText(`C${k.midi / 12 - 1}`, x, y);
    }
    ctx.textAlign = 'start';
    tag(ctx, '瀑布区', wf.x * s + 4, wf.y * s + 20, REGION);
    tag(ctx, '命中线', kb.x * s + 4, cal.hitY * s - 3, HIT);
  }
  ctx.restore();
}

export function drawPicking(ctx: CanvasRenderingContext2D, a: { x: number; y: number }, b: { x: number; y: number } | null, scale: number): void {
  ctx.save();
  ctx.strokeStyle = HIT;
  ctx.fillStyle = HIT;
  ctx.lineWidth = 2;
  for (const p of b ? [a, b] : [a]) {
    ctx.beginPath();
    ctx.arc(p.x * scale, p.y * scale, 4, 0, Math.PI * 2);
    ctx.fill();
  }
  if (b) {
    ctx.setLineDash([5, 4]);
    ctx.strokeRect(Math.min(a.x, b.x) * scale, Math.min(a.y, b.y) * scale, Math.abs(b.x - a.x) * scale, Math.abs(b.y - a.y) * scale);
  }
  ctx.restore();
}
