import fs from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { TPQ } from '../../src/core/contracts.ts';
import type { ArrangeLevel, ImportedScore, NoteInput, ScoreDraft, ScoreOptions, ScoreResult, ScoreSource, UserEdit } from '../../src/core/contracts.ts';
import { importScore } from '../../src/core/import/index.ts';
import { readMidi } from '../../src/core/midi/index.ts';
import { prepareScore, renderDraft } from '../../src/core/notation/index.ts';
import type { FromAnalysis, ToAnalysis } from '../../src/web/protocol.ts';
import { PLAIN, toArrangeOptions, transposeFifths } from '../../src/web/ui/arrange.ts';
import type { ArrangeUi } from '../../src/web/ui/arrange.ts';
import { fromHints, toScoreOptions } from '../../src/web/ui/corrections.ts';
import type { Corrections } from '../../src/web/ui/corrections.ts';
import { INITIAL, noteCount, originalScore, reduce, shownXml } from '../../src/web/ui/state.ts';
import type { AppState, ScoreRequest } from '../../src/web/ui/state.ts';
import { createAnalysisHost } from '../../src/web/worker/host.ts';
import { repoPath } from '../../tools/eval/truth.ts';
import { verovioCheck } from '../../tools/eval/verovio.ts';
import { checkXml, loadSchemas } from '../../tools/eval/xsd.ts';

const TITLE = '演示曲（简化）';
const GREY = '#9AA0A6';
const BLUE = '#2F6FED';
const LEVELS: ArrangeLevel[] = [0, 1, 2, 3, 4];
const VARIANTS: { transpose: number; chords: 'auto' | 'off' }[] = [
  { transpose: 0, chords: 'auto' },
  { transpose: 2, chords: 'auto' },
  { transpose: -1, chords: 'off' },
];

interface Opened {
  name: string;
  bytes: Uint8Array;
  imp: ImportedScore;
  corrections: Corrections;
}

function open(...rel: string[]): Opened {
  const name = rel[rel.length - 1];
  const bytes = new Uint8Array(fs.readFileSync(repoPath(...rel)));
  const imp = importScore(bytes, name);
  return { name, bytes, imp, corrections: fromHints(imp.hints, !!imp.source.rhythm) };
}

function scoreOptions(o: Opened, chords: 'auto' | 'off' = 'auto'): ScoreOptions {
  const h = o.imp.hints;
  return {
    ...toScoreOptions(TITLE, o.corrections, { chords }),
    ...(h.subtitle ? { subtitle: h.subtitle } : {}),
    ...(h.composer ? { composer: h.composer } : {}),
    ...(h.arranger ? { arranger: h.arranger } : {}),
  };
}

const ui = (a: Partial<ArrangeUi>): ArrangeUi => ({ ...PLAIN, ...a });
const ms = (s: number) => Math.round(Math.max(0, s) * 1000);
const ids = (r: ScoreResult) => new Set(r.model.notes.map((n) => n.id));

function written(xml: string): Map<number, string> {
  const out = new Map<number, string>();
  for (const m of xml.matchAll(/<note id="n(\d+)[^"]*"(?: color="([^"]*)")?/g)) {
    const id = Number(m[1]);
    if (!out.has(id)) out.set(id, m[2] ?? '');
  }
  return out;
}

function rawRows(bytes: Uint8Array): string[] {
  return readMidi(bytes)
    .tracks.flatMap((t) => t.notes.map((n) => `${n.pitch}@${n.start}${t.name === 'Piano LH' ? 'L' : 'R'}`))
    .sort();
}

function expectedRaw(notes: NoteInput[], omitted: Iterable<number>, shift: number): string[] {
  const out = new Set(omitted);
  const rows = notes.flatMap((n, i) => {
    if (out.has(i)) return [];
    const pitch = n.pitch + shift;
    const right = n.hand ? n.hand === 'R' : pitch >= 60;
    return [`${pitch}@${ms(n.onset)}${right ? 'R' : 'L'}`];
  });
  return [...new Set(rows)].sort();
}

