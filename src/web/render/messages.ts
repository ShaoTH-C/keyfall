import type { FromRender, ToRender } from '../protocol.ts';
import type { PdfFontProblem } from './pdf.ts';

export type RenderRequest =
  | ToRender
  // absolute, the worker's own URL differs between dev and build
  | { type: 'init'; verovioBase: string; musicFontUrl: string }
  | { type: 'font'; bytes: ArrayBuffer; postscriptName?: string };

export type RenderReply =
  | Exclude<FromRender, { type: 'error' } | { type: 'pdf' }>
  | { type: 'pdf'; id: number; bytes: Uint8Array; warnings: string[] }
  | { type: 'error'; id: number; message: string; code?: PdfFontProblem | 'engine'; chars?: string }
  | { type: 'ready'; version: string }
  | { type: 'init-failed'; message: string };
