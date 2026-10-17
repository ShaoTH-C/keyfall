import fs from 'node:fs';
import path from 'node:path';
import { validateXML, memoryPages } from 'xmllint-wasm';
import { repoPath } from './truth.ts';

export interface SchemaFile {
  fileName: string;
  contents: string;
}

export interface XmlCheck {
  mode: 'xsd' | 'well-formed';
  valid: boolean;
  errors: string[];
}

export const defaultSchemaDir = (): string => repoPath('tests', 'fixtures', 'musicxml');

export function loadSchemas(dir = defaultSchemaDir()): SchemaFile[] | null {
  if (!fs.existsSync(dir)) return null;
  const names = fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.xsd'));
  if (!names.length) return null;
  const main = names.find((n) => /^musicxml\.xsd$/i.test(n)) ?? names.find((n) => !/^(xml|xlink)\.xsd$/i.test(n)) ?? names[0];
  const local = new Set(names);
  // the schema imports xml.xsd and xlink.xsd by URL, xmllint-wasm has no network
  const relink = (xsd: string) => xsd.replace(/schemaLocation="[^"]*\/([^"/]+\.xsd)"/g, (m, base: string) => (local.has(base) ? `schemaLocation="${base}"` : m));
  return [main, ...names.filter((n) => n !== main)].map((fileName) => ({ fileName, contents: relink(fs.readFileSync(path.join(dir, fileName), 'utf8')) }));
}

export async function checkXml(docs: { name: string; xml: string }[], schemas: SchemaFile[] | null): Promise<Map<string, XmlCheck>> {
  const out = new Map<string, XmlCheck>();
  if (!docs.length) return out;
  const files = docs.map((d, i) => ({ fileName: `doc${i}.xml`, contents: d.xml }));
  const opts = {
    xml: files,
    initialMemoryPages: 64 * memoryPages.MiB,
    maxMemoryPages: memoryPages.GiB,
  };
  const r = schemas
    ? await validateXML({ ...opts, schema: schemas[0], preload: schemas.slice(1) })
    : await validateXML({ ...opts, normalization: 'format' });
  const errs = new Map<string, string[]>();
  for (const e of r.errors) {
    // entries without a file are the source excerpt and caret of the error before
    const file = e.loc?.fileName ?? /^(doc\d+\.xml)/.exec(e.rawMessage)?.[1];
    if (!file) continue;
    const list = errs.get(file) ?? [];
    list.push(e.message || e.rawMessage);
    errs.set(file, list);
  }
  const unexplained = !r.valid && errs.size === 0;
  docs.forEach((d, i) => {
    const list = errs.get(`doc${i}.xml`) ?? [];
    out.set(d.name, { mode: schemas ? 'xsd' : 'well-formed', valid: !unexplained && list.length === 0, errors: unexplained ? [r.rawOutput.slice(0, 500)] : list.slice(0, 10) });
  });
  return out;
}