interface Render {
  label: string;
  file: Opened;
  transpose: number;
  chords: 'auto' | 'off';
  level: ArrangeLevel;
  user: UserEdit[];
  draft: ScoreDraft;
  result: ScoreResult;
}

function render(file: Opened, draft: ScoreDraft, v: { transpose: number; chords: 'auto' | 'off' }, level: ArrangeLevel, user: UserEdit[] = []): Render {
  const result = renderDraft(draft, toArrangeOptions(ui({ level, transpose: v.transpose, chords: v.chords, user })));
  const label = `${file.name} T${v.transpose} ${v.chords} L${level}${user.length ? ' +user' : ''}`;
  return { label, file, transpose: v.transpose, chords: v.chords, level, user, draft, result };
}

interface Picked {
  omit: number;
  restore: number;
  octave: number;
  move: number;
}

function pickEdits(draft: ScoreDraft, l4: ScoreResult): Picked {
  const changed = new Set(l4.arrangement!.edits.map((e) => e.id));
  const src = new Map(draft.notes.map((n) => [n.id, n]));
  const clash = (id: number, staff: 1 | 2, shift: number) => {
    const n = src.get(id)!;
    return draft.notes.some((o) => o.staff === staff && o.pitch === n.pitch + shift && o.start < n.end && o.end > n.start);
  };
  const kept = l4.model.notes.filter((n) => n.staff === 1 && !changed.has(n.id));
  const omit = kept.reduce((a, b) => (b.pitch > a.pitch ? b : a)).id;
  const free = kept.filter((n) => n.id !== omit);
  const octave = free.find((n) => !clash(n.id, 1, 12) && src.get(n.id)!.pitch + 12 <= 108)!.id;
  const move = free.find((n) => n.id !== octave && !clash(n.id, 2, 0))!.id;
  return { omit, restore: l4.arrangement!.omitted[0], octave, move };
}

