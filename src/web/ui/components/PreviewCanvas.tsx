import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent, ReactNode, RefObject } from 'react';
import type { Calibration, Rect } from '../../../core/contracts.ts';
import { useWidth } from '../hooks.ts';
import { drawGuide, drawOverlay, drawPicking } from '../overlay.ts';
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

function canvasOf(p: Preview): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = p.width;
  c.height = p.height;
  const ctx = c.getContext('2d');
  if (ctx) ctx.putImageData(new ImageData(new Uint8ClampedArray(p.data), p.width, p.height), 0, 0);
  return c;
}

export const STRIP_RATIO = 0.35;

export interface StripGeometry {
  width: number;
  height: number;
  scale: number;
  vx: number;
  guide: number | null;
}

export function focusRect(cal: Calibration, trail = false): Rect {
  const kb = cal.keyboard;
  const wf = cal.waterfall;
  const m = 0.04 * cal.frameHeight;
  const y0 = Math.max(0, wf.y - m);
  const y1 = Math.min(cal.frameHeight, kb.y + kb.h + (trail ? 0 : m));
  // a tab smaller than the capture box arrives padded with black
  const x0 = Math.max(0, Math.min(kb.x, wf.x) - m);
  const x1 = Math.min(cal.frameWidth, Math.max(kb.x + kb.w, wf.x + wf.w) + m);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function videoBox(view: Rect, frameWidth: number, frameHeight: number, width: number): { left: number; top: number; width: number; height: number } {
  const s = view.w > 0 ? width / view.w : 1;
  return { left: -view.x * s, top: -view.y * s, width: frameWidth * s, height: frameHeight * s };
}

export function stillRect(view: Rect, still: { width: number; height: number }, frameWidth: number, frameHeight: number): Rect {
  const kx = still.width / frameWidth;
  const ky = still.height / frameHeight;
  return { x: view.x * kx, y: view.y * ky, w: view.w * kx, h: view.h * ky };
}

export function sourcePoint(view: Rect, box: { left: number; top: number; width: number; height: number }, x: number, y: number): Point {
  return { x: view.x + ((x - box.left) / box.width) * view.w, y: view.y + ((y - box.top) / box.height) * view.h };
}

export function stageSize(boxWidth: number, maxHeight: number, aspect: number, ratio: number): { boxHeight: number; width: number; height: number; stripHeight: number } {
  const tall = aspect / (1 + ratio);
  const fit = Math.min(ratio ? boxWidth / tall : (boxWidth * 9) / 16, maxHeight);
  const width = Math.max(0, Math.floor(Math.min(boxWidth, fit * tall)));
  const height = Math.round(width / aspect);
  const stripHeight = Math.round(height * ratio);
  return { boxHeight: Math.max(Math.round(fit), height + stripHeight), width, height, stripHeight };
}

// close() leaves an ImageBitmap 0 x 0
function drawable(b: ImageBitmap | null | undefined): ImageBitmap | null {
  return b && b.width > 0 && b.height > 0 ? b : null;
}

export function PreviewCanvas(props: {
  image: Preview | null;
  bitmap?: ImageBitmap | null;
  stream?: MediaStream | null;
  videoRef?: RefObject<HTMLVideoElement | null>;
  onVideoSize?: (width: number, height: number) => void;
  frameWidth: number;
  frameHeight: number;
  maxHeight: number;
  view?: Rect;
  calibration: Calibration | null;
  lit: Uint8Array | null;
  clustered?: boolean;
  picking?: Picking;
  placeholder?: ReactNode;
  caption?: ReactNode;
  strip?: (g: StripGeometry) => ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const video = useRef<HTMLVideoElement | null>(null);
  const held = useRef<ImageBitmap | null>(null);
  const onSize = useRef(props.onVideoSize);
  onSize.current = props.onVideoSize;
  const boxWidth = useWidth(box);
  const [hover, setHover] = useState<Point | null>(null);
  const [guide, setGuide] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  const src = useMemo(() => (props.image ? canvasOf(props.image) : null), [props.image]);
  const stream = props.stream ?? null;
  const live = !!stream && playing && !failed && !props.picking;
  const frame = props.picking ? null : drawable(props.bitmap);
  const view = props.view ?? { x: 0, y: 0, w: props.frameWidth, h: props.frameHeight };
  const aspect = view.w > 0 && view.h > 0 ? view.w / view.h : 16 / 9;
  const strip = props.picking ? undefined : props.strip;
  const { boxHeight, width, height, stripHeight } = stageSize(boxWidth, props.maxHeight, aspect, strip ? STRIP_RATIO : 0);
  const left = Math.floor((boxWidth - width) / 2);
  const top = Math.max(0, Math.floor((boxHeight - height - stripHeight) / 2));
  const guideAt = strip ? guide : null;
  const scale = view.w > 0 ? width / view.w : 1;
  const { x: vx, y: vy, w: vw, h: vh } = view;
  const { videoRef } = props;

  const setVideo = useCallback(
    (el: HTMLVideoElement | null) => {
      video.current = el;
      if (videoRef) videoRef.current = el;
    },
    [videoRef],
  );

  useEffect(() => {
    const v = video.current;
    if (!v || !stream) return;
    v.muted = true;
    v.srcObject = stream;
    const update = () => {
      setPlaying(v.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && v.videoWidth > 0);
      if (v.videoWidth > 0) onSize.current?.(v.videoWidth, v.videoHeight);
    };
    v.addEventListener('loadeddata', update);
    v.addEventListener('resize', update);
    v.play().catch((e: unknown) => {
      // AbortError just means the stream was detached first
      if (!(e instanceof DOMException && e.name === 'AbortError')) setFailed(true);
    });
    return () => {
      v.removeEventListener('loadeddata', update);
      v.removeEventListener('resize', update);
      v.srcObject = null;
      setPlaying(false);
      setFailed(false);
    };
  }, [stream]);

  useEffect(() => {
    const b = props.bitmap ?? null;
    if (b === held.current) return;
    held.current?.close();
    held.current = b;
  }, [props.bitmap]);
  useEffect(
    () => () => {
      held.current?.close();
      held.current = null;
    },
    [],
  );

  useEffect(() => {
    const c = canvas.current;
    if (!c || !width) return;
    const dpr = devicePixelRatio || 1;
    const cw = Math.round(width * dpr);
    const ch = Math.round(height * dpr);
    if (c.width !== cw) c.width = cw;
    if (c.height !== ch) c.height = ch;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const still = live ? null : (frame ?? src);
    if (still) {
      const s = stillRect({ x: vx, y: vy, w: vw, h: vh }, still, props.frameWidth, props.frameHeight);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(still, s.x, s.y, s.w, s.h, 0, 0, width, height);
    }
    ctx.translate(-vx * scale, -vy * scale);
    if (props.picking) {
      const { a, b } = props.picking;
      if (a) drawPicking(ctx, a, b ?? hover, scale);
      if (a && b && props.calibration) drawOverlay(ctx, props.calibration, { scale });
    } else if (props.calibration) {
      drawOverlay(ctx, props.calibration, { scale, lit: props.lit, clustered: props.clustered });
    }
    if (guideAt !== null) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawGuide(ctx, guideAt, height);
    }
  }, [src, frame, live, width, height, scale, vx, vy, vw, vh, props.frameWidth, props.frameHeight, props.calibration, props.lit, props.clustered, props.picking, hover, guideAt]);

  const toSource = (e: MouseEvent<HTMLCanvasElement>): Point => sourcePoint(view, e.currentTarget.getBoundingClientRect(), e.clientX, e.clientY);
  const follow = strip
    ? (e: MouseEvent<HTMLDivElement>) => {
        const x = e.clientX - e.currentTarget.getBoundingClientRect().left - left;
        setGuide(x >= 0 && x < width ? x : null);
      }
    : undefined;

  const place = videoBox(view, props.frameWidth, props.frameHeight, width);
  const empty = !live && !frame && !src;
  const kb = props.calibration?.keyboard;
  const stripX = kb ? Math.min(width, Math.max(0, (kb.x - vx) * scale)) : 0;
  const stripWidth = kb ? Math.max(1, Math.min(width - stripX, kb.w * scale)) : width;
  return (
    <div
      ref={box}
      className={`preview${props.picking ? ' picking' : ''}`}
      style={{ height: `${boxHeight}px` }}
      onMouseMove={follow}
      onMouseLeave={strip ? () => setGuide(null) : undefined}
    >
      <div className="preview-stage" style={{ left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` }}>
        {stream && (
          <video
            ref={setVideo}
            className="preview-video"
            style={{ left: `${place.left}px`, top: `${place.top}px`, width: `${place.width}px`, height: `${place.height}px`, visibility: live ? 'visible' : 'hidden' }}
            autoPlay
            muted
            playsInline
            disablePictureInPicture
            aria-hidden="true"
          />
        )}
        <canvas
          ref={canvas}
          style={{ width: `${width}px`, height: `${height}px` }}
          onClick={props.picking ? (e) => props.picking?.onPick(toSource(e)) : undefined}
          onMouseMove={props.picking?.a && !props.picking.b ? (e) => setHover(toSource(e)) : undefined}
          onMouseLeave={() => setHover(null)}
        />
      </div>
      {strip && stripHeight > 0 && (
        <div className="preview-strip" style={{ left: `${left + stripX}px`, top: `${top + height}px`, width: `${stripWidth}px`, height: `${stripHeight}px` }}>
          {strip({ width: stripWidth, height: stripHeight, scale, vx: vx + stripX / scale, guide: guideAt === null ? null : guideAt - stripX })}
        </div>
      )}
      {empty && (
        <div className="preview-empty" style={strip ? { height: `${top + height}px` } : undefined}>
          {props.placeholder}
        </div>
      )}
      {props.caption && (live || frame) && <div className="preview-caption">{props.caption}</div>}
    </div>
  );
}
