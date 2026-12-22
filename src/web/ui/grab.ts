import type { Preview } from './state.ts';
import { tr } from '../../core/lang.ts';

export interface GrabbedFrame {
  preview: Preview;
  frameWidth: number;
  frameHeight: number;
}

const MAX_WIDTH = 1280;

export function grabSize(frameWidth: number, frameHeight: number): { width: number; height: number } {
  const k = Math.min(1, MAX_WIDTH / frameWidth);
  return { width: Math.max(1, Math.round(frameWidth * k)), height: Math.max(1, Math.round(frameHeight * k)) };
}

function snapshot(video: HTMLVideoElement): GrabbedFrame {
  const fw = video.videoWidth;
  const fh = video.videoHeight;
  const { width: w, height: h } = grabSize(fw, fh);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('2D canvas unavailable');
  ctx.drawImage(video, 0, 0, w, h);
  return { preview: { width: w, height: h, data: ctx.getImageData(0, 0, w, h).data }, frameWidth: fw, frameHeight: fh };
}

function once(target: EventTarget, ok: string, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no '${ok}' within ${timeoutMs} ms`)), timeoutMs);
    target.addEventListener(
      ok,
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
    target.addEventListener(
      'error',
      () => {
        clearTimeout(timer);
        reject(new Error('the video element could not load the source'));
      },
      { once: true },
    );
  });
}

export function grabFromVideo(video: HTMLVideoElement): GrabbedFrame {
  if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !video.videoWidth) throw new Error(tr('实时画面还没出来', 'there is no live picture yet'));
  return snapshot(video);
}

export async function grabFromStream(stream: MediaStream): Promise<GrabbedFrame> {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  try {
    const loaded = once(video, 'loadeddata', 5000);
    await video.play();
    await loaded;
    return snapshot(video);
  } finally {
    video.pause();
    video.srcObject = null;
  }
}

export async function grabFromFile(file: File): Promise<GrabbedFrame> {
  const video = document.createElement('video');
  video.muted = true;
  video.preload = 'auto';
  const url = URL.createObjectURL(file);
  video.src = url;
  try {
    await once(video, 'loadedmetadata', 10000);
    const seeked = once(video, 'seeked', 10000);
    video.currentTime = Number.isFinite(video.duration) ? Math.min(video.duration * 0.3, 60) : 5;
    await seeked;
    return snapshot(video);
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}