describe('import -> prepareScore -> renderDraft', { timeout: 120_000 }, () => {
  const demos = [open('src', 'web', 'ui', 'dev', 'demo.musicxml'), open('src', 'web', 'ui', 'dev', 'demo.mid')];
  const small = ['pickup-ties.musicxml', 'voices-chords.musicxml', 'parts.musicxml'].map((f) => open('tests', 'fixtures', 'import', f));
  const renders: Render[] = [];
  const edited: { r: Render; picked: Picked }[] = [];

  beforeAll(() => {
    for (const file of [...demos, ...small]) {
      for (const v of VARIANTS) {
        const draft = prepareScore(file.imp.source, scoreOptions(file, v.chords));
        for (const level of LEVELS) renders.push(render(file, draft, v, level));
        if (!demos.includes(file) || v.chords === 'off') continue;
        const l4 = renders[renders.length - 1].result;
        const picked = pickEdits(draft, l4);
        const user: UserEdit[] = [
          { id: picked.omit, op: 'omit' },
          { id: picked.restore, op: 'restore' },
          { id: picked.octave, op: 'octave', value: 12 },
          { id: picked.move, op: 'move', value: 2 },
        ];
        for (const level of [0, 4] as ArrangeLevel[]) {
          const r = render(file, draft, v, level, user);
          renders.push(r);
          edited.push({ r, picked });
        }
      }
    }
  }, 120_000);

  it('reads both demo files as the same 527 notes; the MusicXML has a trusted grid, the MIDI is analysed', () => {
    expect(demos.map((d) => d.imp.source.notes.length)).toEqual([527, 527]);
    expect(demos[0].imp.source.rhythm?.notes.every((n, i) => n.id === i && !!n.hand)).toBe(true);
    expect(demos[1].imp.source.rhythm).toBeUndefined();
    expect(demos[0].imp.hints).toMatchObject({ keyFifths: 6, mode: 'major', timeSignature: [4, 4], tempoBpm: 80, hands: 'staves' });
    for (const d of demos) expect(renders.find((r) => r.file === d && r.level === 0 && r.transpose === 0)!.draft.staffSource).toBe('hands');
  });

  it('writes MusicXML and the grey diff that pass the XSD and load in Verovio without warnings, at every level', { timeout: 300_000 }, async () => {
    const docs = new Map<string, string[]>();
    const add = (xml: string, label: string) => docs.set(xml, [...(docs.get(xml) ?? []), label]);
    for (const r of renders) {
      add(r.result.musicxml, r.label);
      const diff = r.result.arrangement!.diffMusicxml;
      if (r.result.arrangement!.edits.length) {
        expect(diff, r.label).not.toBe('');
        add(diff, `${r.label} diff`);
      } else expect(diff, r.label).toBe('');
    }
    expect([...docs.values()].flat().filter((l) => l.endsWith('diff')).length).toBeGreaterThan(10);
    const list = [...docs.keys()].map((xml, i) => ({ name: String(i), xml }));
    const xsd = await checkXml(list, loadSchemas());
    for (const d of list) expect({ doc: docs.get(d.xml)![0], ...xsd.get(d.name) }).toMatchObject({ mode: 'xsd', valid: true, errors: [] });
    for (const d of list) {
      const v = await verovioCheck(d.xml);
      expect({ doc: docs.get(d.xml)![0], ok: v.ok, warnings: v.warnings }).toEqual({ doc: docs.get(d.xml)![0], ok: true, warnings: [] });
    }
  });

  it('keeps omitted ids out of the score and out of the raw MIDI, and nothing else', () => {
    for (const r of renders) {
      const a = r.result.arrangement!;
      const shown = ids(r.result);
      const order = (x: number, y: number) => x - y;
      expect([...written(r.result.musicxml).keys()].sort(order), r.label).toEqual([...shown].sort(order));
      for (const id of a.omitted) expect(shown.has(id), `${r.label} id ${id}`).toBe(false);
      const raw = rawRows(r.result.midiRaw);
      expect(new Set(raw).size, r.label).toBe(raw.length);
      const src = r.draft.source.notes;
      const want = [...new Set(r.result.model.notes.map((q) => `${q.pitch}@${ms(src[q.id].onset)}${q.staff === 1 ? 'R' : 'L'}`))].sort();
      expect(raw, r.label).toEqual(want);
      if (!a.edits.length) expect(raw, r.label).toEqual(expectedRaw(src, a.omitted, r.transpose));
    }
  });

  it('colours the diff by id: omitted grey, changed blue, the rest as written', () => {
    for (const r of renders.filter((x) => x.result.arrangement!.edits.length)) {
      const a = r.result.arrangement!;
      const omitted = new Set(a.omitted);
      const changed = new Set(a.edits.map((e) => e.id));
      const diff = written(a.diffMusicxml);
      for (const id of omitted) expect(diff.has(id), `${r.label} id ${id}`).toBe(true);
      for (const [id, color] of diff) expect(color, `${r.label} id ${id}`).toBe(omitted.has(id) ? GREY : changed.has(id) ? BLUE : '');
      expect([...written(r.result.musicxml).values()].every((c) => c === ''), r.label).toBe(true);
    }
  });

  it('writes the chord symbols once per draft: the same at every level and in the diff, none when off', () => {
    const groups = new Map<string, Render[]>();
    for (const r of renders.filter((x) => !x.user.length)) groups.set(`${r.file.name}|${r.transpose}|${r.chords}`, [...(groups.get(`${r.file.name}|${r.transpose}|${r.chords}`) ?? []), r]);
    for (const list of groups.values()) {
      const first = list[0];
      for (const r of list) {
        const a = r.result.arrangement!;
        if (r.chords === 'off') {
          expect(r.result.model.harmony, r.label).toBeUndefined();
          expect(r.result.musicxml.includes('<harmony'), r.label).toBe(false);
          expect(a.diffMusicxml.includes('<harmony'), r.label).toBe(false);
          continue;
        }
        expect(r.result.model.harmony).toEqual(first.result.model.harmony);
        if (!demos.includes(r.file)) continue;
        expect(r.result.model.harmony?.length, r.label).toBeGreaterThan(20);
        const written = (r.result.musicxml.match(/<harmony[\s>]/g) ?? []).length;
        expect(written, r.label).toBe(r.result.model.harmony!.length);
        if (a.diffMusicxml) expect((a.diffMusicxml.match(/<harmony[\s>]/g) ?? []).length, r.label).toBe(written);
      }
    }
  });

  it('spells chord roots with the accidentals of the key signature', () => {
    for (const r of renders.filter((x) => demos.includes(x.file) && x.chords === 'auto' && x.level === 0 && !x.user.length)) {
      const fifths = r.result.model.keys[0].fifths;
      expect(r.result.summary.keyFifths, r.label).toBe(transposeFifths(6, r.transpose, 'major'));
      const wrong = fifths > 0 ? -1 : 1;
      if (Math.abs(fifths) < 3) continue;
      for (const h of r.result.model.harmony ?? []) {
        expect(h.root.alter, `${r.label} ${JSON.stringify(h)}`).not.toBe(wrong);
        if (h.bass) expect(h.bass.alter, r.label).not.toBe(wrong);
      }
    }
  });

  it('keeps the summary consistent with the model, the bars fixed and the difficulty falling with the level', () => {
    const groups = new Map<string, Render[]>();
    for (const r of renders.filter((x) => !x.user.length)) groups.set(`${r.file.name}|${r.transpose}|${r.chords}`, [...(groups.get(`${r.file.name}|${r.transpose}|${r.chords}`) ?? []), r]);
    for (const list of groups.values()) {
      for (const r of list) {
        const { summary, model, arrangement } = r.result;
        const a = arrangement!;
        expect(summary.notes, r.label).toBe(model.notes.length);
        expect(summary.measures, r.label).toBe(model.measures);
        expect(summary.measures, r.label).toBe(list[0].result.summary.measures);
        expect(summary.measures, r.label).toBe(r.draft.rhythm.measures);
        expect(summary.timeSignature, r.label).toEqual(r.draft.rhythm.timeSignature);
        expect(summary.keyFifths, r.label).toBe(model.keys[0].fifths);
        expect(summary.notes + a.omitted.length, r.label).toBe(r.draft.notes.length);
        expect(new Set(a.omitted).size, r.label).toBe(a.omitted.length);
        expect(a.options).toEqual(toArrangeOptions(ui({ level: r.level, transpose: r.transpose, chords: r.chords })));
        expect(a.before, r.label).toEqual(list[0].result.arrangement!.before);
        if (r.level === 0) expect(a.edits, r.label).toEqual([]);
        const score = readMidi(r.result.midi);
        expect(score.tracks.reduce((m, t) => m + t.notes.length, 0), r.label).toBe(model.notes.length);
        expect(score.tracks[0].name, r.label).toBe(TITLE);
      }
      for (let i = 1; i < list.length; i++) expect(list[i].result.arrangement!.after.score, list[i].label).toBeLessThanOrEqual(list[i - 1].result.arrangement!.after.score + 1e-9);
    }
    const demoL4 = renders.find((r) => r.file === demos[0] && r.transpose === 0 && r.level === 4 && !r.user.length)!.result;
    expect(demoL4.arrangement!.omitted.length).toBeGreaterThan(100);
    expect(demoL4.arrangement!.after.level).toBeLessThan(demoL4.arrangement!.before.level);
  });

  it('nests the kept notes: an easier level keeps a subset of a harder one', () => {
    for (const file of [...demos, ...small]) {
      for (const v of VARIANTS) {
        const list = renders.filter((r) => r.file === file && r.transpose === v.transpose && r.chords === v.chords && !r.user.length);
        expect(list.map((r) => r.level)).toEqual(LEVELS);
        for (let i = 1; i < list.length; i++) {
          const harder = ids(list[i - 1].result);
          for (const id of ids(list[i].result)) expect(harder.has(id), `${list[i].label} id ${id}`).toBe(true);
        }
      }
    }
  });

  it('transposes every note by the arrangement shift, raw MIDI included', () => {
    for (const r of renders.filter((x) => x.transpose && x.level === 0 && !x.user.length)) {
      const plain = renders.find((x) => x.file === r.file && x.transpose === 0 && x.level === 0 && !x.user.length)!.result;
      const before = new Map(plain.model.notes.map((n) => [n.id, n]));
      expect(r.result.model.notes.length, r.label).toBe(plain.model.notes.length);
      for (const n of r.result.model.notes) {
        const p = before.get(n.id)!;
        expect([n.pitch, n.start, n.end, n.staff], `${r.label} id ${n.id}`).toEqual([p.pitch + r.transpose, p.start, p.end, p.staff]);
      }
      expect(rawRows(r.result.midiRaw)).toEqual(expectedRaw(r.draft.source.notes, [], r.transpose));
    }
  });

  it('applies the user edits on top of the level: omit, restore, octave and move', () => {
    expect(edited.length).toBe(8);
    for (const { r, picked } of edited) {
      const res = r.result;
      const a = res.arrangement!;
      const byId = new Map(res.model.notes.map((n) => [n.id, n]));
      const src = new Map(r.draft.notes.map((n) => [n.id, n]));
      expect(a.omitted, r.label).toContain(picked.omit);
      expect(byId.has(picked.omit), r.label).toBe(false);
      expect(a.edits, r.label).toContainEqual({ id: picked.omit, op: 'omit', reason: 'user' });
      expect(a.omitted, r.label).not.toContain(picked.restore);
      expect(byId.has(picked.restore), r.label).toBe(true);
      expect(byId.get(picked.octave)?.pitch, r.label).toBe(src.get(picked.octave)!.pitch + r.transpose + 12);
      expect(a.edits, r.label).toContainEqual({ id: picked.octave, op: 'octave', value: 12, reason: 'user' });
      expect(byId.get(picked.move)?.staff, r.label).toBe(2);
      expect(a.edits, r.label).toContainEqual({ id: picked.move, op: 'move', value: 2, reason: 'user' });
      const diff = written(a.diffMusicxml);
      expect([diff.get(picked.omit), diff.get(picked.octave), diff.get(picked.move)], r.label).toEqual([GREY, BLUE, BLUE]);
      expect(written(res.musicxml).has(picked.restore), r.label).toBe(true);
      expect(res.summary.notes + a.omitted.length, r.label).toBe(r.draft.notes.length);
    }
  });

  it('raw MIDI of a simplified score carries its octave edits and moves', () => {
    for (const r of renders.filter((x) => demos.includes(x.file) && (x.level === 4 || x.user.length))) {
      const src = r.draft.source.notes;
      const want = [...new Set(r.result.model.notes.map((q) => `${q.pitch}@${ms(src[q.id].onset)}${q.staff === 1 ? 'R' : 'L'}`))].sort();
      expect(rawRows(r.result.midiRaw), r.label).toEqual(want);
    }
  });

  it('spells chord roots in a forced G-flat major with flats, as the notes', () => {
    const file = demos[0];
    const res = renderDraft(prepareScore(file.imp.source, { ...scoreOptions(file), keyFifths: -6, mode: 'major' }), { level: 0 });
    expect(res.model.notes.every((n) => n.spelling.alter <= 0)).toBe(true);
    expect((res.model.harmony ?? []).map((h) => h.root.alter).filter((a) => a > 0)).toEqual([]);
  });

  it('an octave edit onto a note of the same staff lists the merged note as omitted', () => {
    const file = demos[0];
    const draft = prepareScore(file.imp.source, scoreOptions(file));
    const low = draft.notes.find((n) => draft.notes.some((o) => o.staff === n.staff && o.start === n.start && o.pitch === n.pitch + 12))!;
    const res = renderDraft(draft, toArrangeOptions(ui({ user: [{ id: low.id, op: 'octave', value: 12 }] })));
    expect(res.summary.notes + res.arrangement!.omitted.length).toBe(draft.notes.length);
  });
});

