import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { NoteInput } from '../../src/core/contracts.ts';
import { prepareScore, renderDraft } from '../../src/core/notation/index.ts';

const corpus = path.resolve('tests/media/corpus/piece-A.json');
const have = fs.existsSync(corpus);

interface Truth {
  notes: { pitch: number; onset: number; offset: number; hand?: 'L' | 'R'; velocity?: number }[];
}

function notesOf(): NoteInput[] {
  const t = JSON.parse(fs.readFileSync(corpus, 'utf8')) as Truth;
  return t.notes.map((n) => ({ pitch: n.pitch, onset: n.onset, offset: n.offset, hand: n.hand ?? null, velocity: n.velocity ?? null }));
}

describe.skipIf(!have)('score marks through renderDraft', () => {
  it('writes slurs, dynamics from the velocities and a pedal line, and none of them when marks are off', () => {
    const notes = notesOf();
    const last = Math.max(...notes.map((n) => n.offset));
    const pedal = [
      { on: 0.1, off: 1.6 },
      { on: 2.0, off: Math.min(last, 3.5) },
    ];
    const draft = prepareScore({ notes, pedal }, { title: 'A' });
    const r = renderDraft(draft);
    const m = r.model;
    expect(m.slurs?.length ?? 0).toBeGreaterThan(0);
    for (const s of m.slurs ?? []) {
      const a = m.notes.find((n) => n.id === s.from);
      const b = m.notes.find((n) => n.id === s.to);
      expect(a && b && a.staff === b.staff && a.start < b.start).toBe(true);
    }
    expect(m.pedals?.length).toBe(2);
    for (const p of m.pedals ?? []) {
      expect(p.end).toBeGreaterThan(p.start);
      expect(p.start).toBeGreaterThanOrEqual(-draft.rhythm.pickupTicks);
    }
    expect(r.musicxml).toContain('<slur');
    expect(r.musicxml).toContain('<pedal');
    expect(m.dynamics?.length ?? 0).toBeGreaterThan(0);
    expect(r.musicxml).toContain('<dynamics>');
    const vel = new Map(notes.map((n, i) => [i, n.velocity]));
    expect(m.notes.every((n) => n.velocity === vel.get(n.id))).toBe(true);

    const off = renderDraft(prepareScore({ notes, pedal }, { title: 'A', marks: 'off', dynamics: 'off' }));
    expect(off.model.slurs).toBeUndefined();
    expect(off.model.pedals).toBeUndefined();
    expect(off.model.sections).toBeUndefined();
    expect(off.model.dynamics).toBeUndefined();
    expect(off.musicxml).not.toContain('<slur');
    expect(off.musicxml).not.toContain('<pedal');
  });

  it('puts the same marks on the diff model as on the score', () => {
    const notes = notesOf();
    const draft = prepareScore({ notes }, { title: 'A' });
    const r = renderDraft(draft, { level: 4 });
    expect(r.arrangement?.edits.length ?? 0).toBeGreaterThan(0);
    expect(r.arrangement?.diffMusicxml).toContain('<slur');
    const count = (s: string, re: RegExp) => (s.match(re) ?? []).length;
    expect(count(r.arrangement?.diffMusicxml ?? '', /<dynamics>/g)).toBe(count(r.musicxml, /<dynamics>/g));
  });
});
