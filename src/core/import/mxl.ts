import { unzipSync } from 'fflate';
import { child, childrenNamed, decodeXml, parseRoot } from './xml.ts';

const CONTAINER = 'META-INF/container.xml';
const MAX_BYTES = 64 * 1024 * 1024;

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
  let path: string | undefined;
  if (container) {
    const rootfiles = child(parseRoot(decodeXml(container), CONTAINER), 'rootfiles');
    path = rootfiles && childrenNamed(rootfiles, 'rootfile')[0]?.attributes['full-path'];
  }
  if (!path) {
    path = [...seen.keys()].find((name) => !name.startsWith('META-INF/') && /\.(musicxml|xml)$/i.test(name));
    if (path) warnings.push(`the .mxl archive names no score: read ${path}`);
  }
  if (!path) throw new Error('the .mxl archive holds no MusicXML score');
  const size = seen.get(path);
  if (size === undefined) throw new Error(`the .mxl archive names ${path}, which it does not contain`);
  if (size > MAX_BYTES) throw new Error(`the score in the .mxl archive is too large (${Math.round(size / 1048576)} MB)`);
  return unzip(bytes, (name) => name === path, new Map())[path];
}
