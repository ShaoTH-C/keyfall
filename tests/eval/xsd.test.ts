import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { checkXml, loadSchemas } from '../../tools/eval/xsd.ts';

const MAIN = `<?xml version="1.0" encoding="UTF-8"?>
<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:x="urn:extra">
  <xs:import namespace="urn:extra" schemaLocation="http://example.org/schemas/extra.xsd"/>
  <xs:element name="score">
    <xs:complexType>
      <xs:sequence>
        <xs:element name="note" maxOccurs="unbounded">
          <xs:complexType><xs:attribute name="pitch" type="xs:integer" use="required"/></xs:complexType>
        </xs:element>
      </xs:sequence>
      <xs:attribute ref="x:tag"/>
    </xs:complexType>
  </xs:element>
</xs:schema>`;
const EXTRA = `<?xml version="1.0" encoding="UTF-8"?>
<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:extra"><xs:attribute name="tag" type="xs:string"/></xs:schema>`;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'keyfall-xsd-'));
fs.writeFileSync(path.join(dir, 'musicxml.xsd'), MAIN);
fs.writeFileSync(path.join(dir, 'extra.xsd'), EXTRA);
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const good = '<?xml version="1.0" encoding="UTF-8"?><score xmlns:x="urn:extra" x:tag="a"><note pitch="60"/><note pitch="64"/></score>';
const bad = '<?xml version="1.0" encoding="UTF-8"?><score><note pitch="sixty"/></score>';
const broken = '<?xml version="1.0" encoding="UTF-8"?><score><note pitch="60"></score>';

describe('MusicXML checks', () => {
  it('loads the main schema first and points remote imports at local files', () => {
    const s = loadSchemas(dir);
    expect(s?.map((f) => f.fileName)).toEqual(['musicxml.xsd', 'extra.xsd']);
    expect(s?.[0].contents).toContain('schemaLocation="extra.xsd"');
    expect(loadSchemas(path.join(dir, 'missing'))).toBeNull();
  });

  it('validates several documents in one run and attributes errors', async () => {
    const r = await checkXml(
      [
        { name: 'good', xml: good },
        { name: 'bad', xml: bad },
      ],
      loadSchemas(dir),
    );
    expect(r.get('good')).toEqual({ mode: 'xsd', valid: true, errors: [] });
    expect(r.get('bad')?.valid).toBe(false);
    expect(r.get('bad')?.errors.join(' ')).toMatch(/sixty/);
  });

  it('falls back to well-formedness without a schema', async () => {
    const r = await checkXml(
      [
        { name: 'good', xml: good },
        { name: 'broken', xml: broken },
      ],
      null,
    );
    expect(r.get('good')).toMatchObject({ mode: 'well-formed', valid: true });
    expect(r.get('broken')?.valid).toBe(false);
  });
});
