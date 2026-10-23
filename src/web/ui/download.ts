import type { NoteInput } from '../../core/contracts.ts';
import { toRawMidi } from '../../core/midi/index.ts';

export function saveFile(data: string | Uint8Array, name: string, type: string): void {
  // copied because Blob does not accept ArrayBufferLike
  const part = typeof data === 'string' ? data : new Uint8Array(data);
  const url = URL.createObjectURL(new Blob([part], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.rel = 'noopener';
  document.body.append(a);
  a.click();
  a.remove();
  // Chrome reads the blob asynchronously after click()
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export const MIME = {
  musicxml: 'application/vnd.recordare.musicxml+xml',
  mxl: 'application/vnd.recordare.musicxml',
  midi: 'audio/midi',
  pdf: 'application/pdf',
  json: 'application/json',
} as const;

export function rawMidiOf(notes: NoteInput[], title: string, pitchShift: number): Uint8Array {
  const moved = pitchShift ? notes.flatMap((n) => (n.pitch + pitchShift >= 0 && n.pitch + pitchShift <= 127 ? [{ ...n, pitch: n.pitch + pitchShift }] : [])) : notes;
  return toRawMidi(moved, title);
}

export function compactJson(value: unknown): string {
  return JSON.stringify(value, (_, v: unknown) => (typeof v === 'number' && !Number.isInteger(v) ? Math.round(v * 1e4) / 1e4 : v), 2);
}
