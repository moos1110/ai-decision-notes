import type { MessageUnit, PlatformAdapter } from './types';

/**
 * 新站点适配器共用的小工具。
 * ChatGPT 保持零改动；这里只被 DeepSeek / Gemini / 豆包使用。
 */

/** 元素是否可见：checkVisibility 优先，测试环境退化为 rect 判断 */
export function isVisible(el: Element | null): boolean {
  if (!el) return false;
  const node = el as HTMLElement & {
    checkVisibility?: (options?: { checkVisibilityCSS?: boolean }) => boolean;
  };
  if (typeof node.checkVisibility === 'function') {
    return node.checkVisibility({ checkVisibilityCSS: true });
  }
  const rect = node.getBoundingClientRect?.();
  if (!rect) return false;
  return rect.width > 0 || rect.height > 0;
}

export function pickVisible<T extends Element>(list: T[]): T[] {
  return list.filter((el) => isVisible(el));
}

export function textOf(el: Element | null | undefined): string {
  return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

/** 去掉标题里的站点后缀（可能带污染，如 " - DeepSeek学生学生…"） */
export function stripSuffix(title: string, suffixes: string[]): string {
  let out = (title ?? '').trim();
  for (const suffix of suffixes) {
    const at = out.toLowerCase().lastIndexOf(suffix.toLowerCase());
    if (at >= 0) {
      out = out
        .slice(0, at)
        .replace(/[\s\-–—|:：]+$/, '')
        .trim();
      break;
    }
  }
  return out;
}

/**
 * 无序号站点的稳定排序键：用视口位置 + 滚动偏移还原绝对 Y。
 * 虚拟列表只渲染窗口内若干条时，跨窗口合并仍能保持正确顺序。
 */
export function absoluteTop(el: Element, scrollEl: Element | null): number {
  const rect = el.getBoundingClientRect();
  const scrollTop = scrollEl instanceof HTMLElement ? scrollEl.scrollTop : 0;
  const base = scrollEl ? scrollEl.getBoundingClientRect().top : 0;
  return rect.top - base + scrollTop;
}

export function climbUntil(from: Element, pred: (el: Element) => boolean, max = 8): HTMLElement | null {
  let el: Element | null = from;
  for (let i = 0; i < max && el; i += 1) {
    if (pred(el)) return el as HTMLElement;
    el = el.parentElement;
  }
  return null;
}

/** 兜底 ID：站点没有稳定 message id 时使用。 */
export function hashText(input: string): string {
  let hash = 5381;
  for (let i = 0; i < input.length; i += 1) {
    hash = ((hash << 5) + hash + input.charCodeAt(i)) | 0;
  }
  return (hash >>> 0).toString(36);
}

const PENDING_PREFIX = 'aidn:pending-conversation:';

/** 必须以 pending- 开头：store / collector 多处用 startsWith('pending-') 判断草稿 */
export function makePendingId(adapterId: string): string {
  return `pending-${adapterId}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function ensurePendingId(adapterId: string): string {
  const key = `${PENDING_PREFIX}${adapterId}`;
  try {
    const existing = sessionStorage.getItem(key);
    if (existing) return existing;
    const id = makePendingId(adapterId);
    sessionStorage.setItem(key, id);
    return id;
  } catch {
    return makePendingId(adapterId);
  }
}

/** 每次「新对话」分配新草稿 ID，避免沿用上一次草稿的标注与缓存 */
export function rotatePendingId(adapterId: string): string {
  const id = makePendingId(adapterId);
  try {
    sessionStorage.setItem(`${PENDING_PREFIX}${adapterId}`, id);
  } catch {
    // 存储不可用仍返回新 ID，至少本次会话内不串
  }
  return id;
}

/** 默认 ChatGPT 语义：/ 为新对话；适配器可覆盖 */
export function isNewChatPage(adapter: PlatformAdapter): boolean {
  return adapter.isNewChatPage ? adapter.isNewChatPage() : location.pathname === '/';
}

export function newChatUrl(adapter: PlatformAdapter): string {
  return adapter.newChatUrl ? adapter.newChatUrl() : `${location.origin}/`;
}

/** 默认 main；DeepSeek 没有 main，由适配器返回内容列 */
export function squeezeTarget(adapter: PlatformAdapter): HTMLElement | null {
  return adapter.getSqueezeTarget ? adapter.getSqueezeTarget() : document.querySelector('main');
}

/** 同一消息 ID 只保留第一个可见副本（SPA 过渡期常见重复节点） */
export function dedupeUnits(units: MessageUnit[]): MessageUnit[] {
  const byId = new Map<string, MessageUnit>();
  for (const unit of units) {
    const prev = byId.get(unit.id);
    if (!prev) {
      byId.set(unit.id, unit);
      continue;
    }
    if (isVisible(unit.element) && !isVisible(prev.element)) byId.set(unit.id, unit);
  }
  return [...byId.values()];
}
