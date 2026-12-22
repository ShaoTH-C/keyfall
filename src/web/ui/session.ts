import type { ArrangeOptions, Calibration, ImportedScore, ScoreOptions, VisionConfig } from '../../core/contracts.ts';
import { startCapture } from '../capture/display.ts';
import type { CaptureHandle } from '../capture/display.ts';
import type { FromAnalysis, HandsModelUrls, ToAnalysis } from '../protocol.ts';
import { currentLang, tr } from '../../core/lang.ts';

export type Emit = (msg: FromAnalysis) => void;

function handsUrls(): HandsModelUrls {
  return { modelUrl: new URL('vendor/keyfall-ml/hands-v1.onnx', document.baseURI).href, wasmBase: new URL('vendor/onnxruntime/', document.baseURI).href };
}

export const SCORE_ACCEPT = '.mid,.midi,.kar,.musicxml,.xml,.mxl,audio/midi,audio/x-midi,application/vnd.recordare.musicxml,application/vnd.recordare.musicxml+xml';

export function isScoreFile(f: File): boolean {
  return /\.(mid|midi|kar|musicxml|xml|mxl)$/i.test(f.name) || /midi|musicxml/.test(f.type);
}

export async function readScore(file: File): Promise<ImportedScore> {
  const [{ importScore }, bytes] = await Promise.all([import('../../core/import/index.ts'), file.arrayBuffer()]);
  return importScore(new Uint8Array(bytes), file.name);
}

export function notesMessage(file: Pick<File, 'name' | 'size'>, parsed: ImportedScore): Extract<ToAnalysis, { type: 'start-notes' }> {
  const { notes, rhythm, pedal } = parsed.source;
  return { type: 'start-notes', notes, rhythm, ...(pedal ? { pedal } : {}), hints: parsed.hints, info: { kind: 'score', name: file.name, size: file.size, format: parsed.format } };
}

export interface AnalysisPort {
  send(msg: ToAnalysis): void;
  close(): void;
}

function workerPort(emit: Emit): AnalysisPort {
  const worker = new Worker(new URL('../worker/analysis.worker.ts', import.meta.url), { type: 'module', name: 'analysis' });
  worker.onmessage = (e: MessageEvent<FromAnalysis>) => emit(e.data);
  worker.onerror = (e) => emit({ type: 'error', message: tr('分析线程出错', 'The analysis crashed'), detail: e.message || undefined });
  return {
    // streams have to be transferred
    send: (msg) => worker.postMessage(msg, msg.type === 'start-capture' ? [msg.readable, ...(msg.audio ? [msg.audio] : [])] : []),
    close: () => {
      // queued messages still arrive after terminate()
      worker.onmessage = null;
      worker.onerror = null;
      worker.terminate();
    },
  };
}

export class CaptureCancelled extends Error {}

export const NOT_PICKED = tr('没有选择要采集的标签页或窗口。', 'No tab or window was chosen.');

// macOS without screen recording permission
export function deniedBySystem(e: unknown): boolean {
  return e instanceof DOMException && e.name === 'NotAllowedError' && /by system/i.test(e.message);
}

export class Session {
  private readonly emit: Emit;
  private port: AnalysisPort | null = null;
  private handle: CaptureHandle | null = null;
  private videoFile: File | null = null;
  private closed = false;

  constructor(emit: Emit) {
    this.emit = emit;
  }

  get stream(): MediaStream | null {
    return this.handle?.stream ?? null;
  }

  get file(): File | null {
    return this.videoFile;
  }

  async capture(onEnded: () => void, config: Partial<VisionConfig> = {}): Promise<void> {
    let handle: CaptureHandle;
    try {
      handle = await startCapture({ onEnded, audio: true });
    } catch (e) {
      if (e instanceof DOMException && e.name === 'NotAllowedError' && !deniedBySystem(e)) throw new CaptureCancelled(e.message);
      throw e;
    }
    this.handle = handle;
    this.port = workerPort(this.emit);
    this.port.send({ type: 'start-capture', readable: handle.readable, audio: handle.audioReadable ?? undefined, label: handle.label, surface: handle.surface, config });
  }

  open(file: File, config: Partial<VisionConfig> = {}): void {
    this.videoFile = file;
    this.port = workerPort(this.emit);
    this.port.send({ type: 'start-file', file, config });
  }

  openScore(file: File, parsed: ImportedScore): void {
    this.port = workerPort(this.emit);
    this.port.send(notesMessage(file, parsed));
  }

  async demo(): Promise<void> {
    const { createDemoPort } = await import('./dev/demo.ts');
    if (!this.closed) this.port = createDemoPort(this.emit);
  }

  stop(): void {
    this.port?.send({ type: 'stop' });
    this.handle?.stop();
  }

  setCalibration(calibration: Calibration): void {
    this.port?.send({ type: 'set-calibration', calibration });
  }

  score(options: ScoreOptions, pitchShift: number, arrange?: ArrangeOptions): void {
    this.port?.send({ type: 'score', options, ...(pitchShift ? { pitchShift } : {}), ...(arrange ? { arrange } : {}), hands: handsUrls(), lang: currentLang() });
  }

  close(): void {
    this.closed = true;
    this.handle?.stop();
    this.port?.close();
    this.port = null;
    this.handle = null;
    this.videoFile = null;
  }
}
