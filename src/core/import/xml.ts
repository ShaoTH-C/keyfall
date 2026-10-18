import { parseXml, XmlElement, XmlError } from '@rgrove/parse-xml';

// the DTD is never loaded and some exporters write HTML entity names
const LATIN1 =
  'nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest ' +
  'Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig ' +
  'agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml';
const ENTITIES = new Map(LATIN1.split(' ').map((name, i) => [name, String.fromCharCode(160 + i)]));
const EXTRA: [string, number][] = [
  ['ndash', 0x2013],
  ['mdash', 0x2014],
  ['lsquo', 0x2018],
  ['rsquo', 0x2019],
  ['ldquo', 0x201c],
  ['rdquo', 0x201d],
  ['bull', 0x2022],
  ['hellip', 0x2026],
  ['euro', 0x20ac],
  ['trade', 0x2122],
  ['flat', 0x266d],
  ['natural', 0x266e],
  ['sharp', 0x266f],
];
for (const [name, code] of EXTRA) ENTITIES.set(name, String.fromCharCode(code));

function decoder(label: string): TextDecoder | null {
  try {
    return new TextDecoder(label);
  } catch (e) {
    if (e instanceof RangeError) return null;
    throw e;
  }
}

export function decodeXml(bytes: Uint8Array): string {
  const [a, b, c] = bytes;
  if (a === 0xef && b === 0xbb && c === 0xbf) return new TextDecoder('utf-8').decode(bytes.subarray(3));
  if (a === 0xff && b === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (a === 0xfe && b === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  if (a === 0x3c && b === 0) return new TextDecoder('utf-16le').decode(bytes);
  if (a === 0 && b === 0x3c) return new TextDecoder('utf-16be').decode(bytes);
  const head = String.fromCharCode(...bytes.subarray(0, 256));
  const declared = /^\s*<\?xml[^>]*encoding\s*=\s*["']([A-Za-z0-9._:-]+)["']/.exec(head)?.[1];
  // declared UTF-16 without a BOM or zero bytes is really 8-bit
  const named = declared && !/^utf-?(8|16)/i.test(declared) ? decoder(declared) : null;
  return (named ?? new TextDecoder('utf-8')).decode(bytes);
}

export function parseRoot(text: string, what: string): XmlElement {
  let root: XmlElement | null;
  try {
    root = parseXml(text, { ignoreUndefinedEntities: true, resolveUndefinedEntity: (ref) => ENTITIES.get(ref.slice(1, -1)) }).root;
  } catch (e) {
    if (e instanceof XmlError) throw new Error(`${what} is not well-formed XML (truncated or damaged): ${e.message}`);
    if (e instanceof RangeError) throw new Error(`${what} is not well-formed XML (truncated or damaged): elements nested too deeply`);
    throw e;
  }
  if (!root) throw new Error(`${what} has no root element`);
  return root;
}

export const elements = (e: XmlElement): XmlElement[] => e.children.filter((c): c is XmlElement => c instanceof XmlElement);

export const childrenNamed = (e: XmlElement, name: string): XmlElement[] => elements(e).filter((c) => c.name === name);

export function child(e: XmlElement | undefined, name: string): XmlElement | undefined {
  if (!e) return undefined;
  for (const c of e.children) if (c instanceof XmlElement && c.name === name) return c;
  return undefined;
}

export function textOf(e: XmlElement | undefined, name?: string): string | undefined {
  const el = name ? child(e, name) : e;
  const t = el?.text.trim();
  return t ? t : undefined;
}

// "c. 120" gives 120
export function numberOf(e: XmlElement | undefined, name?: string): number | undefined {
  const m = /[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/i.exec(textOf(e, name) ?? '');
  const x = m ? Number(m[0]) : NaN;
  return Number.isFinite(x) ? x : undefined;
}

export function numberAttr(e: XmlElement | undefined, name: string): number | undefined {
  const v = e?.attributes[name];
  if (v === undefined || v.trim() === '') return undefined;
  const x = Number(v);
  return Number.isFinite(x) ? x : undefined;
}