interface FakeBitmap {
  width: number;
  height: number;
  close(): void;
}

function engineHost() {
  const msgs: FromAnalysis[] = [];
  const prepared: { source: ScoreSource; opts: ScoreOptions }[] = [];
  let rendered = 0;
  const host = createAnalysisHost({
    post: (m) => msgs.push(structuredClone(m)),
    createSession: () => {
      throw new Error('no video in this test');
    },
    prepareScore: (source, opts) => {
      prepared.push({ source, opts });
      return prepareScore(source, opts);
    },
    renderDraft: (d, a) => {
      rendered++;
      return renderDraft(d, a);
    },
    openFile: () => Promise.reject(new Error('no video in this test')),
    every: () => () => {},
    now: () => 0,
  });
  const types = () => msgs.map((m) => (m.type === 'phase' ? `phase:${m.phase}` : m.type));
  const scores = () => msgs.filter((m): m is Extract<FromAnalysis, { type: 'score' }> => m.type === 'score').map((m) => m.result);
  return { host, msgs, prepared, rendered: () => rendered, types, scores };
}

function startNotes(o: Opened, source: ScoreSource = o.imp.source): Extract<ToAnalysis, { type: 'start-notes' }> {
  return { type: 'start-notes', notes: source.notes, rhythm: source.rhythm, hints: o.imp.hints, info: { kind: 'score', name: o.name, size: o.bytes.length, format: o.imp.format } };
}

