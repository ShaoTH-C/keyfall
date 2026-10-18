import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { QNote, ScoreModel, VisionResult } from '../../../../src/core/contracts.ts';
import { TPQ } from '../../../../src/core/contracts.ts';
import { prepareScore, renderDraft } from '../../../../src/core/notation/index.ts';

const cache = fileURLToPath(new URL('../../../eval/.cache/vision/real/', import.meta.url));

export const REAL = ['bili-BV1zvcXzAEqe', 'yt-kzVKNVEeu7k'].map((name) => ({ name, file: `${cache}${name}.json` })).filter((c) => existsSync(c.file));

const models = new Map<string, ScoreModel>();

export function realModel(name: string): ScoreModel {
  let m = models.get(name);
  if (!m) {
    const notes = (JSON.parse(readFileSync(`${cache}${name}.json`, 'utf8')) as { result: VisionResult }).result.notes;
    m = renderDraft(prepareScore({ notes }, { title: 'Blue, Summertime Blue.' })).model;
    models.set(name, m);
  }
  return m;
}

export const BAR = 4 * TPQ;

// bar from 1, beat from 0
export const at = (bar: number, beat: number): number => (bar - 1) * BAR + beat * TPQ;

export function barNotes(m: ScoreModel, bar: number, staff: 1 | 2): QNote[] {
  return m.notes.filter((n) => n.staff === staff && n.start < bar * BAR && n.end > (bar - 1) * BAR);
}

export const voicesIn = (m: ScoreModel, bar: number, staff: 1 | 2): number[] => [...new Set(barNotes(m, bar, staff).map((n) => n.voice))].sort();

export const noteAt = (m: ScoreModel, pitch: number, tick: number, staff: 1 | 2 = 1): QNote | undefined => m.notes.find((n) => n.staff === staff && n.pitch === pitch && n.start === tick);
