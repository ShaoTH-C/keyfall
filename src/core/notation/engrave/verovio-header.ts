// PgHead::GenerateFromMEIHeader in Verovio 6.3.0 prints only titleStmt/composer, so the MEI is patched and reloaded
import { escapeXml } from './xml.ts';

export function meiWithPersons(mei: string, persons: { composer?: string; arranger?: string }): string {
  const lines = [persons.composer?.trim(), persons.arranger?.trim() && `arr. ${persons.arranger.trim()}`].filter((s): s is string => !!s);
  if (!lines.length || !mei.includes('</titleStmt>')) return mei;
  return mei.replace('</titleStmt>', () => `${lines.map((s) => `<composer>${escapeXml(s)}</composer>`).join('')}</titleStmt>`);
}
