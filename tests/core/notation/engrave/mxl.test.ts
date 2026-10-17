import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { validateXML } from 'xmllint-wasm';
import { toMusicXml } from '../../../../src/core/notation/engrave/index.ts';
import { toMxl } from '../../../../src/core/notation/engrave/mxl.ts';
import { CHECK_OPTIONS, containerSchema, count, loadXml, verovio } from './harness.ts';
import { EDGE } from './models.ts';

const xml = toMusicXml(EDGE['f-sharp-major']());
const mxl = toMxl(xml);
const u16 = (at: number) => mxl[at] | (mxl[at + 1] << 8);

describe('.mxl container', () => {
  it('starts with an uncompressed mimetype entry without extra field', () => {
    expect([...mxl.subarray(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]);
    expect(u16(8)).toBe(0);
    const nameLength = u16(26);
    expect(u16(28)).toBe(0);
    expect(strFromU8(mxl.subarray(30, 30 + nameLength))).toBe('mimetype');
    const size = mxl[18] | (mxl[19] << 8) | (mxl[20] << 16) | (mxl[21] << 24);
    expect(strFromU8(mxl.subarray(30 + nameLength, 30 + nameLength + size))).toBe('application/vnd.recordare.musicxml');
  });

  it('holds the score and a container that names it', async () => {
    const files = unzipSync(mxl);
    expect(Object.keys(files)).toEqual(['mimetype', 'META-INF/container.xml', 'score.musicxml']);
    expect(strFromU8(files['score.musicxml'])).toBe(xml);
    const container = strFromU8(files['META-INF/container.xml']);
    expect(container).toContain('full-path="score.musicxml"');
    const r = await validateXML({
      xml: [{ fileName: 'container.xml', contents: container }],
      schema: [{ fileName: 'container.xsd', contents: containerSchema() }],
    });
    expect(r.errors).toEqual([]);
  });

  it('opens in Verovio like the plain file', async () => {
    const plain = await loadXml(xml);
    const tk = await verovio();
    tk.setOptions(CHECK_OPTIONS);
    const copy = mxl.slice().buffer;
    expect(tk.loadZipDataBuffer(copy)).toBeTruthy();
    expect(tk.getLog()).toBe('');
    const mei = tk.getMEI();
    expect(count(mei, 'measure')).toBe(count(plain.mei, 'measure'));
    expect(count(mei, 'note')).toBe(count(plain.mei, 'note'));
  });
});
