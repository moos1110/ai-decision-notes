/**
 * 文本索引：网页高亮与纯文本提取共用同一套遍历语义。
 *
 * 关键约束：**捕获时的偏移**与**渲染时的偏移**必须由同一个 buildTextIndex 生成，
 * 否则锚点永远对不上。这里不做任何 trim/折叠，归一化只发生在展示阶段。
 */

import { SITE_SKIP_SELECTOR } from './skip';

const BLOCK_TAGS = new Set([
  'P',
  'DIV',
  'SECTION',
  'ARTICLE',
  'HEADER',
  'FOOTER',
  'MAIN',
  'LI',
  'UL',
  'OL',
  'DL',
  'DT',
  'DD',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'PRE',
  'BLOCKQUOTE',
  'TABLE',
  'THEAD',
  'TBODY',
  'TR',
  'FIGURE',
  'FIGCAPTION',
  'ADDRESS',
  'DETAILS',
  'SUMMARY',
]);

const SKIP_TAGS = new Set([
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'TEMPLATE',
  'SVG',
  'BUTTON',
  'INPUT',
  'TEXTAREA',
  'CANVAS',
  'SELECT',
  'OPTION',
  'IFRAME',
  'VIDEO',
  'AUDIO',
  'OBJECT',
  'EMBED',
  'MATH',
]);

const EDITABLE_SELECTOR = '[contenteditable="true"], [contenteditable=""], [role="textbox"]';

/** 公式整块跳过：mathml 与 katex-html 会把同一个公式算两遍 */
const SKIP_SELECTOR = ['[aria-hidden="true"]', '.katex', '.katex-display', SITE_SKIP_SELECTOR].join(', ');

export function shouldSkipElement(el: Element): boolean {
  if (SKIP_TAGS.has(el.tagName)) return true;
  if (el.hasAttribute('hidden')) return true;
  if (el.matches(SKIP_SELECTOR)) return true;
  // 可编辑模块/输入框的内容会随用户编辑变化，计入偏移会让后面的锚点整体漂移
  if (el.matches(EDITABLE_SELECTOR)) return true;
  const cls = el.getAttribute('class') ?? '';
  if (/(^|\s)sr-only(\s|$)/.test(cls)) return true;
  return false;
}

export interface TextSegment {
  node: Text;
  start: number;
  end: number;
}

export interface TextIndex {
  text: string;
  segments: TextSegment[];
  byNode: Map<Text, TextSegment>;
  elementStart: Map<Element, number>;
  elementEnd: Map<Element, number>;
}

/** 遍历 root 的子节点，生成带偏移的原始文本 */
export function buildTextIndex(root: Element): TextIndex {
  const parts: string[] = [];
  const segments: TextSegment[] = [];
  const byNode = new Map<Text, TextSegment>();
  const elementStart = new Map<Element, number>();
  const elementEnd = new Map<Element, number>();
  let length = 0;

  const append = (value: string) => {
    parts.push(value);
    length += value.length;
  };

  const walk = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      const textNode = node as Text;
      const value = textNode.nodeValue ?? '';
      const segment: TextSegment = { node: textNode, start: length, end: length + value.length };
      segments.push(segment);
      byNode.set(textNode, segment);
      append(value);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    if (shouldSkipElement(el)) return;

    if (el.tagName === 'BR') {
      elementStart.set(el, length);
      append('\n');
      elementEnd.set(el, length);
      return;
    }

    const isBlock = BLOCK_TAGS.has(el.tagName);
    if (isBlock) append('\n');
    elementStart.set(el, length);
    el.childNodes.forEach(walk);
    elementEnd.set(el, length);
    if (isBlock) append('\n');
  };

  elementStart.set(root, 0);
  root.childNodes.forEach(walk);
  elementEnd.set(root, length);

  return { text: parts.join(''), segments, byNode, elementStart, elementEnd };
}

export function normalizePlainText(input: string): string {
  return input
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function elementToPlainText(root: Element): string {
  return normalizePlainText(buildTextIndex(root).text);
}

/** 保存用户真正选中的文字：保留换行与段落结构，不做任何改写 */
export function rangeToPlainText(range: Range): string {
  try {
    const fragment = range.cloneContents();
    const holder = document.createElement('div');
    holder.appendChild(fragment);
    return elementToPlainText(holder);
  } catch {
    return normalizePlainText(range.toString());
  }
}

/** 把 (container, offset) 映射为文本索引中的绝对偏移 */
export function offsetAt(index: TextIndex, container: Node, offset: number): number | null {
  if (container.nodeType === Node.TEXT_NODE) {
    const segment = index.byNode.get(container as Text);
    if (!segment) return null;
    return segment.start + Math.max(0, Math.min(offset, segment.end - segment.start));
  }
  if (container.nodeType !== Node.ELEMENT_NODE) return null;

  const el = container as Element;
  const children = el.childNodes;

  if (offset <= 0) return index.elementStart.get(el) ?? null;
  if (offset >= children.length) return index.elementEnd.get(el) ?? null;

  // 边界位于 children[offset] 之前：取前一个子节点的结束位置
  for (let i = offset - 1; i >= 0; i -= 1) {
    const prev = children[i];
    if (prev.nodeType === Node.TEXT_NODE) {
      const segment = index.byNode.get(prev as Text);
      if (segment) return segment.end;
    } else if (prev.nodeType === Node.ELEMENT_NODE) {
      const end = index.elementEnd.get(prev as Element);
      if (end !== undefined) return end;
      const start = index.elementStart.get(prev as Element);
      if (start !== undefined) return start;
    }
  }
  return index.elementStart.get(el) ?? null;
}
