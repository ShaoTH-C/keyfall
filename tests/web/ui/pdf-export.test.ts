import { afterEach, describe, expect, it } from 'vitest';
import { RenderError } from '../../../src/web/render/client.ts';
import type { RenderClient } from '../../../src/web/render/client.ts';
import { charGroup, hasCffOutlines, pickFont, queryTitleFonts } from '../../../src/web/ui/fonts.ts';
import type { FontCandidate } from '../../../src/web/ui/fonts.ts';
import { exportPdf } from '../../../src/web/ui/pdfExport.ts';

const TRUETYPE = Uint8Array.of(0, 1, 0, 0, ...new Array(28).fill(0));
const CFF = Uint8Array.of(0x4f, 0x54, 0x54, 0x4f, ...new Array(28).fill(0));

function stubFonts(names: Record<string, Uint8Array<ArrayBuffer>>): void {
  (globalThis as { queryLocalFonts?: unknown }).queryLocalFonts = async (o: { postscriptNames: string[] }) =>
    o.postscriptNames.filter((n) => n in names).map((n) => ({ postscriptName: n, fullName: n, blob: async () => new Blob([names[n]]) }));
}

function fakeRenderer(covers: Record<string, string>): RenderClient & { added: string[] } {
  const fonts = new Set<string>();
  const added: string[] = [];
  return {
    added,
    get textFonts() {
      return fonts;
    },
    addTextFont(_bytes: ArrayBuffer, ps: string) {
      fonts.add(ps);
      added.push(ps);
    },
    async pdf(_xml: string, title: string) {
      const need = [...title].filter((c) => c.charCodeAt(0) > 0xff);
      if (need.length && !fonts.size) throw new RenderError('needs font', 'needs-font', need.join(''));
      const missing = need.filter((c) => ![...fonts].some((f) => covers[f]?.includes(c))).join('');
      if (missing) throw new RenderError('missing', 'missing-glyphs', missing);
      return { bytes: Uint8Array.of(37, 80, 68, 70), warnings: [] };
    },
  } as unknown as RenderClient & { added: string[] };
}

afterEach(() => {
  delete (globalThis as { queryLocalFonts?: unknown }).queryLocalFonts;
});

describe('font selection', () => {
  it('groups characters by the font family they need', () => {
    expect(charGroup('演')).toBe('cjk');
    expect(charGroup('に')).toBe('cjk');
    expect(charGroup('한')).toBe('korean');
    expect(charGroup('♯')).toBe('symbol');
  });

  it('detects CFF outlines, also inside collections', () => {
    expect(hasCffOutlines(CFF.slice().buffer)).toBe(true);
    const ttc = new Uint8Array(40);
    ttc.set([0x74, 0x74, 0x63, 0x66, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 16]);
    ttc.set([0x4f, 0x54, 0x54, 0x4f], 16);
    expect(hasCffOutlines(ttc.buffer)).toBe(true);
    expect(hasCffOutlines(TRUETYPE.slice().buffer)).toBe(false);
  });

  it('picks a font of the group the missing characters need', () => {
    const f = (postscriptName: string, group: FontCandidate['group']): FontCandidate => ({ postscriptName, fullName: postscriptName, group, read: async () => null });
    const fonts = [f('SimSun', 'cjk'), f('MicrosoftYaHei', 'cjk'), f('SegoeUISymbol', 'symbol')];
    expect(pickFont(fonts, '演', new Set())?.postscriptName).toBe('SimSun');
    expect(pickFont(fonts, '♯', new Set(['SimSun']))?.postscriptName).toBe('SegoeUISymbol');
    expect(pickFont(fonts, '演', new Set(['SimSun', 'MicrosoftYaHei']))?.postscriptName).toBe('SegoeUISymbol');
    expect(pickFont(fonts, '演', new Set(['SimSun', 'MicrosoftYaHei', 'SegoeUISymbol']))).toBeNull();
  });

  it('reports an unsupported browser and skips CFF fonts', async () => {
    expect(await queryTitleFonts()).toEqual({ ok: false, reason: 'unsupported' });
    stubFonts({ SimSun: CFF, SegoeUISymbol: TRUETYPE });
    const q = await queryTitleFonts();
    expect(q.ok).toBe(true);
    if (!q.ok) return;
    expect(q.fonts.map((f) => f.postscriptName)).toEqual(['SimSun', 'SegoeUISymbol']);
    expect(await q.fonts[0].read()).toBeNull();
    expect(await q.fonts[1].read()).not.toBeNull();
  });
});

describe('exportPdf', () => {
  it('adds a CJK font, then a symbol font for a sharp sign', async () => {
    stubFonts({ SimSun: TRUETYPE, SegoeUISymbol: TRUETYPE });
    const r = fakeRenderer({ SimSun: '演示曲（大调）', SegoeUISymbol: '♯' });
    const status: string[] = [];
    const out = await exportPdf(r, '<x/>', '演示曲（F♯ 大调）', { fonts: null }, (s) => status.push(s));
    expect(out.kind).toBe('saved');
    expect(r.added).toEqual(['SimSun', 'SegoeUISymbol']);
    expect(status.some((s) => s.includes('SegoeUISymbol'))).toBe(true);
  });

  it('needs no font for a Latin title', async () => {
    const r = fakeRenderer({});
    expect((await exportPdf(r, '<x/>', 'Etude', { fonts: null }, () => {})).kind).toBe('saved');
    expect(r.added).toEqual([]);
  });

  it('falls back to printing when fonts are denied or missing', async () => {
    (globalThis as { queryLocalFonts?: unknown }).queryLocalFonts = async () => {
      throw new DOMException('denied', 'NotAllowedError');
    };
    const out = await exportPdf(fakeRenderer({}), '<x/>', '青夏', { fonts: null }, () => {});
    expect(out).toEqual({ kind: 'fallback', why: '没有得到读取本机字体的许可' });
    stubFonts({ SimSun: TRUETYPE });
    const out2 = await exportPdf(fakeRenderer({ SimSun: '青夏' }), '<x/>', '青夏 ♫', { fonts: null }, () => {});
    expect(out2.kind).toBe('fallback');
  });

  it('passes engine failures through', async () => {
    const r = fakeRenderer({});
    r.pdf = async () => {
      throw new RenderError('Verovio crashed', 'engine');
    };
    await expect(exportPdf(r, '<x/>', 'x', { fonts: null }, () => {})).rejects.toThrow('Verovio crashed');
  });
});
