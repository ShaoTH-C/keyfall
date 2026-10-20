import type { Articulation, DynamicLevel, Spelling } from '../../contracts.ts';
import type { Meter, NoteType } from './meter.ts';

export type Accidental = 'sharp' | 'natural' | 'flat' | 'double-sharp' | 'flat-flat';
export type BeamValue = 'begin' | 'continue' | 'end' | 'forward hook' | 'backward hook';
export type ClefSign = 'G' | 'F';

export interface Head {
  qid: number;
  pitch: number;
  spelling: Spelling;
  tieStart: boolean;
  tieStop: boolean;
  accidental?: Accidental;
  cautionary?: boolean;
  id: string;
  color?: string;
  slurStarts?: number[];
  slurStops?: number[];
  arpeggiate?: boolean;
}

export interface TupletMark {
  actual: number;
  normal: number;
  normalType: NoteType;
  start: number;
  end: number;
  first: boolean;
  last: boolean;
  bracket: boolean;
}

export interface EngravedEvent {
  kind: 'chord' | 'rest' | 'skip' | 'mrest';
  start: number;
  end: number;
  type?: NoteType;
  dots: number;
  heads: Head[];
  tuplet?: TupletMark;
  beams: BeamValue[];
  stem?: 'up' | 'down';
  id?: string;
  articulations?: Articulation[];
  fermata?: boolean;
  ottavaStart?: 8 | -8;
  ottavaStop?: 8 | -8;
}

export interface EngravedVoice {
  voice: 1 | 2;
  events: EngravedEvent[];
}

export type EngravedDirection =
  | { kind: 'dynamic'; tick: number; level: DynamicLevel }
  | { kind: 'wedge'; tick: number; type: 'crescendo' | 'diminuendo' | 'stop'; number: number }
  | { kind: 'pedal'; tick: number; type: 'start' | 'stop' };

export interface EngravedStaff {
  staff: 1 | 2;
  voices: EngravedVoice[];
  clef: ClefSign;
  clefChange: boolean;
  voice2First?: boolean;
  directions: EngravedDirection[];
}

export interface EngravedTempo {
  tick: number;
  bpm: number;
  words?: string;
  hidden?: boolean;
}

export interface EngravedMeasure {
  index: number;
  number: number;
  implicit: boolean;
  start: number;
  end: number;
  // metre positions are measured from here, end - bar in a pickup
  barStart: number;
  fifths: number;
  mode: 'major' | 'minor';
  keyChange: boolean;
  cancel?: number;
  tempos: EngravedTempo[];
  rehearsal?: string;
  newSystem?: boolean;
  staves: [EngravedStaff, EngravedStaff];
}

export interface EngravedScore {
  meter: Meter;
  divisions: number;
  measures: EngravedMeasure[];
  warnings: string[];
}
