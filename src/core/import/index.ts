import type { ImportScore } from '../contracts.ts';
import { importMidi } from './midi.ts';
import { readMxl } from './mxl.ts';
import { importMusicXml } from './musicxml.ts';
import { decodeXml } from './xml.ts';

export { onGridShare, TRUST_SHARE } from './midi.ts';

type Kind = 'midi' | 'mxl' | 'xml';

const tag = (b: Uint8Array, at: number) => String.fromCharCode(...b.subarray(at, at + 4));

export function detectFormat(bytes: Uint8Array, name: string): Kind | null {
  if (tag(bytes, 0) === 'MThd' || (tag(bytes, 0) === 'RIFF' && tag(bytes, 8) === 'RMID')) return 'midi';
  if (bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 3 || bytes[2] === 5)) return 'mxl';
  if (/<(score-partwise|score-timewise|opus)[\s>/]/.test(decodeXml(bytes.subarray(0, 4096)))) return 'xml';
  if (/\.(midi?|kar|smf|rmi)$/i.test(name)) return 'midi';
  if (/\.mxl$/i.test(name)) return 'mxl';
  if (/\.(musicxml|xml)$/i.test(name)) return 'xml';
  return null;
}

// RMID: the SMF sits in the RIFF 'data' chunk
function smf(bytes: Uint8Array): Uint8Array {
  if (tag(bytes, 0) !== 'RIFF') return bytes;
  for (let at = 12; at + 8 <= bytes.length; ) {
    const size = (bytes[at + 4] | (bytes[at + 5] << 8) | (bytes[at + 6] << 16) | (bytes[at + 7] << 24)) >>> 0;
    if (tag(bytes, at) === 'data') return bytes.subarray(at + 8, at + 8 + size);
    at += 8 + size + (size & 1);
  }
  throw new Error('RIFF MIDI file without a data chunk');
}

export const importScore: ImportScore = (bytes, name, opts) => {
  if (!bytes.length) throw new Error('the file is empty');
  const kind = detectFormat(bytes, name);
  if (kind === 'midi') return importMidi(smf(bytes));
  if (kind === 'xml') return importMusicXml(decodeXml(bytes), opts?.omr);
  if (kind === 'mxl') {
    const warnings: string[] = [];
    const score = importMusicXml(decodeXml(readMxl(bytes, warnings)), opts?.omr);
    score.hints.warnings.unshift(...warnings);
    return score;
  }
  throw new Error(`${name || 'the file'} is not a MIDI or MusicXML file (.mid, .musicxml, .xml, .mxl)`);
};
