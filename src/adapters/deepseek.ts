import type { Role } from '../shared/types';
import {
  absoluteTop,
  climbUntil,
  dedupeUnits,
  ensurePendingId,
  hashText,
  isVisible,
  pickVisible,
  rotatePendingId,
  stripSuffix,
  textOf,
} from './common';
import type { ComposerRef, MessageUnit, PlatformAdapter } from './types';

/**
 * DeepSeek 适配器。
 *
 * 结构要点：
 * - 会话 `/a/chat/s/<uuid>`，新对话 `/`；SPA，composer 可能被复用。
 * - 没有 <form>、没有 <main>、没有 contenteditable；composer 是 textarea。
 * - 消息在虚拟列表 `[data-virtual-list-item-key]` 里，key 即 messageId（用户负数、AI 正数）。
 * - 正文根是 `.ds-assistant-message-main-content`，不能用 `.ds-markdown`（思考区里也有）。
 */

const S = {
  list: '.ds-virtual-list',
  unit: '[data-virtual-list-item-key]',
  assistantBody: '.ds-assistant-message-main-content',
  userBody: '.fbb737a4',
  userMessage: '.ds-message.d29f3d7d',
  thinking: '.ds-think-content',
  composer: 'textarea._27c9245, textarea[placeholder]',
  composerPrimary: 'textarea._27c9245',
  composerRoot: '._77cefa5, .aaff8b8f',
  send: '.bf38813a div[role="button"].ds-button--primary',
  newChatText: '._5a8ac7a',
  newChatRail: '.ca6d4be1 .e5bf614e div[role="button"]',
  header: '.the-header',
} as const;

