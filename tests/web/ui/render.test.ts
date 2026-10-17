import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildPdf, PdfFontError, routeText, textNeedingFont } from '../../../src/web/render/pdf.ts';
import { nonWinAnsi } from '../../../src/web/render/text.ts';
import { loadToolkit, renderPages } from '../../../src/web/render/verovio.ts';
import type { VerovioToolkit } from '../../../src/web/render/verovio.ts';

const root = new URL('../../../', import.meta.url);
const file = (rel: string) => fileURLToPath(new URL(rel, root));
const vendorBase = new URL('public/vendor/verovio-6.3.0/', root).href;

function piece(title: string): string {
  const note = (step: string, oct: number, staff: number, voice: number) =>
    `<note><pitch><step>${step}</step><octave>${oct}</octave></pitch><duration>4</duration><voice>${voice}</voice><type>whole</type><staff>${staff}</staff></note>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
  <movement-title>${title}</movement-title>
  <part-list><score-part id="P1"><part-name print-object="no">Piano</part-name></score-part></part-list>
  <part id="P1"><measure number="1">
    <attributes><divisions>1</divisions><key><fifths>6</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time>
      <staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes>
    <direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>80</per-minute></metronome></direction-type><staff>1</staff><sound tempo="80"/></direction>
    ${note('A', 4, 1, 1)}<backup><duration>4</duration></backup>${note('C', 3, 2, 5)}
  </measure></part>
</score-partwise>`;
}

describe('vendored Verovio', () => {
  it('is byte-identical to the npm package', () => {
    for (const name of ['verovio-module.mjs', 'verovio.mjs']) {
      const sha = (p: string) => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
      expect(sha(file(`public/vendor/verovio-6.3.0/${name}`))).toBe(sha(file(`node_modules/verovio/dist/${name}`)));
    }
  });
});

describe('renderPages', () => {
  let tk: VerovioToolkit;
  beforeAll(async () => {
    tk = await loadToolkit(vendorBase);
  });

  it('renders screen pages with a viewBox and the title, without the Verovio logo', () => {
    const { svgs } = renderPages(tk, piece('青夏轨迹 ED'), { target: 'screen' });
    expect(svgs).toHaveLength(1);
    expect(svgs[0]).toMatch(/^<svg viewBox="0 0 2100 2970"/);
    expect(svgs[0]).toContain('青夏轨迹 ED');
    expect(svgs[0]).not.toContain('class="pgFoot');
  });

  it('renders print pages in millimetres', () => {
    const { svgs } = renderPages(tk, piece('Etude'), { target: 'print' });
    expect(svgs[0]).toMatch(/^<svg width="2\d\d(\.\d+)?mm" height="2\d\d(\.\d+)?mm"/);
  });

  it('throws with the Verovio log on unreadable input', () => {
    expect(() => renderPages(tk, '<score-partwise><oops', { target: 'screen' })).toThrow(/Verovio/);
  });
});

describe('PDF text routing', () => {
  it('finds characters the standard fonts cannot draw', () => {
    expect(nonWinAnsi('Etude No. 3 – “Café”')).toBe('');
    expect(nonWinAnsi('夜に駆ける - YOASOBI 夜')).toBe('夜に駆ける');
  });

  it('splits routed tspans into per-font runs and leaves music-font tspans alone', () => {
    const svg = '<text><tspan font-size="400px">演示 F♯&amp;</tspan><tspan font-family="Leipzig" font-size="720px"></tspan><tspan font-size="400px"> = 80</tspan></text>';
    expect(textNeedingFont(svg)).toBe('演示♯');
    const routed = routeText(svg, (ch) => (ch === '♯' ? 'KeyfallText1' : 'KeyfallText0'));
    expect(routed).toContain(
      '<tspan font-size="400px"><tspan font-family="KeyfallText0">演示 F</tspan><tspan font-family="KeyfallText1">♯</tspan><tspan font-family="KeyfallText0">&amp;</tspan></tspan>',
    );
    expect(routed).toContain('<tspan font-family="Leipzig" font-size="720px"></tspan>');
    expect(routed).toContain('<tspan font-size="400px"> = 80</tspan>');
  });

  it('decodes character references before deciding', () => {
    expect(textNeedingFont('<tspan>&#x6F14;&amp;</tspan>')).toBe('演');
  });
});

describe('buildPdf', () => {
  let tk: VerovioToolkit;
  const music = new Uint8Array(fs.readFileSync(file('public/vendor/leipzig/Leipzig.ttf')));
  beforeAll(async () => {
    tk = await loadToolkit(vendorBase);
  });

  it('writes a one-page PDF for a Latin title with the music font embedded', async () => {
    const { svgs } = renderPages(tk, piece('Etude'), { target: 'print' });
    const { bytes, warnings } = await buildPdf({ pages: svgs, title: 'Etude', music, textFonts: [] });
    const text = Buffer.from(bytes).toString('latin1');
    expect(text.startsWith('%PDF-')).toBe(true);
    expect(text.match(/\/Type \/Page\b/g)).toHaveLength(1);
    expect(text).toContain('Leipzig');
    expect(text).toContain('/Times-Roman');
    expect(warnings).toEqual([]);
  });

  it('refuses a Chinese title without a text font', async () => {
    const { svgs } = renderPages(tk, piece('青夏轨迹'), { target: 'print' });
    await expect(buildPdf({ pages: svgs, title: '青夏轨迹', music, textFonts: [] })).rejects.toBeInstanceOf(PdfFontError);
  });

  const fonts = 'C:/Windows/Fonts/';
  const hasFonts = fs.existsSync(`${fonts}simhei.ttf`) && fs.existsSync(`${fonts}seguisym.ttf`);
  const font = (name: string, postscriptName?: string) => ({ bytes: new Uint8Array(fs.readFileSync(`${fonts}${name}`)), postscriptName });

  it.skipIf(!hasFonts)('embeds a system CJK font for a Chinese title', async () => {
    const { svgs } = renderPages(tk, piece('青夏轨迹 ED'), { target: 'print' });
    const { bytes } = await buildPdf({ pages: svgs, title: '青夏轨迹 ED', music, textFonts: [font('simhei.ttf')] });
    const text = Buffer.from(bytes).toString('latin1');
    expect(text).toContain('SimHei');
    expect(bytes.length).toBeLessThan(200_000);
  });

  it.skipIf(!hasFonts)('falls through the font chain for a sharp sign that Chinese fonts lack', async () => {
    const { svgs } = renderPages(tk, piece('演示曲（F♯ 大调）'), { target: 'print' });
    const err = await buildPdf({ pages: svgs, title: 'x', music, textFonts: [font('simhei.ttf')] }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PdfFontError);
    expect((err as PdfFontError).chars).toBe('♯');
    const { bytes } = await buildPdf({ pages: svgs, title: 'x', music, textFonts: [font('simhei.ttf', 'SimHei'), font('seguisym.ttf', 'SegoeUISymbol')] });
    const text = Buffer.from(bytes).toString('latin1');
    expect(text).toContain('SimHei');
    expect(text).toContain('SegoeUISymbol');
  });

  it.skipIf(!fs.existsSync(`${fonts}simsun.ttc`))('picks the named face from a .ttc collection', async () => {
    const { svgs } = renderPages(tk, piece('青夏轨迹'), { target: 'print' });
    const { bytes } = await buildPdf({ pages: svgs, title: 'x', music, textFonts: [font('simsun.ttc', 'SimSun')] });
    expect(Buffer.from(bytes).toString('latin1')).toContain('SimSun');
  });
});
