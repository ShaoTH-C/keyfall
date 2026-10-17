export interface SmfEvent {
  tick: number;
  // order within a tick
  rank: number;
  data: number[];
}

const RANK = { meta: 0, off: 1, cc: 2, program: 3, on: 4 } as const;

const utf8 = new TextEncoder();

export function vlq(n: number): number[] {
  const out = [n & 0x7f];
  for (n = Math.floor(n / 128); n > 0; n = Math.floor(n / 128)) out.unshift((n & 0x7f) | 0x80);
  return out;
}

export function meta(tick: number, type: number, bytes: ArrayLike<number>): SmfEvent {
  return { tick, rank: RANK.meta, data: [0xff, type, ...vlq(bytes.length), ...Array.from(bytes)] };
}

export const trackName = (tick: number, name: string) => meta(tick, 0x03, utf8.encode(name));

export function tempo(tick: number, bpm: number): SmfEvent {
  const us = Math.min(0xffffff, Math.max(1, Math.round(60e6 / bpm)));
  return meta(tick, 0x51, [(us >> 16) & 255, (us >> 8) & 255, us & 255]);
}

export const timeSignature = (tick: number, num: number, den: number) =>
  meta(tick, 0x58, [num, Math.round(Math.log2(den)), 24, 8]);

export const keySignature = (tick: number, fifths: number, minor: boolean) => meta(tick, 0x59, [fifths & 255, minor ? 1 : 0]);

export const program = (tick: number, channel: number, p: number): SmfEvent => ({ tick, rank: RANK.program, data: [0xc0 | channel, p] });

export const noteOn = (tick: number, channel: number, key: number, velocity: number): SmfEvent => ({
  tick,
  rank: RANK.on,
  data: [0x90 | channel, key, Math.min(127, Math.max(1, Math.round(velocity)))],
});

export const noteOff = (tick: number, channel: number, key: number): SmfEvent => ({ tick, rank: RANK.off, data: [0x80 | channel, key, 64] });

const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const be16 = (n: number) => [(n >>> 8) & 255, n & 255];

export function writeSmf(ppq: number, tracks: SmfEvent[][], endTick = 0): Uint8Array {
  const chunks: number[][] = [[0x4d, 0x54, 0x68, 0x64, ...be32(6), ...be16(1), ...be16(tracks.length), ...be16(ppq)]];
  for (const events of tracks) {
    const sorted = events.map((e, i) => ({ e, i })).sort((a, b) => a.e.tick - b.e.tick || a.e.rank - b.e.rank || a.i - b.i);
    const body: number[] = [];
    let last = 0;
    for (const { e } of sorted) {
      for (const b of vlq(e.tick - last)) body.push(b);
      for (const b of e.data) body.push(b);
      last = e.tick;
    }
    body.push(...vlq(Math.max(0, endTick - last)), 0xff, 0x2f, 0x00);
    chunks.push([0x4d, 0x54, 0x72, 0x6b, ...be32(body.length)], body);
  }
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}
