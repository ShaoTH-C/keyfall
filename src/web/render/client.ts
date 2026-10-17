import type { RenderOptions } from '../protocol.ts';
import type { RenderReply, RenderRequest } from './messages.ts';
import type { PdfFontProblem } from './pdf.ts';

export class RenderError extends Error {
  readonly code: PdfFontProblem | 'engine';
  readonly chars: string;
  constructor(message: string, code: PdfFontProblem | 'engine', chars = '') {
    super(message);
    this.code = code;
    this.chars = chars;
  }
}

interface Pending {
  resolve(value: unknown): void;
  reject(err: Error): void;
}

export interface PdfResult {
  bytes: Uint8Array;
  warnings: string[];
}

export class RenderClient {
  readonly ready: Promise<string>;
  private worker: Worker;
  private next = 1;
  private pending = new Map<number, Pending>();
  private readyHooks!: Pending;
  private fonts = new Set<string>();

  constructor(baseUrl: string) {
    this.ready = new Promise<string>((resolve, reject) => {
      this.readyHooks = { resolve: resolve as (v: unknown) => void, reject };
    });
    this.worker = new Worker(new URL('./render.worker.ts', import.meta.url), { type: 'module', name: 'render' });
    this.worker.onmessage = (e: MessageEvent<RenderReply>) => this.receive(e.data);
    this.worker.onerror = (e) => this.failAll(new RenderError(e.message || 'render worker crashed', 'engine'));
    this.post({
      type: 'init',
      verovioBase: new URL('vendor/verovio-6.3.0/', baseUrl).href,
      musicFontUrl: new URL('vendor/leipzig/Leipzig.ttf', baseUrl).href,
    });
  }

  get textFonts(): ReadonlySet<string> {
    return this.fonts;
  }

  render(musicxml: string, options: RenderOptions): Promise<string[]> {
    return this.request<string[]>((id) => ({ type: 'render', id, musicxml, options }));
  }

  pdf(musicxml: string, title: string): Promise<PdfResult> {
    return this.request<PdfResult>((id) => ({ type: 'pdf', id, musicxml, title }));
  }

  addTextFont(bytes: ArrayBuffer, postscriptName: string): void {
    if (this.fonts.has(postscriptName)) return;
    this.post({ type: 'font', bytes, postscriptName }, [bytes]);
    this.fonts.add(postscriptName);
  }

  dispose(): void {
    this.worker.terminate();
    this.failAll(new RenderError('render worker stopped', 'engine'));
  }

  private receive(m: RenderReply): void {
    if (m.type === 'ready') return this.readyHooks.resolve(m.version);
    if (m.type === 'init-failed') return this.readyHooks.reject(new RenderError(m.message, 'engine'));
    const p = this.pending.get(m.id);
    if (!p) return;
    this.pending.delete(m.id);
    if (m.type === 'error') p.reject(new RenderError(m.message, m.code ?? 'engine', m.chars));
    else if (m.type === 'pages') p.resolve(m.svgs);
    else p.resolve({ bytes: m.bytes, warnings: m.warnings });
  }

  private failAll(err: RenderError): void {
    this.readyHooks.reject(err);
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }

  private request<T>(make: (id: number) => RenderRequest): Promise<T> {
    const id = this.next++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.post(make(id));
    });
  }

  private post(m: RenderRequest, transfer: Transferable[] = []): void {
    this.worker.postMessage(m, transfer);
  }
}
