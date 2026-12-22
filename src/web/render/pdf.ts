// Verovio lays text out with Times metrics, so Latin text stays in Times

import { isWinAnsi, nonWinAnsi } from './text.ts';

export interface TextFont {
  bytes: Uint8Array;
  postscriptName?: string;
}

// fontkit throws when a single font comes with a name
function faceName(f: TextFont): string | undefined {
  const b = f.bytes;
  const ttc = b.length > 4 && b[0] === 0x74 && b[1] === 0x74 && b[2] === 0x63 && b[3] === 0x66;
  return ttc ? f.postscriptName : undefined;
}

export interface PdfInput {
  pages: string[];
  title: string;
  music: Uint8Array;
  textFonts: TextFont[];
}

export interface PdfOutput {
  bytes: Uint8Array;
  warnings: string[];
}

export type PdfFontProblem = 'needs-font' | 'missing-glyphs';

export class PdfFontError extends Error {
  readonly code: PdfFontProblem;
  readonly chars: string;
  constructor(code: PdfFontProblem, chars: string) {
    super(code === 'needs-font' ? `text outside WinAnsi needs a Unicode font: ${chars}` : `no text font has glyphs for: ${chars}`);
    this.code = code;
    this.chars = chars;
  }
}

const textFamily = (i: number) => `KeyfallText${i}`;
const TEXT_FAMILY = /KeyfallText\d+/;

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) => {
    if (e[0] !== '#') return ENTITIES[e.toLowerCase()];
    return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
  });
}

function escapeXml(s: string): string {
  return s.replace(/[<>&]/g, (c) => (c === '<' ? '&lt;' : c === '>' ? '&gt;' : '&amp;'));
}

const TSPAN = /<tspan([^>]*)>([^<]*)<\/tspan>/g;

export function textNeedingFont(svg: string): string {
  let out = '';
  for (const m of svg.matchAll(TSPAN)) {
    if (!m[1].includes('Leipzig')) out += nonWinAnsi(decodeEntities(m[2]));
  }
  return nonWinAnsi(out);
}

export function routeText(svg: string, familyFor: (ch: string) => string): string {
  return svg.replace(TSPAN, (all, attrs: string, raw: string) => {
    const text = decodeEntities(raw);
    if (attrs.includes('Leipzig') || !nonWinAnsi(text)) return all;
    let runs = '';
    let run = '';
    let fam = '';
    for (const ch of text) {
      const f = familyFor(ch);
      if (f !== fam && run) {
        runs += `<tspan font-family="${fam}">${escapeXml(run)}</tspan>`;
        run = '';
      }
      fam = f;
      run += ch;
    }
    if (run) runs += `<tspan font-family="${fam}">${escapeXml(run)}</tspan>`;
    return `<tspan${attrs.replace(/\sfont-family="[^"]*"/, '')}>${runs}</tspan>`;
  });
}

interface PdfDoc {
  registerFont(name: string, src: Uint8Array, family?: string): PdfDoc;
  addPage(options: Record<string, unknown>): PdfDoc;
  end(): void;
  page: { width: number; height: number };
}

interface Kit {
  PDFDocument: new (options: Record<string, unknown>) => PdfDoc;
  toBytes(doc: PdfDoc): Promise<Uint8Array>;
  svgToPdf(doc: PdfDoc, svg: string, x: number, y: number, options: Record<string, unknown>): void;
  hasGlyphs(font: TextFont): (cp: number) => boolean;
}

let kit: Promise<Kit> | null = null;

function loadKit(): Promise<Kit> {
  kit ??= (async () => {
    const [pdfkit, output, svgToPdf, fontkit, roman, bold, italic, boldItalic] = await Promise.all([
      import('pdfkit'),
      import('pdfkit/output'),
      import('svg-to-pdfkit'),
      import('fontkit'),
      import('pdfkit/standard-fonts/TimesRoman'),
      import('pdfkit/standard-fonts/TimesBold'),
      import('pdfkit/standard-fonts/TimesItalic'),
      import('pdfkit/standard-fonts/TimesBoldItalic'),
    ]);
    const lib = pdfkit as unknown as { PDFDocument: Kit['PDFDocument']; registerStdFonts?: (...fonts: unknown[]) => void };
    // only the browser build needs this
    lib.registerStdFonts?.(roman.default, bold.default, italic.default, boldItalic.default);
    return {
      PDFDocument: lib.PDFDocument,
      toBytes: output.toBytes,
      svgToPdf: svgToPdf.default,
      hasGlyphs: (f) => {
        const font = fontkit.create(f.bytes, faceName(f));
        return (cp) => font.hasGlyphForCodePoint(cp);
      },
    };
  })();
  return kit;
}

function timesFor(bold: boolean, italic: boolean): string {
  if (bold) return italic ? 'Times-BoldItalic' : 'Times-Bold';
  return italic ? 'Times-Italic' : 'Times-Roman';
}

export async function buildPdf(input: PdfInput): Promise<PdfOutput> {
  const need = nonWinAnsi(input.pages.map(textNeedingFont).join(''));
  if (need && !input.textFonts.length) throw new PdfFontError('needs-font', need);
  const k = await loadKit();
  const covers = need ? input.textFonts.map((f) => k.hasGlyphs(f)) : [];
  const fontIndex = (ch: string) => covers.findIndex((has) => has(ch.codePointAt(0) as number));
  const missing = [...need].filter((ch) => !/\s/u.test(ch) && fontIndex(ch) < 0).join('');
  if (missing) throw new PdfFontError('missing-glyphs', missing);
  const familyFor = (ch: string) => {
    const cp = ch.codePointAt(0) as number;
    if (isWinAnsi(cp) && !covers[0]?.(cp)) return 'Times';
    const i = fontIndex(ch);
    return i < 0 ? 'Times' : textFamily(i);
  };

  const doc = new k.PDFDocument({
    size: 'A4',
    margin: 0,
    autoFirstPage: false,
    font: null,
    info: { Title: input.title, Creator: 'keyfall' },
  });
  const out = k.toBytes(doc);
  doc.registerFont('Leipzig', input.music);
  if (need) input.textFonts.forEach((f, i) => doc.registerFont(textFamily(i), f.bytes, faceName(f)));
  const warnings: string[] = [];
  for (const svg of input.pages) {
    doc.addPage({ size: 'A4', margin: 0 });
    k.svgToPdf(doc, need ? routeText(svg, familyFor) : svg, 0, 0, {
      width: doc.page.width,
      height: doc.page.height,
      preserveAspectRatio: 'xMidYMid meet',
      fontCallback: (family: string, bold: boolean, italic: boolean) => {
        const text = TEXT_FAMILY.exec(family);
        if (text) return text[0];
        if (family.includes('Leipzig')) return 'Leipzig';
        return timesFor(bold, italic);
      },
      warningCallback: (w: string) => warnings.push(w),
    });
  }
  doc.end();
  return { bytes: await out, warnings };
}
