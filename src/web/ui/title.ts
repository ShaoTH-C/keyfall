import type { SourceInfo } from '../protocol.ts';
import { tr } from '../../core/lang.ts';

export const UNTITLED = tr('未命名', 'Untitled');

const TAG_WORDS = new Set([
  '钢琴', '钢琴版', '钢琴曲', '钢琴谱', '钢琴特效', '特效钢琴', '谱', '附谱', '附钢琴谱', '五线谱', '简谱', '教学', '高清', '完整版',
  'piano', 'cover', 'synthesia', 'tutorial', 'sheet', 'sheets', 'music', 'midi', 'hd', '4k', '1080p', '60fps', 'full',
]);

// Edge titles carry the profile name and a zero-width space before "Edge"
const BROWSER_SUFFIX =
  /\s+[-–—]\s+(?:(?:个人|工作|Personal|Work|(?:配置文件|Profile)\s*\d+)\s+[-–—]\s+)?(?:Google Chrome|Chromium|Microsoft​?\s?Edge|Mozilla Firefox|Firefox|Opera|Brave|Vivaldi)$/i;
const EDGE_MORE_PAGES = /\s*(?:和另外\s*\d+\s*个页面|and \d+ more pages?)$/i;
const BILIBILI_SUFFIX = /\s*_哔哩哔哩(?:[\s_].*)?$|[\s_-]+bilibili$/i;
const SITE_SUFFIX = /\s*[-_–—|]\s*(?:YouTube(?: Music)?|Vimeo|抖音|西瓜视频|优酷|腾讯视频|爱奇艺|ニコニコ動画|niconico)(?:\s.*)?$/i;
const NOTIFICATION_PREFIX = /^\(\d+\)\s+/;
const FILE_EXT = /\.(?:mp4|m4v|mov|webm|mkv|flv|avi|ts|wmv|mid|midi|kar|musicxml|xml|mxl)$/i;
const DOWNLOAD_ID = /\s*\[[A-Za-z0-9_-]{8,14}\]$/;
const PICTOGRAPHS = /[\p{Extended_Pictographic}\u{FE0F}\u{200D}\u{20E3}]/gu;
const INTERNAL_LABEL = /^(?:web-contents-media-stream|window|screen):/i;
const EDGES = /^[\s\-_–—|·:：,，]+|[\s\-_–—|·:：,，]+$/g;

function dropTags(s: string): string {
  return s.replace(/[【〔[(（]([^【】〔〕[\]()（）]{1,40})[】〕\])）]/g, (all, inner: string) => {
    const words = inner.split(/[\s/｜|·、,，+＋&]+/).filter(Boolean);
    return words.length && words.every((w) => TAG_WORDS.has(w.toLowerCase())) ? ' ' : all;
  });
}

export function cleanTitle(raw: string): string {
  let s = raw.replace(/\s+/g, ' ').trim();
  if (INTERNAL_LABEL.test(s)) return '';
  s = s.replace(BROWSER_SUFFIX, '').replace(EDGE_MORE_PAGES, '');
  s = s.replace(FILE_EXT, '').replace(DOWNLOAD_ID, '');
  s = s.replace(NOTIFICATION_PREFIX, '').replace(BILIBILI_SUFFIX, '').replace(SITE_SUFFIX, '');
  s = dropTags(s.replace(PICTOGRAPHS, ''));
  return s.replace(/\s+/g, ' ').replace(EDGES, '').trim();
}

const FILLER = new Set([
  'track', 'untitled', 'score', 'song', 'midi', 'music', 'piano', 'new', 'export', 'exported', 'output', 'download', 'file',
  'sheet', 'test', 'sequence', 'seq', 'melody', 'part', 'copy', 'final', 'v', '未命名', '无标题', '新建', '乐谱', '曲谱', '钢琴', '副本',
]);

export function poorTitle(t: string): boolean {
  const words = t.toLowerCase().split(/[\s_\-.#()（）[\]]+/).filter(Boolean);
  return words.every((w) => {
    const stem = w.replace(/\d+$/, '');
    return !stem || FILLER.has(stem) || /^[\da-f]{8,}$/.test(w);
  });
}

export function scoreTitle(fileName: string, hint?: string): string {
  const name = cleanTitle(fileName);
  const own = hint ? cleanTitle(hint) : '';
  if (poorTitle(name) && own && !poorTitle(own)) return own;
  return name || own || UNTITLED;
}

export function defaultTitle(source: SourceInfo | null): string {
  if (!source) return UNTITLED;
  return cleanTitle(source.kind === 'capture' ? source.label : source.name) || UNTITLED;
}

export function fileStem(title: string): string {
  const s = title
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/[. ]+$/, '')
    .trim()
    .slice(0, 120);
  return s || 'keyfall';
}
