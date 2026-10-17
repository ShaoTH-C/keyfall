import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { validateXML } from 'xmllint-wasm';

const fixtures = fileURLToPath(new URL('../../../fixtures/musicxml/', import.meta.url));

let schemaFiles: { musicxml: string; xml: string; xlink: string } | undefined;

function schemas() {
  schemaFiles ??= {
    musicxml: readFileSync(fixtures + 'musicxml.xsd', 'utf8')
      .replace('http://www.musicxml.org/xsd/xml.xsd', 'xml.xsd')
      .replace('http://www.musicxml.org/xsd/xlink.xsd', 'xlink.xsd'),
    xml: readFileSync(fixtures + 'xml.xsd', 'utf8'),
    xlink: readFileSync(fixtures + 'xlink.xsd', 'utf8'),
  };
  return schemaFiles;
}

export interface Doc {
  name: string;
  xml: string;
}

export async function validateMusicXml(docs: Doc[]): Promise<Map<string, string[]>> {
  const s = schemas();
  const r = await validateXML({
    xml: docs.map((d) => ({ fileName: d.name, contents: d.xml })),
    schema: [{ fileName: 'musicxml.xsd', contents: s.musicxml }],
    preload: [
      { fileName: 'xml.xsd', contents: s.xml },
      { fileName: 'xlink.xsd', contents: s.xlink },
    ],
    initialMemoryPages: 4096,
    maxMemoryPages: 16384,
  });
  const out = new Map<string, string[]>(docs.map((d) => [d.name, []]));
  for (const e of r.errors) {
    const name = e.loc?.fileName ?? docs.find((d) => e.rawMessage.startsWith(d.name))?.name ?? docs[0].name;
    out.get(name)?.push(e.rawMessage);
  }
  return out;
}

export function containerSchema(): string {
  return readFileSync(fixtures + 'container.xsd', 'utf8');
}

export interface Toolkit {
  setOptions(o: Record<string, unknown>): void;
  loadData(data: string): boolean;
  loadZipDataBuffer(data: ArrayBuffer): boolean;
  getMEI(o?: Record<string, unknown>): string;
  getLog(): string;
  getPageCount(): number;
  renderToSVG(page: number): string;
  renderToMIDI(): string;
  renderToTimemap(o?: Record<string, unknown>): { qstamp: number; on?: string[] }[];
}

let toolkit: Promise<Toolkit> | undefined;

export function verovio(): Promise<Toolkit> {
  toolkit ??= (async () => {
    // not literals, verovio ships no types
    const wasm: string = 'verovio/wasm';
    const esm: string = 'verovio/esm';
    const { default: createModule } = await import(wasm);
    const { VerovioToolkit, enableLogToBuffer } = await import(esm);
    const mod = await createModule();
    enableLogToBuffer(true, mod);
    return new VerovioToolkit(mod) as Toolkit;
  })();
  return toolkit;
}

export const CHECK_OPTIONS = {
  pageWidth: 2100,
  pageHeight: 2970,
  pageMarginTop: 150,
  pageMarginBottom: 150,
  pageMarginLeft: 150,
  pageMarginRight: 150,
  scale: 40,
  footer: 'none',
  header: 'auto',
  breaks: 'auto',
  font: 'Leipzig',
  xmlIdSeed: 1,
};

export interface Loaded {
  ok: boolean;
  log: string;
  mei: string;
  pages: number;
}

export async function loadXml(xml: string): Promise<Loaded> {
  const tk = await verovio();
  tk.setOptions(CHECK_OPTIONS);
  const ok = Boolean(tk.loadData(xml));
  return { ok, log: tk.getLog(), mei: ok ? tk.getMEI() : '', pages: ok ? tk.getPageCount() : 0 };
}

export async function onsets(): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (const e of (await verovio()).renderToTimemap({ includeRests: false })) for (const id of e.on ?? []) out.set(id, e.qstamp);
  return out;
}

export function count(mei: string, tag: string, attr?: RegExp): number {
  const all = mei.match(new RegExp(`<${tag}[\\s/>][^>]*`, 'g')) ?? [];
  return attr ? all.filter((s) => attr.test(s)).length : all.length;
}

export function tags(mei: string, tag: string): string[] {
  return mei.match(new RegExp(`<${tag}[\\s/>][^>]*`, 'g')) ?? [];
}
