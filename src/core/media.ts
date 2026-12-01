/**
 * 富内容识别：把图片、视频、音频、iframe/组件、canvas、附件统一成 MediaInfo。
 *
 * 这里的规则同时服务三个消费方：
 *  - DOM → Markdown（逐节点占位）
 *  - collector（媒体计数、缓存指纹、正文外媒体附录）
 *  - selection（只选中媒体时给出明确提示）
 * 因此所有跳过/去重规则必须只在这里维护一份。
 */

import { ACTION_SELECTOR, SITE_SKIP_SELECTOR } from './skip';

export type MediaKind = 'image' | 'video' | 'audio' | 'widget' | 'canvas' | 'file';

export interface MediaInfo {
  kind: MediaKind;
  /** alt / download 文件名 / iframe title / 兜底名 */
  title: string;
  /** 只保留 http(s) 绝对地址 */
  url?: string;
  /** 无 url 的原因；导出时用于占位文案 */
  inline?: 'data' | 'blob';
  node: Element;
}

export const MEDIA_SELECTOR = [
  'img',
  'picture',
  'video',
  'audio',
  'canvas',
  'iframe',
  'object',
  'embed',
  'a[download]',
  '[data-message-attachment]',
  '[data-testid*="attachment"]',
  '[data-dil-response]',
].join(', ');

/** 操作栏/工具栏：媒体出现在这里面一定是 UI，不是正文内容 */
const ACTION_SCOPE = `button, ${ACTION_SELECTOR}`;

const DECORATIVE_CLASS = /(^|[\s_-])(avatar|emoji|icon|favicon)([\s_-]|$)/i;

const DEFAULT_TITLES: Record<MediaKind, string> = {
  image: '图片',
  video: '视频',
  audio: '音频',
  widget: '交互组件',
  canvas: '图表',
  file: '文件',
};