const scoreMsg = (o: Opened, a: ArrangeUi, pitchShift = 0): ToAnalysis => ({
  type: 'score',
  options: scoreOptions(o, a.chords),
  ...(pitchShift ? { pitchShift } : {}),
  arrange: toArrangeOptions(a),
});

describe('analysis host: imported notes through the real engine', { timeout: 120_000 }, () => {
  const file = open('src', 'web', 'ui', 'dev', 'demo.musicxml');

  it('answers start-notes, then scores every level from one cached draft', async () => {
    const h = engineHost();
    await h.host.handle(startNotes(file));
    expect(h.types()).toEqual(['source', 'notes', 'phase:done']);
    expect(h.msgs[1]).toMatchObject({ type: 'notes', hints: file.imp.hints });
    h.msgs.length = 0;

    await h.host.handle(scoreMsg(file, ui({ level: 2 })));
    expect(h.types()).toEqual(['phase:scoring', 'score', 'phase:done']);
    await h.host.handle(scoreMsg(file, ui({ level: 4 })));
    await h.host.handle(scoreMsg(file, ui({ level: 4, user: [{ id: 3, op: 'omit' }] })));
    expect(h.prepared).toHaveLength(1);
    expect(h.prepared[0].source).toEqual(file.imp.source);
    expect(h.rendered()).toBe(3);

    const direct = renderDraft(prepareScore(file.imp.source, scoreOptions(file)), toArrangeOptions(ui({ level: 4 })));
    const [l2, l4, l4omit] = h.scores();
    expect(l4.musicxml).toBe(direct.musicxml);
    expect(l4.arrangement!.omitted).toEqual(direct.arrangement!.omitted);
    expect(l2.arrangement!.options.level).toBe(2);
    expect(l4omit.arrangement!.omitted).toContain(3);

    await h.host.handle(scoreMsg(file, ui({ level: 4, chords: 'off' })));
    expect(h.prepared).toHaveLength(1);
    expect(h.scores()[3].model.harmony).toBeUndefined();

    await h.host.handle(startNotes(file));
    await h.host.handle(scoreMsg(file, ui({ level: 4, chords: 'off' })));
    expect(h.prepared).toHaveLength(2);
  });

  it('a pitch shift on a trusted grid moves the notes and the grid together and keeps the ticks', async () => {
    const h = engineHost();
    await h.host.handle(startNotes(file));
    await h.host.handle(scoreMsg(file, PLAIN));
    await h.host.handle(scoreMsg(file, PLAIN, 12));
    await h.host.handle(scoreMsg(file, ui({ level: 3 }), 12));
    expect(h.prepared).toHaveLength(2);
    const shifted = h.prepared[1].source;
    const src = file.imp.source;
    expect(shifted.notes.map((n) => n.pitch)).toEqual(src.notes.map((n) => n.pitch + 12));
    expect(shifted.rhythm!.notes.map((n) => [n.id, n.pitch, n.start, n.end, n.hand])).toEqual(src.rhythm!.notes.map((n) => [n.id, n.pitch + 12, n.start, n.end, n.hand]));
    expect(shifted.rhythm!.tempos).toEqual(src.rhythm!.tempos);

    const [plain, up, upL3] = h.scores();
    const before = new Map(plain.model.notes.map((n) => [n.id, n]));
    expect(up.model.notes.length).toBe(plain.model.notes.length);
    for (const n of up.model.notes) {
      const p = before.get(n.id)!;
      expect([n.pitch, n.start, n.end, n.staff]).toEqual([p.pitch + 12, p.start, p.end, p.staff]);
    }
    expect(up.summary).toEqual(plain.summary);
    expect(rawRows(up.midiRaw)).toEqual(expectedRaw(src.notes, [], 12));
    expect(rawRows(upL3.midiRaw)).toEqual(expectedRaw(src.notes, upL3.arrangement!.omitted, 12));
  });

  it('a pitch shift that pushes a note off the keyboard keeps the grid ids on their notes', async () => {
    const lowest = file.imp.source.notes.reduce((a, n, i) => (n.pitch < file.imp.source.notes[a].pitch ? i : a), 0);
    const notes = file.imp.source.notes.map((n, i) => (i === lowest ? { ...n, pitch: 21 } : n));
    const rhythm = { ...file.imp.source.rhythm!, notes: file.imp.source.rhythm!.notes.map((n) => (n.id === lowest ? { ...n, pitch: 21 } : n)) };
    const h = engineHost();
    await h.host.handle(startNotes(file, { notes, rhythm }));
    await h.host.handle(scoreMsg(file, ui({ level: 4 }), -24));
    const res = h.scores()[0];
    expect(res.model.notes.every((n) => n.pitch >= 0 && n.pitch <= 127)).toBe(true);
    const out = new Set(res.arrangement!.omitted);
    expect(out.has(lowest)).toBe(false);
    expect(res.model.notes.some((n) => n.id === lowest)).toBe(false);
    const moved = new Set(res.arrangement!.edits.filter((e) => e.op === 'retime').map((e) => e.id));
    const at = (n: { id: number; start: number }) => (moved.has(n.id) ? (n.start * 60) / (TPQ * rhythm.tempos[0].bpm) : notes[n.id].onset);
    const want = [...new Set(res.model.notes.map((q) => `${q.pitch}@${ms(at(q))}${q.staff === 1 ? 'R' : 'L'}`))].sort();
    expect(rawRows(res.midiRaw)).toEqual(want);
  });
});

