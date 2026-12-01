import type { MessageUnit, PlatformAdapter } from '../adapters/types';
import type { CapturedSelection } from '../shared/types';
import { rangeToAnchor } from './anchor';
import { fragmentToMarkdown } from './dom-to-markdown';
import { ensureMarkdown } from './markdown';
import { rangeToPlainText } from './text';
import { ACTION_SELECTOR, SITE_SKIP_SELECTOR } from './skip';

export type SelectionFailure =
  | 'none'
  | 'composer'
  | 'editable'
  | 'outside'
  | 'outside-body'
  | 'user-message'
  | 'multi-message'
  | 'media'
  | 'empty'
  | 'unanchored';

export type SelectionResult =
  | { ok: true; selection: CapturedSelection }
  | { ok: false; reason: SelectionFailure };

export type SelectionInspection =
  | { ok: true; range: Range; unit: MessageUnit }
  | { ok: false; reason: SelectionFailure };

const HOST_ID = 'ai-decision-notes-root';
const SELECTION_BLOCK_SELECTOR = ['button', ACTION_SELECTOR, SITE_SKIP_SELECTOR].join(', ');
const MEDIA_SELECTOR = 'img, picture, video, audio, iframe, canvas, svg, .katex, .katex-display';

function toElement(node: Node | null): Element | null {
  if (!node) return null;
  return node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
}

function isInsideHost(node: Node | null): boolean {
  return Boolean(toElement(node)?.closest(`#${HOST_ID}`));
}

function isInsideEditable(node: Node | null): boolean {
  return Boolean(
    toElement(node)?.closest('input, textarea, [contenteditable="true"], [contenteditable=""], [role="textbox"]'),
  );
}

function isInBody(node: Node | null, body: Element): boolean {
  const el = toElement(node);
  return Boolean(el && (el === body || body.contains(el)));
}

function normalizeRect(rect: DOMRect): CapturedSelection['rect'] {
  return { left: rect.left, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height };
}

export function rangeRect(range: Range): CapturedSelection['rect'] {
  // 部分环境（旧内核 / 测试环境）不实现 getClientRects，需要降级
  const rawRects = typeof range.getClientRects === 'function' ? Array.from(range.getClientRects()) : [];
  const rects = rawRects.filter((r) => r.width > 0 || r.height > 0);
  if (rects.length) {
    const top = Math.min(...rects.map((r) => r.top));
    const bottom = Math.max(...rects.map((r) => r.bottom));
    const first = rects[0];
    // 以第一行的水平位置作为锚点，工具条跟随选区起点更符合直觉
    return { left: first.left, top, bottom, width: first.width, height: bottom - top };
  }
  if (typeof range.getBoundingClientRect === 'function') return normalizeRect(range.getBoundingClientRect());
  return { left: 0, top: 0, bottom: 0, width: 0, height: 0 };
}

/** 只选到图片/视频/公式等非文本内容 */
function selectionIsMediaOnly(range: Range): boolean {
  try {
    const holder = document.createElement('div');
    holder.appendChild(range.cloneContents());
    if (holder.textContent?.trim()) return false;
    return Boolean(holder.querySelector(MEDIA_SELECTOR));
  } catch {
    return false;
  }
}

/**
 * 结构判断：单元/正文根/可编辑/媒体。
 * captureSelection 与等待期提前激活共用，避免两套口径。
 */
export function inspectSelection(adapter: PlatformAdapter, source?: Range | null): SelectionInspection {
  const selection = window.getSelection();
  const picked = source ?? (selection && selection.rangeCount ? selection.getRangeAt(0) : null);
  if (!picked || picked.collapsed) return { ok: false, reason: 'none' };
  if (
    isInsideHost(picked.commonAncestorContainer) ||
    isInsideHost(picked.startContainer) ||
    isInsideHost(picked.endContainer)
  ) {
    return { ok: false, reason: 'none' };
  }

  // 输入框与消息内可编辑块分开：输入框静默，消息内给出明确提示
  const startEditable = isInsideEditable(picked.startContainer);
  const endEditable = isInsideEditable(picked.endContainer);
  if (startEditable || endEditable) {
    const editableNode = startEditable ? picked.startContainer : picked.endContainer;
    return { ok: false, reason: adapter.getUnitForNode(editableNode) ? 'editable' : 'composer' };
  }

  // 只允许标注 AI 回复
  const startUnit = adapter.getUnitForNode(picked.startContainer);
  if (!startUnit) return { ok: false, reason: 'outside' };
  if (startUnit.role !== 'assistant') return { ok: false, reason: 'user-message' };

  const endUnit = adapter.getUnitForNode(picked.endContainer);
  if (endUnit && endUnit.id !== startUnit.id) return { ok: false, reason: 'multi-message' };

  const body = startUnit.contentElement;
  const range = picked.cloneRange();
  if (!isInBody(range.startContainer, body)) return { ok: false, reason: 'outside-body' };

  const startEl = toElement(range.startContainer);
  if (startEl?.closest(SELECTION_BLOCK_SELECTOR)) return { ok: false, reason: 'outside-body' };
  if (startEl?.closest(MEDIA_SELECTOR)) return { ok: false, reason: 'media' };

  // 终点落在正文根之外（同一条消息的操作栏/附件区）：钳到正文末尾
  if (!isInBody(range.endContainer, body)) {
    try {
      range.setEnd(body, body.childNodes.length);
    } catch {
      return { ok: false, reason: 'outside-body' };
    }
  } else {
    // 终点落在公式/操作栏内部：钳到该节点之前，避免 anchor 变 null
    const endEl = toElement(range.endContainer);
    const blocked = endEl?.closest(MEDIA_SELECTOR) ?? endEl?.closest(SELECTION_BLOCK_SELECTOR);
    if (blocked && body.contains(blocked)) {
      try {
        range.setEndBefore(blocked);
      } catch {
        return { ok: false, reason: 'outside-body' };
      }
    }
  }

  return { ok: true, range, unit: startUnit };
}

export function captureSelection(adapter: PlatformAdapter): SelectionResult {
  const inspected = inspectSelection(adapter);
  if (!inspected.ok) return inspected;

  const { range, unit } = inspected;

  // 关键：在用户松手时缓存真实选中的文本，后续点击按钮不再依赖活动选区
  const quote = rangeToPlainText(range);
  if (!quote.trim()) return { ok: false, reason: selectionIsMediaOnly(range) ? 'media' : 'empty' };

  // 同时缓存 Markdown 版本（面板渲染）与文本锚点（网页回显标记）
  const anchor = rangeToAnchor(range, unit.contentElement, unit.id);
  // 锚点建立失败时不再创建「有记录、无高亮」的脏数据
  if (!anchor) return { ok: false, reason: 'unanchored' };

  let quoteMarkdown: string | undefined;
  try {
    quoteMarkdown = ensureMarkdown(fragmentToMarkdown(range.cloneContents()), quote);
  } catch {
    quoteMarkdown = undefined;
  }

  return {
    ok: true,
    selection: {
      quote,
      quoteMarkdown,
      anchor,
      messageId: unit.id,
      messageIndex: unit.index,
      role: unit.role,
      rect: rangeRect(range),
      createdAt: Date.now(),
    },
  };
}
