import type { SourceInfo } from '../protocol.ts';

export const UNTITLED = '未命名';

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
const VIDEO_EXT = /\.(?:mp4|m4v|mov|webm|mkv|flv|avi|ts|wmv)$/i;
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
  s = s.replace(VIDEO_EXT, '').replace(DOWNLOAD_ID, '');
  s = s.replace(NOTIFICATION_PREFIX, '').replace(BILIBILI_SUFFIX, '').replace(SITE_SUFFIX, '');
  s = dropTags(s.replace(PICTOGRAPHS, ''));
  return s.replace(/\s+/g, ' ').replace(EDGES, '').trim();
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
