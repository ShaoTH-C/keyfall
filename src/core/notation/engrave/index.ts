// Verovio 6.3.0 needs staff 1 first, <backup> before every switch, explicit beams and accidentals, typed rests
import type { ChordSymbol, ScoreModel } from '../../contracts.ts';
import { TPQ } from '../../contracts.ts';
import { KIND_TEXT } from '../harmony/templates.ts';
import { engrave, type EngraveOptions } from './layout.ts';
import { gcd, noteValue, type Meter } from './meter.ts';
import type { EngravedDirection, EngravedEvent, EngravedMeasure, EngravedScore, EngravedTempo } from './types.ts';
import { XmlWriter } from './xml.ts';

export { engrave, type EngraveOptions } from './layout.ts';
export { meiWithPersons } from './verovio-header.ts';
export type * from './types.ts';

export function toMusicXml(model: ScoreModel, opts: EngraveOptions = {}): string {
  return writeScore(model, engrave(model, opts));
}

// Verovio floors a fractional <offset>, so divisions grow until all are whole
function placeHarmony(model: ScoreModel, score: EngravedScore): { perMeasure: ChordSymbol[][]; divisions: number } {
  const ms = score.measures;
  const perMeasure = ms.map((): ChordSymbol[] => []);
  let g = TPQ / score.divisions;
  const syms = (model.harmony ?? [])
    .filter((h) => Number.isFinite(h.tick))
    .map((h) => ({ ...h, tick: Math.max(ms[0].start, Math.round(h.tick)) }))
    .sort((a, b) => a.tick - b.tick);
  let i = 0;
  for (const h of syms) {
    while (i < ms.length && ms[i].end <= h.tick) i++;
    if (i === ms.length) break;
    const list = perMeasure[i];
    if (list.length && list[list.length - 1].tick === h.tick) continue;
    const lane = ms[i].staves[0].voices[0]?.events ?? [];
    const e = lane.find((ev) => h.tick < ev.end) ?? lane[lane.length - 1];
    if (!e) continue;
    g = gcd(g, h.tick - e.start);
    list.push(h);
  }
  return { perMeasure, divisions: TPQ / g };
}

function writeScore(model: ScoreModel, engraved: EngravedScore): string {
  const { perMeasure, divisions } = placeHarmony(model, engraved);
  const score = divisions === engraved.divisions ? engraved : { ...engraved, divisions };
  const x = new XmlWriter();
  x.raw('<?xml version="1.0" encoding="UTF-8" standalone="no"?>');
  x.raw('<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">');
  x.open('score-partwise', { version: '4.0' });
  const title = model.title?.trim();
  const subtitle = model.subtitle?.trim();
  // Verovio and MuseScore both take the subtitle from movement-number or work-number
  if (title || subtitle) {
    x.open('work');
    if (subtitle) x.leaf('work-number', subtitle);
    if (title) x.leaf('work-title', title);
    x.close('work');
  }
  if (title) x.leaf('movement-title', title);
  x.open('identification');
  if (model.composer?.trim()) x.leaf('creator', model.composer.trim(), { type: 'composer' });
  if (model.arranger?.trim()) x.leaf('creator', model.arranger.trim(), { type: 'arranger' });
  x.open('encoding');
  x.leaf('software', 'keyfall');
  x.empty('supports', { element: 'accidental', type: 'yes' });
  x.empty('supports', { element: 'beam', type: 'yes' });
  x.empty('supports', { element: 'print', attribute: 'new-page', type: 'no' });
  x.empty('supports', { element: 'print', attribute: 'new-system', type: score.measures.some((m) => m.newSystem) ? 'yes' : 'no' });
  x.close('encoding');
  x.close('identification');

  x.open('part-list');
  x.open('score-part', { id: 'P1' });
  x.leaf('part-name', 'Piano', { 'print-object': 'no' });
  x.open('score-instrument', { id: 'P1-I1' });
  x.leaf('instrument-name', 'Piano');
  x.leaf('instrument-sound', 'keyboard.piano');
  x.close('score-instrument');
  x.open('midi-instrument', { id: 'P1-I1' });
  x.leaf('midi-channel', 1);
  x.leaf('midi-program', 1);
  x.close('midi-instrument');
  x.close('score-part');
  x.close('part-list');

  x.open('part', { id: 'P1' });
  score.measures.forEach((m, i) => writeMeasure(x, m, score, i === 0, score.measures[i + 1], perMeasure[i]));
  x.close('part');
  x.close('score-partwise');
  return x.toString();
}

