import { useEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent, ReactNode } from 'react';
import type { Calibration, Rect } from '../../../core/contracts.ts';
import { useWidth } from '../hooks.ts';
import { drawOverlay, drawPicking } from '../overlay.ts';
import type { Preview } from '../state.ts';

export interface Point {
  x: number;
  y: number;
}

export interface Picking {
  a: Point | null;
  b: Point | null;
  onPick(p: Point): void;
}

function bitmap(p: Preview): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = p.width;
  c.height = p.height;
  const ctx = c.getContext('2d');
  if (ctx) ctx.putImageData(new ImageData(new Uint8ClampedArray(p.data), p.width, p.height), 0, 0);
  return c;
}

export function focusRect(cal: Calibration): Rect {
  const m = 0.04 * cal.frameHeight;
  const y0 = Math.max(0, cal.waterfall.y - m);
  const y1 = Math.min(cal.frameHeight, cal.keyboard.y + cal.keyboard.h + m);
  return { x: 0, y: y0, w: cal.frameWidth, h: y1 - y0 };
}

export function PreviewCanvas(props: {
  image: Preview | null;
  frameWidth: number;
  frameHeight: number;
  view?: Rect;
  calibration: Calibration | null;
  lit: Uint8Array | null;
  clustered?: boolean;
  picking?: Picking;
  placeholder?: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const width = useWidth(box);
  const [hover, setHover] = useState<Point | null>(null);
  const src = useMemo(() => (props.image ? bitmap(props.image) : null), [props.image]);
  const view = props.view ?? { x: 0, y: 0, w: props.frameWidth, h: props.frameHeight };
  const aspect = view.w > 0 && view.h > 0 ? view.w / view.h : 16 / 9;
  const height = Math.round(width / aspect);
  const scale = view.w > 0 ? width / view.w : 1;
  const { x: vx, y: vy, w: vw, h: vh } = view;

  useEffect(() => {
    const c = canvas.current;
    if (!c || !width) return;
    const dpr = devicePixelRatio || 1;
    c.width = Math.round(width * dpr);
    c.height = Math.round(height * dpr);
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    if (src) {
      const k = src.width / props.frameWidth;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(src, vx * k, vy * k, vw * k, vh * k, 0, 0, width, height);
    }
    ctx.translate(-vx * scale, -vy * scale);
    if (props.picking) {
      const { a, b } = props.picking;
      if (a) drawPicking(ctx, a, b ?? hover, scale);
      if (a && b && props.calibration) drawOverlay(ctx, props.calibration, { scale });
    } else if (props.calibration) {
      drawOverlay(ctx, props.calibration, { scale, lit: props.lit, clustered: props.clustered });
    }
  }, [src, width, height, scale, vx, vy, vw, vh, props.frameWidth, props.calibration, props.lit, props.clustered, props.picking, hover]);

  const toSource = (e: MouseEvent<HTMLCanvasElement>): Point => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: vx + ((e.clientX - r.left) / r.width) * vw, y: vy + ((e.clientY - r.top) / r.height) * vh };
  };

  return (
    <div ref={box} className={`preview${props.picking ? ' picking' : ''}`} style={{ aspectRatio: String(aspect) }}>
      <canvas
        ref={canvas}
        style={{ width: `${width}px`, height: `${height}px` }}
        onClick={props.picking ? (e) => props.picking?.onPick(toSource(e)) : undefined}
        onMouseMove={props.picking?.a && !props.picking.b ? (e) => setHover(toSource(e)) : undefined}
        onMouseLeave={() => setHover(null)}
      />
      {!src && <div className="preview-empty">{props.placeholder}</div>}
    </div>
  );
}
