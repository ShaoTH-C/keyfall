export interface MidiEvent {
  tick: number;
  status: number;
  type?: number;
  data: Uint8Array;
}

export interface MidiNote {
  pitch: number;
  velocity: number;
  channel: number;
  start: number;
  end: number;
}

export interface MidiTrack {
  name: string;
  events: MidiEvent[];
  notes: MidiNote[];
}

export interface MidiFile {
  format: number;
  ppq: number;
  tracks: MidiTrack[];
  tempos: { tick: number; usPerQuarter: number; bpm: number }[];
  timeSignatures: { tick: number; num: number; den: number }[];
  keySignatures: { tick: number; fifths: number; minor: boolean }[];
}

const utf8 = new TextDecoder();

export function readMidi(bytes: Uint8Array): MidiFile {
  let p = 0;
  const u8 = () => {
    if (p >= bytes.length) throw new Error('truncated MIDI file');
    return bytes[p++];
  };
  const u16 = () => (u8() << 8) | u8();
  const u32 = () => ((u8() << 24) | (u8() << 16) | (u8() << 8) | u8()) >>> 0;
  const vlq = () => {
    let n = 0;
    for (let i = 0; i < 4; i++) {
      const b = u8();
      n = n * 128 + (b & 0x7f);
      if (!(b & 0x80)) return n;
    }
    throw new Error('bad variable-length quantity');
  };
  const tag = () => String.fromCharCode(u8(), u8(), u8(), u8());

  if (tag() !== 'MThd') throw new Error('not a MIDI file');
  const headerLength = u32();
  const format = u16();
  const count = u16();
  const division = u16();
  if (division & 0x8000) throw new Error('SMPTE time division is not supported');
  p += headerLength - 6;

  const file: MidiFile = { format, ppq: division, tracks: [], tempos: [], timeSignatures: [], keySignatures: [] };
  // alien chunks (Yamaha XFIH) do not count as tracks
  while (file.tracks.length < count && p + 8 <= bytes.length) {
    const id = tag();
    const length = u32();
    const end = p + length;
    if (id !== 'MTrk') {
      p = end;
      continue;
    }
    const track: MidiTrack = { name: '', events: [], notes: [] };
    const open = new Map<number, MidiNote[]>();
    let tick = 0;
    let running = 0;
    while (p < end) {
      tick += vlq();
      let status = bytes[p];
      if (status & 0x80) p++;
      else if (running) status = running;
      else throw new Error('running status without a status byte');
      if (status === 0xff) {
        const type = u8();
        const len = vlq();
        const data = bytes.subarray(p, p + len);
        p += len;
        track.events.push({ tick, status, type, data });
        if (type === 0x03 && !track.name) track.name = utf8.decode(data);
        if (type === 0x51 && len === 3) {
          const us = (data[0] << 16) | (data[1] << 8) | data[2];
          file.tempos.push({ tick, usPerQuarter: us, bpm: 60e6 / us });
        }
        if (type === 0x58 && len >= 2) file.timeSignatures.push({ tick, num: data[0], den: 2 ** data[1] });
        if (type === 0x59 && len === 2) file.keySignatures.push({ tick, fifths: (data[0] << 24) >> 24, minor: data[1] === 1 });
        continue;
      }
      if (status === 0xf0 || status === 0xf7) {
        const len = vlq();
        track.events.push({ tick, status, data: bytes.subarray(p, p + len) });
        p += len;
        continue;
      }
      running = status;
      const kind = status & 0xf0;
      const size = kind === 0xc0 || kind === 0xd0 ? 1 : 2;
      const data = bytes.subarray(p, p + size);
      p += size;
      track.events.push({ tick, status, data });
      const channel = status & 0x0f;
      const key = channel * 128 + data[0];
      if (kind === 0x90 && data[1] > 0) {
        const note = { pitch: data[0], velocity: data[1], channel, start: tick, end: tick };
        const list = open.get(key);
        if (list) list.push(note);
        else open.set(key, [note]);
        track.notes.push(note);
      } else if (kind === 0x80 || kind === 0x90) {
        const note = open.get(key)?.shift();
        if (note) note.end = tick;
      }
    }
    p = end;
    file.tracks.push(track);
  }
  return file;
}