function writeMeasure(x: XmlWriter, m: EngravedMeasure, score: EngravedScore, first: boolean, next: EngravedMeasure | undefined, chords: ChordSymbol[]): void {
  const div = (ticks: number) => (ticks * score.divisions) / TPQ;
  x.open('measure', { number: m.number, implicit: m.implicit ? 'yes' : undefined, id: `m${m.number}` });
  if (m.newSystem) x.empty('print', { 'new-system': 'yes' });

  const clefs = m.staves.filter((s) => first || s.clefChange);
  if (first || m.keyChange || clefs.length) {
    x.open('attributes');
    if (first) x.leaf('divisions', score.divisions);
    if (first || m.keyChange) {
      x.open('key');
      if (m.cancel !== undefined) x.leaf('cancel', m.cancel);
      x.leaf('fifths', m.fifths);
      x.leaf('mode', m.mode);
      x.close('key');
    }
    if (first) {
      x.open('time');
      x.leaf('beats', score.meter.num);
      x.leaf('beat-type', score.meter.den);
      x.close('time');
      x.leaf('staves', 2);
      x.leaf('part-symbol', 'brace');
    }
    for (const s of clefs) {
      x.open('clef', { number: s.staff });
      x.leaf('sign', s.clef);
      x.leaf('line', s.clef === 'G' ? 2 : 4);
      x.close('clef');
    }
    x.close('attributes');
  }

  let pos = m.start;
  for (const st of m.staves) {
    for (const v of st.voice2First ? [...st.voices].reverse() : st.voices) {
      if (pos > m.start) {
        x.open('backup');
        x.leaf('duration', div(pos - m.start));
        x.close('backup');
        pos = m.start;
      }
      const voice = v.voice + (st.staff === 2 ? 4 : 0);
      const primary = v.voice === 1;
      const tempos = st.staff === 1 && primary ? [...m.tempos] : [];
      const harmony = st.staff === 1 && primary ? [...chords] : [];
      const dirs = primary ? [...st.directions] : [];
      v.events.forEach((e, ei) => {
        const last = ei === v.events.length - 1;
        if (ei === 0 && primary && st.staff === 1 && m.rehearsal) writeRehearsal(x, m.rehearsal);
        while (tempos.length && tempos[0].tick < e.end) writeTempo(x, tempos.shift()!, score.meter, div, e);
        while (harmony.length && (harmony[0].tick < e.end || last)) writeHarmony(x, harmony.shift()!, div, e);
        while (dirs.length && (dirs[0].tick < e.end || last)) writeDirection(x, dirs.shift()!, st.staff, div, e);
        if (e.ottavaStart) writeOctaveShift(x, st.staff, e.ottavaStart, false);
        writeEvent(x, e, st.staff, voice, div);
        if (e.ottavaStop) writeOctaveShift(x, st.staff, e.ottavaStop, true);
        pos = e.end;
      });
    }
  }

  const style = !next ? 'light-heavy' : next.keyChange || next.rehearsal ? 'light-light' : undefined;
  if (style) {
    x.open('barline', { location: 'right' });
    x.leaf('bar-style', style);
    x.close('barline');
  }
  x.close('measure');
}

// next to <sound tempo> Verovio would read the words as a tempo mark
function writeTempo(x: XmlWriter, t: EngravedTempo, meter: Meter, div: (t: number) => number, at: EngravedEvent): void {
  const unit = noteValue(meter.beat) ?? { type: 'quarter' as const, dots: 0 };
  const offset = () => {
    if (t.tick > at.start) x.leaf('offset', div(t.tick - at.start));
    x.leaf('staff', 1);
  };
  if (t.words) {
    x.open('direction', { placement: 'above' });
    x.open('direction-type');
    x.leaf('words', t.words, { 'font-style': 'italic' });
    x.close('direction-type');
    offset();
    x.close('direction');
  }
  x.open('direction', { placement: 'above' });
  x.open('direction-type');
  x.open('metronome', { parentheses: 'no', 'print-object': t.hidden || t.words ? 'no' : undefined });
  x.leaf('beat-unit', unit.type);
  if (unit.dots) x.empty('beat-unit-dot');
  x.leaf('per-minute', Math.round((t.bpm * TPQ) / meter.beat));
  x.close('metronome');
  x.close('direction-type');
  offset();
  x.empty('sound', { tempo: Math.round(t.bpm * 100) / 100 });
  x.close('direction');
}

function writeHarmony(x: XmlWriter, h: ChordSymbol, div: (t: number) => number, at: EngravedEvent): void {
  x.open('harmony');
  x.open('root');
  x.leaf('root-step', h.root.step);
  if (h.root.alter) x.leaf('root-alter', h.root.alter);
  x.close('root');
  x.leaf('kind', h.kind, { text: KIND_TEXT[h.kind] });
  if (h.bass) {
    x.open('bass');
    x.leaf('bass-step', h.bass.step);
    if (h.bass.alter) x.leaf('bass-alter', h.bass.alter);
    x.close('bass');
  }
  if (h.tick > at.start) x.leaf('offset', div(h.tick - at.start));
  x.leaf('staff', 1);
  x.close('harmony');
}

function writeRehearsal(x: XmlWriter, label: string): void {
  x.open('direction', { placement: 'above' });
  x.open('direction-type');
  x.leaf('rehearsal', label, { enclosure: 'rectangle' });
  x.close('direction-type');
  x.leaf('staff', 1);
  x.close('direction');
}