function cssEscape(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(value);
  return value.replace(/["\\]/g, '\\$&');
}

export class DeepSeekAdapter implements PlatformAdapter {
  id = 'deepseek';
  name = 'DeepSeek';

  matches(url: string): boolean {
    return /^https:\/\/chat\.deepseek\.com(\/|$)/.test(url);
  }

  isNewChatPage(): boolean {
    return !/\/a\/chat\/s\//.test(location.pathname);
  }

  newChatUrl(): string {
    return 'https://chat.deepseek.com/';
  }

  getConversationId(): string {
    const match = /\/a\/chat\/s\/([0-9a-f-]{8,})/i.exec(location.pathname);
    return match ? match[1] : ensurePendingId(this.id);
  }

  rotateConversationId(): string {
    return rotatePendingId(this.id);
  }

  getConversationTitle(): string {
    const headers = Array.from(document.querySelectorAll<HTMLElement>(`${S.header} [tabindex="0"], ${S.header} .d00ed9c9`));
    const visible = pickVisible(headers);
    const fromHeader = textOf(visible[0] ?? headers[0]);
    if (fromHeader) return fromHeader;
    return stripSuffix(document.title, ['DeepSeek']) || '未命名对话';
  }

  private listRoots(): HTMLElement[] {
    return Array.from(document.querySelectorAll<HTMLElement>(S.list))
      .filter((el) => el.querySelector(S.unit))
      .filter((el) => !el.closest('#ai-decision-notes-root'));
  }

  private activeListRoot(): HTMLElement | null {
    const roots = this.listRoots();
    if (!roots.length) return null;
    return roots.reduce((best, el) =>
      el.querySelectorAll(S.unit).length > best.querySelectorAll(S.unit).length ? el : best,
    );
  }

  private buildUnit(el: HTMLElement, scrollEl: Element | null): MessageUnit | null {
    const assistantBody = el.querySelector<HTMLElement>(S.assistantBody);
    const userBody =
      el.querySelector<HTMLElement>(S.userBody) ?? el.querySelector<HTMLElement>(S.userMessage);
    const role: Role | null = assistantBody ? 'assistant' : userBody ? 'user' : null;
    if (!role) return null;

    const contentElement = assistantBody ?? userBody ?? el;
    const key = el.getAttribute('data-virtual-list-item-key') ?? '';
    const id = key || hashText(`${role}|${textOf(contentElement).slice(0, 200)}`);
    const thinking = textOf(el.querySelector<HTMLElement>(S.thinking));
    const streaming = /思考中|Thinking/i.test(thinking) || Boolean(el.querySelector('[class*="streaming"]'));

    return {
      id,
      role,
      index: -1,
      order: absoluteTop(el, scrollEl),
      element: el,
      contentElement,
      streaming,
    };
  }

  getMessageUnits(): MessageUnit[] {
    const root = this.activeListRoot();
    if (!root) return [];
    const units = Array.from(root.querySelectorAll<HTMLElement>(S.unit))
      .map((el) => this.buildUnit(el, root))
      .filter((unit): unit is MessageUnit => Boolean(unit));
    return dedupeUnits(units).sort((a, b) => a.order - b.order);
  }

  getUnitForNode(node: Node | null): MessageUnit | null {
    if (!node) return null;
    const el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
    const root = el?.closest<HTMLElement>(S.unit);
    if (!root) return null;
    const list = this.activeListRoot();
    if (list && !list.contains(root)) return null;
    return this.buildUnit(root, list);
  }

  getScrollContainer(): HTMLElement | null {
    const root = this.activeListRoot();
    if (root) return root;
    let el = document.querySelector<HTMLElement>(S.unit);
    while (el && el !== document.body) {
      const style = getComputedStyle(el);
      if ((style.overflowY === 'auto' || style.overflowY === 'scroll') && el.scrollHeight > el.clientHeight + 24) {
        return el;
      }
      el = el.parentElement;
    }
    return null;
  }

  getComposerRefs(): ComposerRef[] {
    const primary = Array.from(document.querySelectorAll<HTMLElement>(S.composerPrimary));
    const editors = (primary.length ? primary : Array.from(document.querySelectorAll<HTMLElement>(S.composer)))
      .filter((editor) => !editor.closest('#ai-decision-notes-root'));

    const roots: HTMLElement[] = [];
    const refs: ComposerRef[] = [];
    for (const editor of editors) {
      const root =
        climbUntil(editor, (el) => Boolean(el.querySelector('input[type="file"]')), 8) ??
        editor.closest<HTMLElement>(S.composerRoot) ??
        editor.parentElement;
      if (!root || roots.includes(root)) continue;
      roots.push(root);
      refs.push({
        form: root,
        editor,
        placement: 'unknown',
        conversationId: null,
        draft: this.isNewChatPage(),
        visible: isVisible(root) || isVisible(editor),
      });
    }
    return refs;
  }

  getActiveComposer(): ComposerRef | null {
    const refs = this.getComposerRefs();
    const visible = refs.filter((ref) => ref.visible);
    return (visible[0] ?? refs[0]) ?? null;
  }

  getComposer(): HTMLElement | null {
    return this.getActiveComposer()?.editor ?? null;
  }

  getNewChatControl(): HTMLElement | null {
    const textNodes = Array.from(document.querySelectorAll<HTMLElement>(S.newChatText)).filter((el) =>
      /开启新对话|新对话|new chat/i.test(textOf(el)),
    );
    const visibleText = textNodes.find(isVisible) ?? textNodes[0];
    if (visibleText) return visibleText;

    const rail = Array.from(document.querySelectorAll<HTMLElement>(S.newChatRail));
    const visibleRail = rail[2] && isVisible(rail[2]) ? rail[2] : rail.find(isVisible);
    if (visibleRail) return visibleRail;

    const links = Array.from(document.querySelectorAll<HTMLElement>('a[href="/"]')).filter(
      (el) => !el.closest('#ai-decision-notes-root'),
    );
    return links.find(isVisible) ?? links[0] ?? null;
  }

  getUploadInput(ref: ComposerRef): HTMLInputElement | null {
    const inputs = Array.from(ref.form.querySelectorAll<HTMLInputElement>('input[type="file"]'));
    const usable = inputs.filter((input) => {
      const accept = (input.getAttribute('accept') ?? '').toLowerCase();
      if (!accept) return true;
      return /\.md|\.txt|text\/|pdf|docx|application\//.test(accept);
    });
    return usable.find((input) => input.multiple) ?? usable[0] ?? inputs[0] ?? null;
  }

  countAttachmentChips(ref: ComposerRef): number {
    const chips = ref.form.querySelectorAll(
      '[class*="file-item"], [class*="fileItem"], [class*="attachment-item"], [class*="file-list"] > *',
    );
    if (chips.length) return chips.length;
    return ref.form.matches('._1d5e44c') || ref.form.querySelector('._1d5e44c') ? 1 : 0;
  }

  getTurnKeys(): string[] {
    const root = this.activeListRoot() ?? document;
    return Array.from(root.querySelectorAll<HTMLElement>(S.unit))
      .map((el) => el.getAttribute('data-virtual-list-item-key') ?? '')
      .filter(Boolean);
  }

  findMessageElement(messageId: string): HTMLElement | null {
    const hit = this.getMessageUnits().find((unit) => unit.id === messageId);
    if (hit) return hit.element;
    const root = this.activeListRoot() ?? document;
    return root.querySelector<HTMLElement>(`[data-virtual-list-item-key="${cssEscape(messageId)}"]`);
  }

  isStreaming(): boolean {
    return this.isBusy();
  }

  isBusy(): boolean {
    if (document.querySelector('.bf38813a svg[data-icon="spin"]')) return true;
    const send = document.querySelector<HTMLElement>(S.send);
    if (send?.querySelector('svg rect')) return true;
    if (document.querySelector('[data-testid*="stop"]')) return true;
    const thinking = document.querySelector<HTMLElement>(S.thinking);
    return Boolean(thinking && /思考中|Thinking/i.test(thinking.textContent ?? ''));
  }

  supportsMessageIndex(): boolean {
    return false;
  }

  getSqueezeTarget(): HTMLElement | null {
    return document.querySelector<HTMLElement>('._7780f2e');
  }

  getUnavailableReason(): string | null {
    if (this.isNewChatPage()) return null;
    if (!this.activeListRoot() || !this.getMessageUnits().length) {
      return '未识别到 DeepSeek 对话消息，请确认页面已加载完成';
    }
    return null;
  }
}
