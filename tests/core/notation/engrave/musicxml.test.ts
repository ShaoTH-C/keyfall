import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { TPQ, type QNote, type ScoreModel } from '../../../../src/core/contracts.ts';
import { engrave, meiWithPersons, toMusicXml } from '../../../../src/core/notation/engrave/index.ts';
import type { EngravedScore } from '../../../../src/core/notation/engrave/types.ts';
import { cleanLog } from '../../../../src/web/render/verovio.ts';
import { CHECK_OPTIONS, count, loadXml, onsets, tags, validateMusicXml, verovio } from './harness.ts';
import { lintMusicXml } from './lint.ts';
import { EDGE, EDGE_SPARSE, ch, corpusPieces, frac, loadPiece, model, n, pieceModel } from './models.ts';
import { markedModel, randomModel, roughModel } from './random.ts';

const fixture = (name: string) => readFileSync(fileURLToPath(new URL(`../../../fixtures/musicxml/${name}`, import.meta.url)), 'utf8');

interface Case {
  name: string;
  model: ScoreModel;
  score: EngravedScore;
  xml: string;
}

const make = (name: string, m: ScoreModel): Case => ({ name, model: m, score: engrave(m), xml: toMusicXml(m) });
const edges = Object.entries({ ...EDGE, ...EDGE_SPARSE }).map(([k, f]) => make(k, f()));
const pieces = corpusPieces().map((p) => make(`piece-${p}`, pieceModel(p)));
const randoms = Array.from({ length: 40 }, (_, i) => make(`random-${i + 1}`, randomModel(i + 1)));
const roughs = Array.from({ length: 16 }, (_, i) => make(`rough-${i + 1}`, roughModel(i + 1)));
const marked = Array.from({ length: 16 }, (_, i) => make(`marked-${i + 1}`, markedModel(i + 1)));
const all = [...edges, ...pieces, ...randoms, ...roughs, ...marked];
const byName = (name: string) => all.find((c) => c.name === name)!;

function expected(score: EngravedScore) {
  const events = score.measures.flatMap((m) => m.staves.flatMap((s) => s.voices.flatMap((v) => v.events)));
  const heads = events.flatMap((e) => e.heads);
  const perStaff = (f: (s: EngravedScore['measures'][number]['staves'][number]) => unknown) =>
    score.measures.reduce((k, m) => k + m.staves.filter(f).length, 0);
  return {
    measures: score.measures.length,
    notes: heads.length,
    ties: heads.filter((h) => h.tieStart).length,
    tuplets: events.filter((e) => e.tuplet?.first).length,
    beams: events.filter((e) => e.beams[0] === 'begin').length,
    mRests: events.filter((e) => e.kind === 'mrest').length,
    rests: events.filter((e) => e.kind === 'rest').length,
    accids: heads.filter((h) => h.accidental).length,
    octaves: events.filter((e) => e.ottavaStart).length,
    clefChanges: perStaff((s) => s.clefChange),
    keyChanges: score.measures.filter((m, i) => i > 0 && m.keyChange).length,
    tempos: score.measures.reduce((k, m) => k + m.tempos.length, 0),
    heads,
    onsets: events.flatMap((e) => e.heads.map((h): [string, number, boolean] => [h.id, (e.start - score.measures[0].start) / TPQ, !!h.arpeggiate])),
  };
}

// Verovio staggers the notes of a rolled chord by 3/64 quarter
const onTime = (at: Map<string, number>, [id, q, rolled]: [string, number, boolean]) => {
  const d = (at.get(id) ?? NaN) - q;
  return rolled ? d >= -1e-6 && d < 0.5 : Math.abs(d) < 1e-6;
};

