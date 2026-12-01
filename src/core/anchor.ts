import type { TextAnchor } from '../shared/types';
import { buildTextIndex, offsetAt, type TextIndex } from './text';

const CONTEXT = 32;

const normalize = (value: string): string => value.replace(/\s+/g, ' ').trim();

/**
 * 在文本索引里查找引文位置。
 * hint 是原始偏移，用于在重复文本中挑最近的一处。
 */
export function findQuoteSpan(index: TextIndex, quote: string, hint = 0): { start: number; end: number } | null {
  const target = normalize(quote);
  if (!target) return null;

  const key = quote.slice(0, Math.min(80, quote.length));
  const normalizedKey = normalize(key);
  if (!normalizedKey) return null;

  let best: { start: number; end: number } | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;

  let from = 0;
  let guard = 0;
  while (from <= index.text.length && guard < 400) {
    const at = index.text.indexOf(key, from);
    if (at < 0) break;
    guard += 1;
    const end = Math.min(index.text.length, at + quote.length);
    const slice = index.text.slice(at, end);
    if (normalize(slice).startsWith(normalizedKey)) {
      const distance = Math.abs(at - hint);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = { start: at, end };
      }
    }
    from = at + Math.max(1, key.length);
  }

  return best;
}

export function rangeToAnchor(range: Range, root: Element, messageId: string): TextAnchor | null {
  const index = buildTextIndex(root);
  const rawStart = offsetAt(index, range.startContainer, range.startOffset);
  const rawEnd = offsetAt(index, range.endContainer, range.endOffset);
  if (rawStart === null || rawEnd === null) return null;

  const start = Math.max(0, Math.min(rawStart, rawEnd));
  const end = Math.min(index.text.length, Math.max(rawStart, rawEnd));
  if (end - start < 1) return null;

  const text = index.text.slice(start, end);
  if (!text.trim()) return null;

  return {
    messageId,
    start,
    end,
    text,
    prefix: index.text.slice(Math.max(0, start - CONTEXT), start),
    suffix: index.text.slice(end, end + CONTEXT),
  };
}

/** 用已知的纯文本引文反推锚点（旧数据回填 / 兜底） */
export function anchorFromQuote(
  root: Element,
  messageId: string,
  quote: string,
  hint = 0,
): TextAnchor | null {
  const index = buildTextIndex(root);
  const span = findQuoteSpan(index, quote, hint);
  if (!span) return null;
  return {
    messageId,
    start: span.start,
    end: span.end,
    text: index.text.slice(span.start, span.end),
    prefix: index.text.slice(Math.max(0, span.start - CONTEXT), span.start),
    suffix: index.text.slice(span.end, span.end + CONTEXT),
  };
}

/**
 * 重锚定：偏移 → 全文搜索 → 前后缀，三级降级。
 * 任何一步失败都只影响这一条标注，不影响其它。
 */
export function matchAnchor(index: TextIndex, anchor: TextAnchor): { start: number; end: number } | null {
  const target = normalize(anchor.text);
  if (!target) return null;

  // 1) 原偏移仍然对得上（内容未变）
  if (anchor.start >= 0 && anchor.end <= index.text.length && anchor.end > anchor.start) {
    if (normalize(index.text.slice(anchor.start, anchor.end)) === target) {
      return { start: anchor.start, end: anchor.end };
    }
  }

  // 2) 全文搜索，取离原偏移最近的一处
  const span = findQuoteSpan(index, anchor.text, anchor.start);
  if (span) {
    if (normalize(index.text.slice(span.start, span.end)) === target) return span;
    // 引文后缀可能被流式输出截断，允许前缀一致
    if (target.length >= 8 && normalize(index.text.slice(span.start, span.end)).startsWith(target.slice(0, 8))) {
      return span;
    }
  }

  // 3) 前后缀定位（正文中间被改写时）
  if (anchor.prefix && anchor.suffix) {
    const contextKey = `${anchor.prefix}${anchor.suffix}`;
    const at = index.text.indexOf(contextKey);
    if (at >= 0) {
      const start = at + anchor.prefix.length;
      const end = start + anchor.text.length;
      if (end <= index.text.length) return { start, end };
    }
  }

  return null;
}

/** 把文本偏移还原成 Range；跨元素选区同样适用 */
export function anchorToRange(index: TextIndex, span: { start: number; end: number }): Range | null {
  const { segments, text } = index;
  if (!segments.length) return null;

  const start = Math.max(0, Math.min(span.start, text.length));
  const end = Math.max(start, Math.min(span.end, text.length));
  if (start >= text.length || end <= start) return null;

  const locate = (offset: number) => {
    let lo = 0;
    let hi = segments.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (segments[mid].end <= offset) lo = mid + 1;
      else hi = mid;
    }
    return segments[lo];
  };

  const startSeg = locate(start);
  const endSeg = locate(end);
  const startInNode = Math.max(0, Math.min(start - startSeg.start, startSeg.end - startSeg.start));
  const endInNode = Math.max(0, Math.min(end - endSeg.start, endSeg.end - endSeg.start));

  try {
    const range = document.createRange();
    range.setStart(startSeg.node, startInNode);
    range.setEnd(endSeg.node, endInNode);
    return range.collapsed ? null : range;
  } catch {
    return null;
  }
}
