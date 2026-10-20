import { describe, expect, it } from 'vitest';
import type { NoteInput } from '../../../../src/core/contracts.ts';
import { buildScore, prepareScore, renderDraft } from '../../../../src/core/notation/index.ts';
import { heard } from './fixtures.ts';

function piece(bars: number, block = 8): NoteInput[] {
  const out: NoteInput[] = [];
  for (let b = 0; b < bars; b++) {
    for (let q = 0; q < 4; q++) {
      const onset = (b * 4 + q) * 0.5;
      const velocity = b % (2 * block) < block ? 49 : 96;
      out.push({ pitch: 72 + (q % 2) * 4, onset, offset: onset + 0.45, velocity, hand: 'R' });
      if (q % 2 === 0) for (const p of [36, 43, 48, 52]) out.push({ pitch: p + q, onset, offset: onset + 0.95, velocity, hand: 'L' });
    }
  }
  return out;
}

describe('renderDraft dynamics', () => {
  const notes = piece(16);

  it('writes marks from the velocities and keeps them on the notes', () => {
    const r = buildScore(notes, { title: 't' });
    const marks = r.model.dynamics ?? [];
    expect(marks.length).toBeGreaterThanOrEqual(2);
    expect(marks[0].tick).toBe(Math.min(...r.model.notes.map((n) => n.start)));
    for (let i = 1; i < marks.length; i++) expect(marks[i].tick).toBeGreaterThan(marks[i - 1].tick);
    expect(new Set(marks.map((m) => m.level)).size).toBeGreaterThanOrEqual(2);
    for (const n of r.model.notes) expect(n.velocity).toBe(notes[n.id].velocity);
    expect(r.warnings.filter((w) => /dynamics|loudness/.test(w))).toEqual([]);
  });

  it('replaces the velocities for a captured loudness, on every level alike', () => {
    const loudness = heard(notes, (t) => (t < 16 ? -26 : -16));
    const draft = prepareScore({ notes, loudness }, { title: 't' });
    const r = renderDraft(draft);
    const soft = r.model.notes.filter((n) => notes[n.id].onset < 16).map((n) => n.velocity);
    const loud = r.model.notes.filter((n) => notes[n.id].onset >= 16).map((n) => n.velocity);
    expect(Math.min(...loud)).toBeGreaterThan(Math.max(...soft));
    expect(r.model.notes.every((n) => n.velocity >= 20 && n.velocity <= 120)).toBe(true);
    expect(r.model.dynamics?.length).toBeGreaterThanOrEqual(2);
    const easy = renderDraft(draft, { level: 3 });
    expect(easy.model.dynamics).toEqual(r.model.dynamics);
    expect(easy.model.wedges).toEqual(r.model.wedges);
    const count = (s: string) => (s.match(/<dynamics>/g) ?? []).length;
    expect(easy.arrangement?.omitted.length).toBeGreaterThan(0);
    expect(count(easy.arrangement?.diffMusicxml ?? '')).toBe(count(easy.musicxml));
    expect(count(easy.musicxml)).toBe(r.model.dynamics!.length);
  });

  it('writes the hairpin a program ramped, as long as the ramp, into the model and the MusicXML', () => {
    const ramped = piece(16).map((n) => {
      const k = Math.round(n.onset / 0.5);
      return { ...n, velocity: k < 32 ? 49 : k < 36 ? Math.round(49 + ((k - 31) * 47) / 5) : 96 };
    });
    const r = buildScore(ramped, { title: 't' });
    const tick = (k: number) => Math.min(...r.model.notes.filter((n) => Math.round(ramped[n.id].onset / 0.5) === k).map((n) => n.start));
    expect(r.model.wedges).toEqual([{ start: tick(31), end: tick(36), kind: 'crescendo' }]);
    expect(r.model.dynamics?.map((d) => d.level)).toEqual(['p', 'f']);
    expect(r.model.dynamics?.[1].tick).toBe(tick(36));
    expect((r.musicxml.match(/<wedge type="crescendo"/g) ?? []).length).toBe(1);
    expect((r.musicxml.match(/<wedge type="stop"/g) ?? []).length).toBe(1);
  });

  it('writes nothing when off, and the velocities stay', () => {
    const loudness = heard(notes, (t) => (t < 16 ? -26 : -16));
    const r = renderDraft(prepareScore({ notes, loudness }, { title: 't', dynamics: 'off' }));
    expect(r.model.dynamics).toBeUndefined();
    expect(r.model.wedges).toBeUndefined();
    for (const n of r.model.notes) expect(n.velocity).toBe(notes[n.id].velocity);
  });

  it('writes nothing without velocities or loudness', () => {
    const r = buildScore(
      notes.map((n) => ({ ...n, velocity: null })),
      { title: 't' },
    );
    expect(r.model.dynamics).toBeUndefined();
    expect(r.model.notes.every((n) => n.velocity === 80)).toBe(true);
  });

  it('only warns for a short piece', () => {
    const r = buildScore(piece(4, 2), { title: 't' });
    expect(r.model.dynamics).toBeUndefined();
    expect(r.warnings).toContain('too short for dynamics');
  });
});