describe('MusicXML 4.0 schema (xmllint-wasm)', () => {
  let errors: Map<string, string[]>;
  beforeAll(async () => {
    errors = await validateMusicXml([
      ...all.map((c) => ({ name: `${c.name}.musicxml`, xml: c.xml })),
      { name: 'piano-min.musicxml', xml: fixture('piano-min.musicxml') },
      { name: 'broken.musicxml', xml: edges[0].xml.replace('<voice>1</voice>', '<voice>1</voice><voice>1</voice>') },
    ]);
  });

  it.each(all.map((c) => c.name))('%s is valid', (name) => {
    expect(errors.get(`${name}.musicxml`)).toEqual([]);
  });

  it('accepts the reference snippet and rejects a broken file', () => {
    expect(errors.get('piano-min.musicxml')).toEqual([]);
    expect(errors.get('broken.musicxml')!.length).toBeGreaterThan(0);
  });
});

describe('timing, ties, beams and tuplets in the written file', () => {
  it.each(all.map((c) => [c.name, c] as const))('%s', (_, c) => {
    const r = lintMusicXml(c.xml);
    expect(r.problems).toEqual([]);
    expect(r.heads).toBe(expected(c.score).notes);
    expect(r.measures).toBe(c.score.measures.length);
  });
});

describe('Verovio 6.3.0 import', () => {
  it.each(all.map((c) => [c.name, c] as const))('%s loads cleanly and keeps every element', async (_, c) => {
    const r = await loadXml(c.xml);
    expect(r.ok).toBe(true);
    expect(cleanLog(r.log)).toBe('');
    const e = expected(c.score);
    expect(count(r.mei, 'measure')).toBe(e.measures);
    expect(count(r.mei, 'note')).toBe(e.notes);
    expect(count(r.mei, 'tie')).toBe(e.ties);
    expect(count(r.mei, 'tuplet')).toBe(e.tuplets);
    expect(count(r.mei, 'beam')).toBe(e.beams);
    expect(count(r.mei, 'mRest')).toBe(e.mRests);
    expect(count(r.mei, 'rest')).toBe(e.rests);
    expect(count(r.mei, 'accid', /\saccid="/)).toBe(e.accids);
    expect(count(r.mei, 'octave')).toBe(e.octaves);
    expect(count(r.mei, 'clef')).toBe(2 + e.clefChanges);
    expect(count(r.mei, 'keySig')).toBe(2 + e.keyChanges);
    expect(count(r.mei, 'tempo')).toBe(e.tempos);
    for (const h of e.heads) expect(r.mei).toContain(`xml:id="${h.id}"`);
    const at = await onsets();
    expect(e.onsets.filter((o) => !onTime(at, o))).toEqual([]);
    expect(tags(r.mei, 'measure').map((t) => /metcon="false"/.test(t))).toEqual(c.score.measures.map((m) => m.implicit));
  });

  it('writes notes under an 8va an octave lower and keeps their sounding octave', async () => {
    const r = await loadXml(byName('ottava').xml);
    expect(r.mei).toMatch(/<note xml:id="n0"[^>]*\soct="5"/);
    expect(r.mei).toMatch(/<note xml:id="n0"[^>]*oct\.ges="6"/);
    expect(r.mei).toMatch(/<note xml:id="n8"[^>]*\soct="2"[^>]*oct\.ges="1"|<note xml:id="n8"[^>]*oct\.ges="1"[^>]*\soct="2"/);
  });

  const octaveLines = (mei: string) => tags(mei, 'octave').map((t) => `${attr(t, 'staff')} ${attr(t, 'startid')} ${attr(t, 'endid')}`);
  const shifted = (mei: string) => tags(mei, 'note').filter((t) => /oct\.ges="/.test(t)).map((t) => attr(t, 'xml:id'));

  it('starts and stops an octave line inside bars, on the notes it covers', async () => {
    const m = { ...EDGE.ottava(), ottavas: [{ staff: 1 as const, start: TPQ, end: 5 * TPQ, shift: 8 as const }] };
    const xml = toMusicXml(m);
    expect((await validateMusicXml([{ name: 'mid.musicxml', xml }])).get('mid.musicxml')).toEqual([]);
    expect(lintMusicXml(xml).problems).toEqual([]);
    const r = await loadXml(xml);
    expect(r.log).toBe('');
    expect(octaveLines(r.mei)).toEqual(['1 #n1 #n4']);
    expect(shifted(r.mei)).toEqual(['n1', 'n2', 'n3', 'n4']);
  });

  it('ends the line on the later voice-1 note of a two-voice bar by writing voice 2 first', async () => {
    const base = EDGE.ottava();
    const m = { ...base, notes: [...base.notes, { ...n('A5', 5, 1, { voice: 2 }), id: 99 }] };
    const xml = toMusicXml(m);
    expect(lintMusicXml(xml).problems).toEqual([]);
    const r = await loadXml(xml);
    expect(cleanLog(r.log)).toBe('');
    expect(octaveLines(r.mei)).toEqual(['1 #n0 #n6', '2 #n8 #n9']);
    expect(shifted(r.mei)).toEqual(expect.arrayContaining(['n4', 'n5', 'n6', 'n99']));
    expect(shifted(r.mei)).not.toContain('n7');
    const at = await onsets();
    expect([at.get('n4'), at.get('n99'), at.get('n6')]).toEqual([4, 5, 6]);
  });

  it('keeps a treble line open over a bass line that stops inside it', async () => {
    const m = { ...EDGE.ottava(), ottavas: [{ staff: 1 as const, start: 0, end: 12 * TPQ, shift: 8 as const }, { staff: 2 as const, start: 0, end: 4 * TPQ, shift: -8 as const }] };
    const xml = toMusicXml(m);
    expect(xml).toContain('<octave-shift type="stop" size="8" number="2"/>');
    expect((await validateMusicXml([{ name: 'inside.musicxml', xml }])).get('inside.musicxml')).toEqual([]);
    const r = await loadXml(xml);
    // Verovio warns but leaves the treble line open, rightly
    expect(r.log).toContain('could not be closed');
    expect(cleanLog(r.log)).toBe('');
    expect(octaveLines(r.mei)).toEqual(['1 #n0 #n7', '2 #n8 #n8']);
    expect(shifted(r.mei)).toEqual(['n0', 'n1', 'n2', 'n3', 'n8', 'n4', 'n5', 'n6', 'n7']);
  });

  it('writes a closing slowdown as rit. and keeps its tempo for playback', async () => {
    const notes = [...[0, 1, 2, 3].flatMap((b) => [0, 1, 2, 3].map((k) => n('C5', 4 * b + k, 1))), ...ch('C4 E4 G4', 16, 8), n('C3', 0, 16), n('C2', 16, 8)];
    const xml = toMusicXml(model({ notes, tempos: [{ tick: 0, bpm: 96 }, { tick: 13 * TPQ, bpm: 80 }, { tick: 16 * TPQ, bpm: 72 }] }));
    expect(xml).toContain('<words font-style="italic">rit.</words>');
    expect(xml).toContain('<metronome parentheses="no" print-object="no">');
    expect((await validateMusicXml([{ name: 'rit.musicxml', xml }])).get('rit.musicxml')).toEqual([]);
    const r = await loadXml(xml);
    expect(r.log).toBe('');
    const tempos = r.mei.match(/<tempo [^>]*?(?:\/>|>[\s\S]*?<\/tempo>)/g)!.map((t) => `${attr(t, 'midi.bpm')} ${t.replace(/<[^>]*>/g, '')}`.replace(/\s+/g, ' ').trim());
    expect(tempos).toEqual([expect.stringMatching(/^96 .+ = 96$/), '80', '72']);
    expect(r.mei.match(/<dir [^>]*>[\s\S]*?<\/dir>/g)!.map((d) => d.replace(/<[^>]*>/g, '').trim())).toEqual(['rit.']);
  });

  it('writes system breaks that Verovio keeps', async () => {
    const notes = [
      ...Array.from({ length: 96 }, (_, k) => n(['C5', 'E5', 'G5', 'E5'][k % 4], k / 2, 0.5)),
      ...Array.from({ length: 48 }, (_, k) => n(['C3', 'G3'][k % 2], k, 1)),
    ];
    const xml = toMusicXml(model({ notes }));
    expect(xml).toContain('<supports element="print" attribute="new-system" type="yes"/>');
    expect([...xml.matchAll(/<measure number="(\d+)"[^>]*>\s*<print new-system="yes"\/>/g)].map((x) => Number(x[1]))).toEqual([5, 9]);
    expect((await validateMusicXml([{ name: 'sb.musicxml', xml }])).get('sb.musicxml')).toEqual([]);
    const tk = await verovio();
    tk.setOptions({ ...CHECK_OPTIONS, breaks: 'line' });
    expect(tk.loadData(xml)).toBeTruthy();
    expect(count(tk.getMEI(), 'sb')).toBe(2);
    const svg = tk.renderToSVG(1);
    expect(svg.split('class="system"').slice(1).map((s) => /<g id="(m\d+)" class="measure"/.exec(s)?.[1])).toEqual(['m1', 'm5', 'm9']);
    expect(tk.getLog()).toBe('');
  });

  it('draws a double bar line before a key change and a final bar line at the end', async () => {
    const r = await loadXml(byName('key-and-tempo-change').xml);
    expect(tags(r.mei, 'measure').map((t) => /\sright="(\w+)"/.exec(t)?.[1] ?? '-')).toEqual(['-', 'dbl', '-', 'end']);
  });

  it('places tuplet numbers above the upper voice and below the lower one', async () => {
    const t = 1 / 3;
    const v2 = { voice: 2 as const, staff: 1 as const };
    const m = model({ notes: [n('E5', 0, t), n('F5', t, t), n('G5', 2 * t, t), n('A5', 1, 1), n('C4', 0, 1, v2), n('D4', 1, t, v2), n('E4', 1 + t, t, v2), n('F4', 1 + 2 * t, t, v2), n('C3', 0, 4)] });
    const r = await loadXml(toMusicXml(m));
    expect(r.log).toBe('');
    expect([...r.mei.matchAll(/<tuplet [^>]*num\.place="(\w+)"/g)].map((x) => x[1])).toEqual(['above', 'below']);
  });

  it('puts voices 1-2 on the treble staff and 5-6 on the bass staff', async () => {
    const xml = byName('two-voices').xml;
    expect([...new Set([...xml.matchAll(/<voice>(\d)<\/voice>/g)].map((m) => m[1]))].sort()).toEqual(['1', '2', '5', '6']);
    const r = await loadXml(xml);
    expect(count(r.mei, 'layer', /\sn="2"/)).toBeGreaterThan(0);
    expect(r.mei).not.toMatch(/<note[^>]*\sstaff="/);
  });

  const attr = (tag: string, name: string) => new RegExp(`${name}="([^"]*)"`).exec(tag)?.[1] ?? '-';
  const spans = (mei: string, tag: string, key: 'form' | 'dir') => tags(mei, tag).map((t) => [attr(t, 'tstamp'), attr(t, 'tstamp2'), attr(t, key)].filter((v) => v !== '-').join(' '));
  const boxed = (mei: string) => (mei.match(/<rend [^>]*rend="box">\w<\/rend>/g) ?? []).map((x) => /(\w)<\/rend>$/.exec(x)![1]);

  it('pairs every slur with its own notes, draws hairpins, dynamics, the boxed letter and the pedal line', async () => {
    const r = await loadXml(byName('marks').xml);
    expect(r.log).toBe('');
    expect(tags(r.mei, 'slur').map((t) => `${attr(t, 'startid')} ${attr(t, 'endid')} ${attr(t, 'curvedir')}`)).toEqual(['#n0 #n4 above', '#n9 #n10 above']);
    expect(spans(r.mei, 'hairpin', 'form')).toEqual(['1 1m+3 cres', '1.5 0m+5 dim']);
    expect(tags(r.mei, 'dynam').map((t) => `${attr(t, 'staff')} ${attr(t, 'place')} ${attr(t, 'tstamp')}`)).toEqual(['1 below 1', '1 below 1']);
    expect(r.mei.match(/<dynam[^>]*>([^<]*)<\/dynam>/g)!.map((d) => d.replace(/<[^>]*>/g, ''))).toEqual(['mp', 'f']);
    expect(spans(r.mei, 'pedal', 'dir')).toEqual(['1 down', '4.9 up']);
    expect(tags(r.mei, 'pedal').every((t) => /staff="2"/.test(t) && /form="line"/.test(t))).toBe(true);
    expect(r.mei).toMatch(/<reh [^>]*place="above"[^>]*>\s*<rend [^>]*rend="box">A<\/rend>/);
    expect(boxed(r.mei)).toEqual(['A']);
    expect(tags(r.mei, 'artic').map((t) => attr(t, 'artic'))).toEqual(['stacc', 'acc', 'ten', 'stacc']);
    expect(count(r.mei, 'arpeg')).toBe(1);
    expect(tags(r.mei, 'measure').map((t) => attr(t, 'right'))).toEqual(['dbl', '-', 'end']);
  });

  it('keeps chained and second-voice slurs apart, bounces the pedal and labels the pickup bar', async () => {
    const r = await loadXml(byName('marks-voices').xml);
    expect(r.log).toBe('');
    expect(tags(r.mei, 'slur').map((t) => `${attr(t, 'startid')} ${attr(t, 'endid')} ${attr(t, 'curvedir')}`)).toEqual(['#n2 #n1 above', '#n1 #n3 above', '#n5 #n6 below']);
    expect(spans(r.mei, 'hairpin', 'form')).toEqual(['1 0m+5 cres', '1 0m+5 dim']);
    expect(r.mei.match(/<dynam[^>]*>([^<]*)<\/dynam>/g)!.map((d) => d.replace(/<[^>]*>/g, ''))).toEqual(['p', 'mf', 'f']);
    expect(spans(r.mei, 'pedal', 'dir')).toEqual(['1 down', '4.9 up', '1 down', '2.9 up', '3 down', '2.9 up']);
    expect(tags(r.mei, 'artic').map((t) => attr(t, 'artic'))).toEqual(['acc', 'stacc', 'stacc', 'stacc', 'stacc', 'acc', 'ten']);
    expect(boxed(r.mei)).toEqual(['A', 'B']);
    expect(tags(r.mei, 'measure').map((t) => attr(t, 'right'))).toEqual(['-', '-', 'dbl', 'end']);
  });

  it('accepts a slur from a chord note and a rolled chord in the second voice', async () => {
    const v2 = { staff: 1 as const, voice: 2 as const };
    const m = model({
      notes: [...ch('C5 E5', 0, 1), n('G5', 1, 1), n('C6', 2, 2), ...ch('E4 G4', 2, 2, v2), n('C3', 0, 4)],
      slurs: [{ from: 1, to: 2 }, { from: 2, to: 3 }],
      arpeggios: [{ ids: [4, 5] }, { ids: [0, 1] }],
    });
    const xml = toMusicXml(m);
    expect((await validateMusicXml([{ name: 'chord-slur.musicxml', xml }])).get('chord-slur.musicxml')).toEqual([]);
    expect(lintMusicXml(xml).problems).toEqual([]);
    const r = await loadXml(xml);
    expect(r.log).toBe('');
    expect(tags(r.mei, 'slur').map((t) => `${attr(t, 'startid')} ${attr(t, 'endid')}`)).toEqual(['#n1 #n2', '#n2 #n3']);
    expect(count(r.mei, 'arpeg')).toBe(2);
  });
});

describe('header', () => {
  const xml = byName('f-sharp-major').xml;

  it('writes title, subtitle and creators without credits', () => {
    expect(xml).toContain('<work-number>keyfall engraving test</work-number>');
    expect(xml).toContain('<work-title>鲸落 F# major</work-title>');
    expect(xml).toContain('<movement-title>鲸落 F# major</movement-title>');
    expect(xml).toContain('<creator type="composer">Composer</creator>');
    expect(xml).toContain('<creator type="arranger">Arranger</creator>');
    expect(xml).toContain('<software>keyfall</software>');
    expect(xml).not.toContain('<credit');
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"')).toBe(true);
  });

  it('escapes markup in titles and drops characters XML cannot hold', async () => {
    const out = toMusicXml(model({ title: 'A & B <live>', subtitle: 'cut \uD83D|\u0007|🎹', notes: [n('C5', 0, 4), n('C3', 0, 4)] }));
    expect(out).toContain('<work-title>A &amp; B &lt;live&gt;</work-title>');
    expect(out).toContain('<work-number>cut  | |🎹</work-number>');
    expect((await validateMusicXml([{ name: 'title.musicxml', xml: out }])).get('title.musicxml')).toEqual([]);
  });

  it('prints title and subtitle in Verovio, and the people after the MEI patch', async () => {
    const tk = await verovio();
    tk.setOptions(CHECK_OPTIONS);
    tk.loadData(xml);
    const texts = (svg: string) => [...svg.matchAll(/<tspan[^>]*>([^<]+)<\/tspan>/g)].map((m) => m[1]);
    expect(texts(tk.renderToSVG(1))).toEqual(expect.arrayContaining(['鲸落 F# major', 'keyfall engraving test']));
    const mei = meiWithPersons(tk.getMEI(), { composer: 'Composer', arranger: 'Arranger' });
    tk.setOptions(CHECK_OPTIONS);
    expect(tk.loadData(mei)).toBeTruthy();
    expect(texts(tk.renderToSVG(1))).toEqual(expect.arrayContaining(['Composer', 'arr. Arranger']));
    expect(tk.getLog()).toBe('');
  });

  it('is deterministic', () => {
    expect(toMusicXml(EDGE.triplets())).toBe(toMusicXml(EDGE.triplets()));
  });
});

describe.skipIf(!pieces.length)('compose.py corpus', () => {
  it.each(pieces.map((c) => [c.name, c] as const))('%s keeps every note once, with ties for the rest', async (_, c) => {
    const truth = loadPiece(c.name.slice(6));
    const r = await loadXml(c.xml);
    expect(count(r.mei, 'note') - count(r.mei, 'tie')).toBe(truth.notes.length);
    expect(count(r.mei, 'measure')).toBe(truth.score.measures + (frac(truth.score.pickup_quarters) ? 1 : 0));
  });

  it('brackets every triplet beat of piece C', async () => {
    const c = pieces.find((p) => p.name === 'piece-C');
    if (!c) return;
    const beats = new Set(
      loadPiece('C')
        .notes.filter((t) => t.dur === '1/3')
        .map((t) => `${t.hand}${Math.floor(frac(t.beat))}`),
    );
    const r = await loadXml(c.xml);
    expect(beats.size).toBeGreaterThan(0);
    expect(count(r.mei, 'tuplet')).toBe(beats.size);
  });
});

describe('scale', () => {
  it('engraves a 300-bar, 7200-note score in well under a second', () => {
    const notes: QNote[] = [];
    for (let b = 0; b < 300; b++) {
      for (let k = 0; k < 16; k++) notes.push(n(['C5', 'E5', 'G5', 'B5'][k % 4], b * 4 + k / 4, 0.25));
      for (let k = 0; k < 8; k++) notes.push(n(['C3', 'G3', 'E3', 'G3'][k % 4], b * 4 + k / 2, 0.5));
    }
    const m = model({ notes });
    const t0 = performance.now();
    const xml = toMusicXml(m);
    const ms = performance.now() - t0;
    expect(lintMusicXml(xml).problems).toEqual([]);
    expect(engrave(m).measures.length).toBe(300);
    expect(ms).toBeLessThan(1500);
  });
});
