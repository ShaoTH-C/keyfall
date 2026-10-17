import { RenderError } from '../render/client.ts';
import type { RenderClient } from '../render/client.ts';
import { nonWinAnsi } from '../render/text.ts';
import { pickFont, queryTitleFonts } from './fonts.ts';
import type { FontQuery } from './fonts.ts';

export type PdfOutcome = { kind: 'saved'; bytes: Uint8Array; warnings: string[] } | { kind: 'fallback'; why: string };

const REASON: Record<'unsupported' | 'denied' | 'none', string> = {
  unsupported: '这个浏览器不能读取本机字体',
  denied: '没有得到读取本机字体的许可',
  none: '没找到能嵌入的字体（需要 TrueType 格式，如宋体、微软雅黑、等线、黑体）',
};

const MAX_ROUNDS = 5;

export async function exportPdf(r: RenderClient, musicxml: string, title: string, cache: { fonts: FontQuery | null }, status: (s: string) => void): Promise<PdfOutcome> {
  // a denial is not cached, the user may allow fonts and click again
  const fonts = async () => {
    if (cache.fonts) return cache.fonts;
    const q = await queryTitleFonts();
    if (q.ok || q.reason !== 'denied') cache.fonts = q;
    return q;
  };
  if (nonWinAnsi(title) && !r.textFonts.size) {
    status('标题里有中文，正在读取本机字体（浏览器可能会询问一次）…');
    await fonts();
  }
  const skipped = new Set<string>();
  for (let round = 0; round < MAX_ROUNDS; round++) {
    status('正在生成 PDF…');
    try {
      const { bytes, warnings } = await r.pdf(musicxml, title);
      return { kind: 'saved', bytes, warnings };
    } catch (e) {
      if (!(e instanceof RenderError) || e.code === 'engine') throw e;
      const q = await fonts();
      if (!q.ok) return { kind: 'fallback', why: REASON[q.reason] };
      let added = false;
      while (!added) {
        const next = pickFont(q.fonts, e.chars, new Set([...r.textFonts, ...skipped]));
        if (!next) return { kind: 'fallback', why: `本机字体里没有这些字：${e.chars}` };
        status(`正在读取字体 ${next.fullName}…`);
        const bytes = await next.read();
        if (bytes) {
          r.addTextFont(bytes, next.postscriptName);
          added = true;
        } else {
          skipped.add(next.postscriptName);
        }
      }
    }
  }
  return { kind: 'fallback', why: '试了几种本机字体仍有字画不出来' };
}
