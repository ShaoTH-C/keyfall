import { decodeFrames, probe } from '../../../../tools/eval/ffmpeg.ts';
import type { FrameView } from '../../../../src/core/frame.ts';
import { createVisionSession, type VisionSession } from '../../../../src/core/vision/session.ts';
import type { VisionConfig } from '../../../../src/core/contracts.ts';

export interface RunStats {
  session: VisionSession;
  frames: number;
  pushMs: number[];
  phases: { phase: string; t: number }[];
  maxMemory: number;
}

export async function runVideo(path: string, opts: { duration?: number; config?: Partial<VisionConfig>; format?: 'rgba' | 'i420' } = {}): Promise<RunStats> {
  const info = probe(path);
  const session = createVisionSession(opts.config);
  const pushMs: number[] = [];
  const phases: { phase: string; t: number }[] = [];
  let frames = 0;
  let maxMemory = 0;
  const format = opts.format ?? 'rgba';
  for await (const f of decodeFrames(path, { duration: opts.duration, format, info })) {
    frames++;
    if (!session.wants(f.t)) continue;
    const rect = session.wantedRect(f.width, f.height);
    // a Buffer here would make the element access polymorphic
    const data = new Uint8Array(f.data.buffer, f.data.byteOffset, f.data.byteLength);
    const view = viewOf(data, f.width, f.height, format, rect, info.matrix, info.fullRange);
    const t0 = performance.now();
    const st = session.push(view, f.t);
    pushMs.push(performance.now() - t0);
    if (!phases.length || phases[phases.length - 1].phase !== st.phase) phases.push({ phase: st.phase, t: f.t });
    if (frames % 30 === 0) maxMemory = Math.max(maxMemory, session.memoryBytes());
  }
  return { session, frames, pushMs, phases, maxMemory };
}

export function viewOf(data: Uint8Array, w: number, h: number, format: 'rgba' | 'i420', rect: { x: number; y: number; w: number; h: number } | null, matrix: 'bt601' | 'bt709', fullRange: boolean): FrameView {
  const r = rect ?? { x: 0, y: 0, w, h };
  if (format === 'rgba') {
    return { format: 'RGBA', width: r.w, height: r.h, originX: r.x, originY: r.y, frameWidth: w, frameHeight: h, planes: [{ data, offset: (r.y * w + r.x) * 4, stride: w * 4 }] };
  }
  const cw = (w + 1) >> 1;
  const ch = (h + 1) >> 1;
  const uo = w * h;
  const vo = uo + cw * ch;
  return {
    format: 'I420',
    width: r.w,
    height: r.h,
    originX: r.x,
    originY: r.y,
    frameWidth: w,
    frameHeight: h,
    matrix,
    fullRange,
    planes: [
      { data, offset: r.y * w + r.x, stride: w },
      { data, offset: uo + (r.y >> 1) * cw + (r.x >> 1), stride: cw },
      { data, offset: vo + (r.y >> 1) * cw + (r.x >> 1), stride: cw },
    ],
  };
}