function writeDirection(x: XmlWriter, d: EngravedDirection, staff: number, div: (t: number) => number, at: EngravedEvent): void {
  x.open('direction', { placement: 'below' });
  x.open('direction-type');
  if (d.kind === 'dynamic') {
    x.open('dynamics');
    x.empty(d.level);
    x.close('dynamics');
  } else if (d.kind === 'wedge') x.empty('wedge', { type: d.type, number: d.number });
  else x.empty('pedal', { type: d.type, line: 'yes' });
  x.close('direction-type');
  if (d.tick > at.start) x.leaf('offset', div(d.tick - at.start));
  x.leaf('staff', staff);
  x.close('direction');
}

function writeOctaveShift(x: XmlWriter, staff: number, shift: 8 | -8, stop: boolean): void {
  x.open('direction', { placement: shift > 0 ? 'above' : 'below' });
  x.open('direction-type');
  // MusicXML names the written displacement, 8va is "down"
  x.empty('octave-shift', { type: stop ? 'stop' : shift > 0 ? 'down' : 'up', size: 8, number: staff });
  x.close('direction-type');
  x.leaf('staff', staff);
  x.close('direction');
}

function writeEvent(x: XmlWriter, e: EngravedEvent, staff: number, voice: number, div: (t: number) => number): void {
  const duration = div(e.end - e.start);
  if (e.kind === 'skip') {
    x.open('forward');
    x.leaf('duration', duration);
    x.leaf('voice', voice);
    x.leaf('staff', staff);
    x.close('forward');
    return;
  }
  const typeAndTuplet = (accidental?: () => void) => {
    if (e.type) x.leaf('type', e.type);
    for (let i = 0; i < e.dots; i++) x.empty('dot');
    accidental?.();
    if (e.tuplet) {
      x.open('time-modification');
      x.leaf('actual-notes', e.tuplet.actual);
      x.leaf('normal-notes', e.tuplet.normal);
      if (e.type !== e.tuplet.normalType) x.leaf('normal-type', e.tuplet.normalType);
      x.close('time-modification');
    }
  };
  const placement = voice % 4 === 2 ? 'below' : 'above';
  const tupletNotation = () => {
    const t = e.tuplet;
    if (t?.first) x.empty('tuplet', { type: 'start', bracket: t.bracket ? 'yes' : 'no', placement });
    if (t?.last) x.empty('tuplet', { type: 'stop' });
  };
  if (e.kind !== 'chord') {
    x.open('note', { id: e.id });
    x.empty('rest', e.kind === 'mrest' ? { measure: 'yes' } : undefined);
    x.leaf('duration', duration);
    x.leaf('voice', voice);
    typeAndTuplet();
    x.leaf('staff', staff);
    if (e.tuplet?.first || e.tuplet?.last) {
      x.open('notations');
      tupletNotation();
      x.close('notations');
    }
    x.close('note');
    return;
  }
  e.heads.forEach((h, i) => {
    // MusicXML's color type is uppercase hex
    x.open('note', { id: h.id, color: h.color?.toUpperCase() });
    if (i > 0) x.empty('chord');
    x.open('pitch');
    x.leaf('step', h.spelling.step);
    if (h.spelling.alter) x.leaf('alter', h.spelling.alter);
    x.leaf('octave', h.spelling.octave);
    x.close('pitch');
    x.leaf('duration', duration);
    if (h.tieStop) x.empty('tie', { type: 'stop' });
    if (h.tieStart) x.empty('tie', { type: 'start' });
    x.leaf('voice', voice);
    typeAndTuplet(() => {
      if (h.accidental) x.leaf('accidental', h.accidental, { cautionary: h.cautionary ? 'yes' : undefined });
    });
    if (e.stem) x.leaf('stem', e.stem);
    x.leaf('staff', staff);
    if (i === 0) e.beams.forEach((b, level) => x.leaf('beam', b, { number: level + 1 }));
    const tuplet = i === 0 && (e.tuplet?.first || e.tuplet?.last);
    // Verovio draws one for every note that carries it
    const artics = i === 0 ? e.articulations : undefined;
    const fermata = i === 0 && e.fermata;
    if (h.tieStop || h.tieStart || tuplet || h.slurStops?.length || h.slurStarts?.length || artics?.length || fermata || h.arpeggiate) {
      x.open('notations');
      if (h.tieStop) x.empty('tied', { type: 'stop' });
      if (h.tieStart) x.empty('tied', { type: 'start' });
      for (const num of h.slurStops ?? []) x.empty('slur', { type: 'stop', number: num });
      for (const num of h.slurStarts ?? []) x.empty('slur', { type: 'start', number: num, placement });
      if (tuplet) tupletNotation();
      if (artics?.length) {
        x.open('articulations');
        for (const a of artics) x.empty(a);
        x.close('articulations');
      }
      if (fermata) x.empty('fermata', { type: staff === 2 ? 'inverted' : 'upright' });
      if (h.arpeggiate) x.empty('arpeggiate');
      x.close('notations');
    }
    x.close('note');
  });
}
