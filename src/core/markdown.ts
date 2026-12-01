import DOMPurify from 'dompurify';
import { Marked } from 'marked';

/**
 * Markdown 渲染门面：GFM 解析 + 严格消毒 + 表格包裹。
 * 所有输入都视为不可信文本（AI 回复可能包含原始 HTML），因此必须消毒。
 */

const marked = new Marked({
  gfm: true,
  breaks: false,
});

const ALLOWED_TAGS = [
  'p', 'br', 'strong', 'em', 'del', 'code', 'pre', 'blockquote',
  'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'table', 'thead', 'tbody', 'tr', 'th', 'td', 'a', 'hr', 'span', 'sup', 'sub', 'img',
];

const ALLOWED_ATTR = ['href', 'title', 'colspan', 'rowspan', 'start', 'align', 'src', 'alt'];

const CACHE_LIMIT = 200;
const cache = new Map<string, string>();

function sanitize(html: string): string {
  return DOMPurify.sanitize(html, {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    FORBID_TAGS: ['iframe', 'style', 'form', 'input', 'svg', 'script', 'video', 'audio'],
    FORBID_ATTR: ['style', 'onerror', 'onload', 'onclick'],
    ALLOW_DATA_ATTR: false,
  });
}

/** 表格外包一层横向滚动容器；链接强制新窗口打开 */
function enhance(html: string): string {
  const template = document.createElement('template');
  template.innerHTML = html;

  template.content.querySelectorAll('table').forEach((table) => {
    if (table.parentElement?.classList.contains('aidn-md__table')) return;
    const wrap = document.createElement('div');
    wrap.className = 'aidn-md__table';
    table.replaceWith(wrap);
    wrap.appendChild(table);
  });

  template.content.querySelectorAll('a').forEach((anchor) => {
    anchor.setAttribute('target', '_blank');
    anchor.setAttribute('rel', 'noopener noreferrer');
  });

  // 只放行 http(s) 图片：懒加载 + 不带 Referer；data:/blob: 退回占位，避免面板加载巨串
  template.content.querySelectorAll('img').forEach((img) => {
    const src = img.getAttribute('src') ?? '';
    if (!/^https?:\/\//i.test(src)) {
      const span = document.createElement('span');
      span.className = 'aidn-md__placeholder';
      const alt = (img.getAttribute('alt') ?? '').trim();
      span.textContent = alt ? `[图片：${alt}]` : '[图片]';
      img.replaceWith(span);
      return;
    }
    img.setAttribute('loading', 'lazy');
    img.setAttribute('decoding', 'async');
    img.setAttribute('referrerpolicy', 'no-referrer');
    img.removeAttribute('width');
    img.removeAttribute('height');
  });

  return template.innerHTML;
}

export function renderMarkdown(text: string): string {
  if (!text || !text.trim()) return '';

  const cached = cache.get(text);
  if (cached !== undefined) return cached;

  let html = '';
  try {
    html = sanitize(marked.parse(text, { async: false }) as string);
    html = enhance(html);
  } catch {
    html = '';
  }

  if (cache.size >= CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(text, html);
  return html;
}

const MD_ESCAPE = /([\\`*_{}[\]()#+\-.!|>])/g;

function escapeLine(line: string): string {
  return line.replace(MD_ESCAPE, '\\$1');
}

/** 旧数据回退：把纯文本按 Markdown 转义后渲染，保留原有换行 */
export function plainToMarkdown(text: string): string {
  if (!text) return '';
  return text
    .split('\n')
    .map((line) => escapeLine(line))
    .join('  \n');
}

/**
 * 选区转 Markdown 的质量校验：半截列表项等会丢结构，
 * 若结果明显短于原文则退回纯文本，避免卡片里出现残缺表格。
 */
export function ensureMarkdown(markdown: string, plain: string): string {
  const md = (markdown ?? '').trim();
  const plainLength = plain.replace(/\s/g, '').length;
  const mdLength = md.replace(/[\s>*_`#|\-]/g, '').length;
  if (!md) return plainToMarkdown(plain);
  if (plainLength > 24 && mdLength < plainLength * 0.6) return plainToMarkdown(plain);
  return md;
}