function cleanTitle(input: string | null | undefined): string {
  return (input ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[[\]()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
}

function titleOf(value: string | null | undefined, kind: MediaKind): string {
  return cleanTitle(value) || DEFAULT_TITLES[kind];
}

function normalizeUrl(raw: string | null | undefined): { url?: string; inline?: 'data' | 'blob' } {
  const value = (raw ?? '').trim();
  if (!value) return {};
  if (/^data:/i.test(value)) return { inline: 'data' };
  if (/^blob:/i.test(value)) return { inline: 'blob' };
  try {
    const absolute = new URL(value, location.href).href;
    if (/^https?:\/\//i.test(absolute)) return { url: absolute };
  } catch {
    // 相对地址在异常环境下解析失败时按无地址处理
  }
  return {};
}

function firstFromSrcset(value: string | null): string {
  if (!value) return '';
  for (const part of value.split(',')) {
    const candidate = part.trim().split(/\s+/)[0];
    if (candidate) return candidate;
  }
  return '';
}

/**
 * 解析节点的媒体地址。
 * 懒加载图片常见 src 是占位 data:，真正地址在 data-src/data-original，因此 http(s) 优先。
 */
export function resolveMediaUrl(el: Element): { url?: string; inline?: 'data' | 'blob' } {
  let candidates: Array<string | null | undefined> = [];

  if (el.tagName === 'IMG' || el.tagName === 'PICTURE') {
    const img = el.tagName === 'IMG' ? el : el.querySelector('img');
    if (!img) return {};
    candidates = [
      (img as HTMLImageElement).currentSrc,
      img.getAttribute('data-src'),
      img.getAttribute('data-original'),
      img.getAttribute('src'),
      firstFromSrcset(img.getAttribute('srcset')),
    ];
    // 豆包等站点用 data: 模糊占位图 + <picture><source srcset> 真图
    const picture = el.tagName === 'PICTURE' ? el : el.closest('picture');
    const sourceSrcset = picture?.querySelector('source[srcset]')?.getAttribute('srcset');
    if (sourceSrcset) candidates.push(firstFromSrcset(sourceSrcset));
    // 生成图常用 blob: 预览包在 <a href="...原图"> 里：只接受明确的图片后缀，避免把文章链接当图片
    const link = el.closest('a[href]')?.getAttribute('href') ?? '';
    if (/\.(png|jpe?g|gif|webp|avif|svg)(\?|#|$)/i.test(link)) candidates.push(link);
  } else if (el.tagName === 'VIDEO' || el.tagName === 'AUDIO') {
    const source = el.querySelector('source[src]');
    candidates = [el.getAttribute('src'), source?.getAttribute('src')];
  } else if (el.tagName === 'OBJECT') {
    candidates = [el.getAttribute('data')];
  } else if (el.matches('[data-message-attachment], [data-testid*="attachment"]')) {
    const link = el.matches('a[href]') ? el : el.querySelector('a[href]');
    candidates = [link?.getAttribute('href'), el.getAttribute('href')];
  } else {
    candidates = [el.getAttribute('src'), el.getAttribute('href')];
  }

  let inline: 'data' | 'blob' | undefined;
  for (const candidate of candidates) {
    const parsed = normalizeUrl(candidate);
    if (parsed.url) return parsed;
    if (parsed.inline) inline = parsed.inline;
  }
  return inline ? { inline } : {};
}

export function isDecorativeMedia(el: Element): boolean {
  // 隐藏的 DIL 沙箱、打印副本、装饰图标
  if (el.closest('[hidden], [aria-hidden="true"], .sr-only')) return true;
  // 站点标记为非正文的块（思考、操作栏、应用卡等）里的媒体不进入附录
  if (el.closest(SITE_SKIP_SELECTOR)) return true;
  // 操作栏/按钮里的图标不是内容
  if (el.closest(ACTION_SCOPE)) return true;

  const comp = el.getAttribute('data-d-component');
  if (comp === 'favicon' || comp === 'icon' || comp === 'avatar') return true;

  const src = el.getAttribute('src') ?? el.getAttribute('data-src') ?? '';
  if (/favicon|s2\/favicons/i.test(src)) return true;

  // 头像容器常把 class 放在父元素上（img 本身可能是空的）
  if (el.closest('[class*="avatar"], [data-testid*="avatar"], [class*="emoji"]')) return true;

  const cls = el.getAttribute('class') ?? '';
  if (!el.getAttribute('alt') && DECORATIVE_CLASS.test(cls)) return true;

  if (el.tagName === 'IMG' && !src && !el.getAttribute('data-src') && !el.getAttribute('srcset')) return true;

  return false;
}

function fileNameOf(el: Element, url?: string): string {
  const link = el.matches('a[href]') ? el : el.querySelector('a[href]');
  const download = link?.getAttribute('download') ?? el.getAttribute('download') ?? '';
  const text = (link ?? el).textContent ?? '';
  let fromUrl = '';
  if (url) {
    try {
      fromUrl = decodeURIComponent(new URL(url).pathname.split('/').pop() ?? '');
    } catch {
      fromUrl = '';
    }
  }
  return titleOf(download || text || fromUrl, 'file');
}

export function resolveMedia(el: Element): MediaInfo | null {
  if (isDecorativeMedia(el)) return null;

  const tag = el.tagName;

  if (tag === 'IMG' || tag === 'PICTURE') {
    const img = tag === 'IMG' ? el : el.querySelector('img');
    if (!img) return null;
    if (isDecorativeMedia(img)) return null;
    const info = resolveMediaUrl(img);
    const alt = img.getAttribute('alt') ?? el.getAttribute('aria-label') ?? '';
    return { kind: 'image', title: titleOf(alt, 'image'), ...info, node: el };
  }

  if (tag === 'VIDEO' || tag === 'AUDIO') {
    const kind: MediaKind = tag === 'VIDEO' ? 'video' : 'audio';
    const info = resolveMediaUrl(el);
    const label = el.getAttribute('title') ?? el.getAttribute('aria-label') ?? '';
    return { kind, title: titleOf(label, kind), ...info, node: el };
  }

  if (tag === 'IFRAME' || tag === 'OBJECT' || tag === 'EMBED') {
    const label = el.getAttribute('title') ?? el.getAttribute('aria-label') ?? '';
    const src = el.getAttribute('src') ?? el.getAttribute('data') ?? '';
    // DIL 沙箱的 runner.html 打开后没有可读内容，给链接反而误导
    const dil = /runner\.html|DIL execution sandbox/i.test(`${src} ${label}`);
    const info = dil ? {} : resolveMediaUrl(el);
    return { kind: 'widget', title: titleOf(label, 'widget'), ...info, node: el };
  }

  if (tag === 'CANVAS') {
    const label = el.getAttribute('aria-label') ?? '';
    return { kind: 'canvas', title: titleOf(label, 'canvas'), node: el };
  }

  if (tag === 'A' && el.hasAttribute('download')) {
    const info = resolveMediaUrl(el);
    return { kind: 'file', title: fileNameOf(el, info.url), ...info, node: el };
  }

  if (el.matches('[data-message-attachment], [data-testid*="attachment"]')) {
    const info = resolveMediaUrl(el);
    // 只有图片预览、没有文件地址时，不要造一个空文件卡：让内层图片自己被收集
    if (!info.url && el.querySelector('img, picture, video, iframe, canvas')) return null;
    const label = el.getAttribute('aria-label') ?? '';
    return { kind: 'file', title: label ? titleOf(label, 'file') : fileNameOf(el, info.url), ...info, node: el };
  }

  if (el.matches('[data-dil-response]')) {
    const iframe = el.querySelector('iframe');
    const src = iframe?.getAttribute('src') ?? '';
    // 容器里如果是 DIL runner，链接同样没有可读内容
    const info = /runner\.html|DIL execution sandbox/i.test(src) ? {} : iframe ? resolveMediaUrl(iframe) : {};
    const label = el.getAttribute('aria-label') ?? el.getAttribute('data-testid') ?? '';
    return { kind: 'widget', title: titleOf(label, 'widget'), ...info, node: el };
  }

  return null;
}

export interface CollectMediaOptions {
  /** 该子树内的媒体已由正文转换器输出，不再重复收集 */
  skipInside?: Element | null;
  /** 正文里已经出现过的 URL */
  skipUrls?: ReadonlySet<string>;
}

/** 按文档顺序收集媒体；同一容器/同一 URL 只保留一次 */
export function collectMedia(root: Element, options: CollectMediaOptions = {}): MediaInfo[] {
  const nodes = Array.from(root.querySelectorAll(MEDIA_SELECTOR));
  const out: MediaInfo[] = [];
  const seenUrls = new Set<string>();

  for (const node of nodes) {
    if (options.skipInside && options.skipInside !== root && options.skipInside.contains(node)) continue;
    // 父容器已被收集（picture > img、[data-dil-response] > iframe、附件卡 > 图标）
    if (out.some((item) => item.node !== node && item.node.contains(node))) continue;

    const info = resolveMedia(node);
    if (!info) continue;
    if (info.url) {
      if (seenUrls.has(info.url) || options.skipUrls?.has(info.url)) continue;
      seenUrls.add(info.url);
    }
    out.push(info);
  }

  return out;
}

function mdUrl(url: string): string {
  return /[\s()]/.test(url) ? `<${url}>` : url;
}

function labelWith(kind: MediaKind, title: string): string {
  const base = DEFAULT_TITLES[kind];
  return title && title !== base ? `${base}：${title}` : base;
}

/** 行内/块级统一占位（正文用） */
export function mediaPlaceholder(info: MediaInfo): string {
  const title = titleOf(info.title, info.kind);

  if (info.kind === 'image') {
    if (info.url) return `![${title}](${mdUrl(info.url)})`;
    return `[${labelWith('image', title)}]`;
  }

  if (info.kind === 'canvas') return `[${labelWith('canvas', title)}]`;

  if (info.kind === 'file') {
    return info.url ? `[${labelWith('file', title)}](${mdUrl(info.url)})` : `[${labelWith('file', title)}]`;
  }

  // video / audio / widget
  return info.url
    ? `[${labelWith(info.kind, title)}](${mdUrl(info.url)})`
    : `[${labelWith(info.kind, title)}]`;
}

/** 正文外媒体附录的一行 */
export function mediaAppendixLine(info: MediaInfo): string {
  const title = titleOf(info.title, info.kind);

  if (info.kind === 'image') {
    if (info.url) return `- ![${title}](${mdUrl(info.url)})`;
    const reason = info.inline === 'blob' ? '会话临时地址' : '内联数据';
    return `- ${labelWith('image', title)}（${reason}，未导出）`;
  }

  if (info.kind === 'canvas') return `- ${labelWith('canvas', title)}（Canvas 内容未导出）`;

  if (info.kind === 'file') {
    return info.url ? `- [${labelWith('file', title)}](${mdUrl(info.url)})` : `- ${labelWith('file', title)}（无可用地址）`;
  }

  if (info.kind === 'widget') {
    return info.url
      ? `- [${labelWith('widget', title)}](${mdUrl(info.url)})`
      : `- ${labelWith('widget', title)}（跨域内容未导出）`;
  }

  // video / audio
  if (info.url) return `- [${labelWith(info.kind, title)}](${mdUrl(info.url)})`;
  const reason = info.inline === 'blob' ? '会话临时地址' : '无可用地址';
  return `- ${labelWith(info.kind, title)}（${reason}，未导出）`;
}

function hash32(input: string): number {
  let hash = 5381;
  for (let i = 0; i < input.length; i += 1) {
    hash = ((hash << 5) + hash + input.charCodeAt(i)) | 0;
  }
  return hash >>> 0;
}

/** 缓存/落库签名：媒体地址或标题变化时让 Markdown 缓存失效 */
export function mediaFingerprint(list: MediaInfo[]): string {
  if (!list.length) return '0';
  const raw = list.map((item) => `${item.kind}:${item.title}:${item.url ?? item.inline ?? ''}`).join('|');
  return `${list.length}:${hash32(raw).toString(36)}`;
}
