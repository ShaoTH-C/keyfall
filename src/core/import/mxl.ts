import { unzipSync } from 'fflate';
import { child, childrenNamed, decodeXml, parseRoot } from './xml.ts';

const CONTAINER = 'META-INF/container.xml';
const MAX_BYTES = 64 * 1024 * 1024;
const SCORE = /\.(musicxml|xml)$/i;
const NOT_SCORE = /(?:^|\/)(?:META-INF\/|__MACOSX\/|\._)/;

function unzip(bytes: Uint8Array, want: (name: string) => boolean, seen: Map<string, number>): Record<string, Uint8Array> {
  try {
    return unzipSync(bytes, {
      filter: (f) => {
        seen.set(f.name, f.originalSize);
        return want(f.name) && f.originalSize <= MAX_BYTES;
      },
    });
  } catch (e) {
    throw new Error(`damaged .mxl archive: ${(e as Error).message}`);
  }
}

export function readMxl(bytes: Uint8Array, warnings: string[]): Uint8Array {
  const seen = new Map<string, number>();
  const container = unzip(bytes, (name) => name === CONTAINER, seen)[CONTAINER];
  let named: string | undefined;
  if (container) {
    const rootfiles = child(parseRoot(decodeXml(container), CONTAINER), 'rootfiles');
    const listed = (rootfiles ? childrenNamed(rootfiles, 'rootfile') : []).map((r) => ({
      path: (r.attributes['full-path'] ?? '').replace(/^\.?\//, ''),
      type: r.attributes['media-type'] ?? '',
    }));
    named = (listed.find((r) => /musicxml/i.test(r.type) || SCORE.test(r.path)) ?? listed[0])?.path || undefined;
  }
  const path = named !== undefined && seen.has(named) ? named : [...seen.keys()].find((name) => SCORE.test(name) && !NOT_SCORE.test(name));
  if (!path) throw new Error(named ? `the .mxl archive names ${named}, which it does not contain` : 'the .mxl archive holds no MusicXML score');
  if (path !== named) warnings.push(named ? `the .mxl archive names ${named}, which it does not contain: read ${path}` : `the .mxl archive names no score: read ${path}`);
  const size = seen.get(path)!;
  if (size > MAX_BYTES) throw new Error(`the score in the .mxl archive is too large (${Math.round(size / 1048576)} MB)`);
  return unzip(bytes, (name) => name === path, new Map())[path];
}
