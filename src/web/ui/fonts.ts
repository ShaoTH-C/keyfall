interface LocalFontData {
  postscriptName: string;
  fullName: string;
  blob(): Promise<Blob>;
}

type QueryLocalFonts = (options?: { postscriptNames?: string[] }) => Promise<LocalFontData[]>;

export type FontGroup = 'cjk' | 'korean' | 'symbol';

// TrueType only, PDFKit garbles CJK CFF fonts (foliojs/pdfkit#1357)
// SimSun first because Chrome on Windows shows the title in it
// no Chinese system font has a ♯, hence the symbol group
const CANDIDATES: Record<FontGroup, string[]> = {
  cjk: ['SimSun', 'MicrosoftYaHei', 'DengXian-Regular', 'SimHei', 'STSongti-SC-Regular', 'Songti-SC-Regular', 'PingFangSC-Regular', 'NotoSerifCJKsc-Regular', 'NotoSansCJKsc-Regular'],
  korean: ['MalgunGothic', 'AppleSDGothicNeo-Regular', 'NanumGothic', 'NotoSansKR-Regular'],
  symbol: ['SegoeUISymbol', 'MS-Gothic', 'YuGothic-Regular', 'ArialUnicodeMS', 'AppleSymbols', 'NotoSansSymbols2-Regular', 'DejaVuSans'],
};

export interface FontCandidate {
  postscriptName: string;
  fullName: string;
  group: FontGroup;
  read(): Promise<ArrayBuffer | null>;
}

export type FontQuery = { ok: true; fonts: FontCandidate[] } | { ok: false; reason: 'unsupported' | 'denied' | 'none' };

export function charGroup(ch: string): FontGroup {
  const cp = ch.codePointAt(0) as number;
  if ((cp >= 0x1100 && cp <= 0x11ff) || (cp >= 0x3130 && cp <= 0x318f) || (cp >= 0xac00 && cp <= 0xd7af)) return 'korean';
  if ((cp >= 0x2e80 && cp <= 0x9fff) || (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xff00 && cp <= 0xffef) || (cp >= 0x20000 && cp <= 0x3ffff)) return 'cjk';
  return 'symbol';
}

export function hasCffOutlines(bytes: ArrayBuffer): boolean {
  const v = new DataView(bytes);
  const tag = (at: number) => String.fromCharCode(v.getUint8(at), v.getUint8(at + 1), v.getUint8(at + 2), v.getUint8(at + 3));
  if (tag(0) === 'OTTO') return true;
  if (tag(0) !== 'ttcf') return false;
  const n = v.getUint32(8);
  for (let i = 0; i < n; i++) if (tag(v.getUint32(12 + 4 * i)) === 'OTTO') return true;
  return false;
}

export function canQueryFonts(): boolean {
  return typeof (globalThis as { queryLocalFonts?: unknown }).queryLocalFonts === 'function';
}

// needs a click, it can show a permission prompt
export async function queryTitleFonts(): Promise<FontQuery> {
  const query = (globalThis as { queryLocalFonts?: QueryLocalFonts }).queryLocalFonts;
  if (!query) return { ok: false, reason: 'unsupported' };
  let found: LocalFontData[];
  try {
    found = await query({ postscriptNames: Object.values(CANDIDATES).flat() });
  } catch (e) {
    if (e instanceof DOMException && (e.name === 'NotAllowedError' || e.name === 'SecurityError')) return { ok: false, reason: 'denied' };
    throw e;
  }
  const byName = new Map(found.map((f) => [f.postscriptName, f]));
  const fonts: FontCandidate[] = [];
  for (const group of ['cjk', 'korean', 'symbol'] as const) {
    for (const ps of CANDIDATES[group]) {
      const f = byName.get(ps);
      if (!f) continue;
      fonts.push({
        postscriptName: ps,
        fullName: f.fullName,
        group,
        read: async () => {
          const bytes = await (await f.blob()).arrayBuffer();
          return bytes.byteLength < 16 || hasCffOutlines(bytes) ? null : bytes;
        },
      });
    }
  }
  return fonts.length ? { ok: true, fonts } : { ok: false, reason: 'none' };
}

export function pickFont(fonts: FontCandidate[], missing: string, tried: ReadonlySet<string>): FontCandidate | null {
  const left = fonts.filter((f) => !tried.has(f.postscriptName));
  const want = charGroup([...missing][0] ?? 'a');
  return left.find((f) => f.group === want) ?? left.find((f) => f.group === 'symbol') ?? left[0] ?? null;
}
