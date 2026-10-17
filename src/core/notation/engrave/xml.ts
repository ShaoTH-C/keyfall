type Attrs = Record<string, string | number | undefined>;

// forbidden in XML 1.0, as character references too
const INVALID = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF\uD800-\uDFFF]/gu;

export function escapeXml(s: string): string {
  return s
    .replace(INVALID, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function attrs(a?: Attrs): string {
  if (!a) return '';
  let out = '';
  for (const k in a) if (a[k] !== undefined) out += ` ${k}="${escapeXml(String(a[k]))}"`;
  return out;
}

export class XmlWriter {
  private lines: string[] = [];
  private pad = '';

  raw(line: string): void {
    this.lines.push(this.pad + line);
  }

  open(tag: string, a?: Attrs): void {
    this.raw(`<${tag}${attrs(a)}>`);
    this.pad += '  ';
  }

  close(tag: string): void {
    this.pad = this.pad.slice(2);
    this.raw(`</${tag}>`);
  }

  leaf(tag: string, text: string | number, a?: Attrs): void {
    this.raw(`<${tag}${attrs(a)}>${escapeXml(String(text))}</${tag}>`);
  }

  empty(tag: string, a?: Attrs): void {
    this.raw(`<${tag}${attrs(a)}/>`);
  }

  toString(): string {
    return this.lines.join('\n') + '\n';
  }
}