describe('reducer: notes, score and frame from the host', { timeout: 120_000 }, () => {
  const file = open('src', 'web', 'ui', 'dev', 'demo.musicxml');
  const scoreFile = { format: file.imp.format, trusted: !!file.imp.source.rhythm, base: file.corrections };
  const feed = (s: AppState, msgs: FromAnalysis[]) => msgs.reduce((acc, m) => reduce(acc, { type: 'msg', msg: m }), s);
  const ask = (s: AppState, arrange: ArrangeUi, base?: true): [AppState, ScoreRequest] => {
    const request: ScoreRequest = { corrections: s.corrections, arrange, title: s.title, ...(base ? { base } : {}) };
    return [reduce(s, { type: 'request-score', request }), request];
  };
  const bitmap = (): FakeBitmap => ({ width: 640, height: 360, close: () => {} });

  it('goes from the notes to a simplified score with its original, and a live frame changes nothing else', async () => {
    const h = engineHost();
    let s = reduce(INITIAL, { type: 'begin', kind: 'score', title: TITLE, scoreFile });
    expect(s.view).toBe('results');
    await h.host.handle(startNotes(file));
    s = feed(s, h.msgs.splice(0));
    expect(s.title).toBe(TITLE);
    expect(s.source).toMatchObject({ kind: 'score', format: 'musicxml' });
    expect(s.imported?.notes).toHaveLength(527);
    expect(noteCount(s)).toBe(527);
    expect(s.corrections).toEqual(file.corrections);

    const l4 = ui({ level: 4 });
    s = reduce(s, { type: 'arrange', arrange: l4 });
    let req: ScoreRequest;
    [s, req] = ask(s, l4);
    [s] = ask(s, ui({}), true);
    await h.host.handle(scoreMsg(file, l4));
    await h.host.handle(scoreMsg(file, PLAIN));
    expect(h.prepared).toHaveLength(1);
    const replies = h.msgs.splice(0);
    s = feed(s, replies.slice(0, 3));
    expect(s.score?.arrangement?.options.level).toBe(4);
    expect(s.scoredWith).toEqual(req);
    expect(s.pending).toHaveLength(1);
    expect(shownXml(s)).toBe(s.score!.musicxml);
    s = reduce(s, { type: 'diff', on: true });
    expect(shownXml(s)).toBeNull();
    s = feed(s, replies.slice(3));
    expect(s.pending).toEqual([]);
    expect(s.base?.score.arrangement?.options.level).toBe(0);
    expect(originalScore(s)).toBe(s.base!.score);
    expect(shownXml(s)).toBe(s.base!.score.musicxml);
    expect(s.score!.summary.notes + s.score!.arrangement!.omitted.length).toBe(s.base!.score.summary.notes);

    const before = s;
    const b = bitmap();
    s = feed(s, [{ type: 'frame', bitmap: b as unknown as ImageBitmap, t: 1.25 }]);
    expect(s.frame).toEqual({ bitmap: b, t: 1.25 });
    for (const k of ['score', 'base', 'imported', 'pending', 'scoredWith', 'view', 'arrange', 'title'] as const) expect(s[k]).toBe(before[k]);
  });

  it('a score error keeps the notes and the request queue empty', async () => {
    let s = reduce(INITIAL, { type: 'begin', kind: 'score', title: TITLE, scoreFile });
    const h = engineHost();
    await h.host.handle(startNotes(file));
    s = feed(s, h.msgs.splice(0));
    [s] = ask(s, ui({ level: 4 }));
    s = feed(s, [{ type: 'error', message: 'score: boom' }]);
    expect(s.scoreError?.message).toBe('score: boom');
    expect(s.error).toBeNull();
    expect(s.imported?.notes).toHaveLength(527);
    expect(s.pending).toEqual([]);
  });

  it('a reply after a failed request is matched to its own request', async () => {
    const h = engineHost();
    let s = reduce(INITIAL, { type: 'begin', kind: 'score', title: TITLE, scoreFile });
    await h.host.handle(startNotes(file));
    s = feed(s, h.msgs.splice(0));
    const l4 = ui({ level: 4 });
    s = reduce(s, { type: 'arrange', arrange: l4 });
    [s] = ask(s, l4);
    [s] = ask(s, ui({}), true);
    await h.host.handle(scoreMsg(file, PLAIN));
    const baseReply = h.scores()[0];
    s = feed(s, [{ type: 'error', message: 'score: level 4 failed' }, ...h.msgs.splice(0)]);
    expect(s.score).toBeNull();
    expect(s.base?.score).toBe(baseReply);
    expect(s.scoreError?.message).toBe('score: level 4 failed');
    expect(s.pending).toEqual([]);
  });
});
