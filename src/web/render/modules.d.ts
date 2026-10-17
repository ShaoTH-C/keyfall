// @types/pdfkit is older than pdfkit 0.20

declare module 'pdfkit/output' {
  export function toBytes(doc: unknown): Promise<Uint8Array>;
}

declare module 'pdfkit/standard-fonts/TimesRoman' {
  const font: object;
  export default font;
}
declare module 'pdfkit/standard-fonts/TimesBold' {
  const font: object;
  export default font;
}
declare module 'pdfkit/standard-fonts/TimesItalic' {
  const font: object;
  export default font;
}
declare module 'pdfkit/standard-fonts/TimesBoldItalic' {
  const font: object;
  export default font;
}

declare module 'svg-to-pdfkit' {
  export default function svgToPdf(doc: unknown, svg: string, x: number, y: number, options: Record<string, unknown>): void;
}

declare module 'fontkit' {
  export function create(bytes: Uint8Array, postscriptName?: string): { hasGlyphForCodePoint(cp: number): boolean };
}
