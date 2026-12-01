import type { Role } from '../shared/types';
import {
  absoluteTop,
  dedupeUnits,
  ensurePendingId,
  hashText,
  isVisible,
  rotatePendingId,
  stripSuffix,
  textOf,
} from './common';
import type { AttachIo, AttachPrepare, ComposerRef, MessageUnit, PlatformAdapter } from './types';

/**
 * 豆包适配器（聊天模式 + 云电脑模式共用一套 DOM）。
 *
 * - 会话 `/chat/<数字>`，草稿 `/chat`；SPA，composer 会被复用。
 * - 没有 <form>；composer 根是 `#input-engine-container[data-testid=chat_input]`。
 * - 一条 AI 回复可能有多个 `message_text_content`，正文根必须用整条 `message_content`。
 * - 云电脑模式 composer 里没有 file input；跨站挂载前需要切回「对话」。
 */

const S = {
  list: '[data-testid="message-list"]',
  row: '[data-testid="union_message"]',
  message: '[data-testid="send_message"], [data-testid="receive_message"], [data-message-role]',
  content: '[data-testid="message_content"]',
  textContent: '[data-testid="message_text_content"]',
  composerRoot: '#input-engine-container[data-testid="chat_input"], [data-testid="chat_input"]',
  editor: '[data-testid="chat_input_input"] .tiptap.ProseMirror, [data-testid="chat_input"] [contenteditable="true"]',
  actionMode: '[data-testid="chat_input_action_mode"]',
  uploadPortal: '[data-testid="upload-file-input"]',
  newChat: '[data-testid="create_conversation_button"]',
  officeTask: '[data-testid="create_office_task_button"]',
  breakButton: '[data-testid="chat_input_local_break_button"]',
  loading: '[data-testid="message_loading"]',
  title: '[data-conversation-title-text="true"]',
} as const;

function cssEscape(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(value);
  return value.replace(/["\\]/g, '\\$&');
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class DoubaoAdapter implements PlatformAdapter {
  id = 'doubao';
  name = '豆包';

  matches(url: string): boolean {
    return /^https:\/\/(www\.)?doubao\.com(\/|$)/.test(url);
  }

  isNewChatPage(): boolean {
    return !/\/chat\/\d{6,}/.test(location.pathname);
  }

  newChatUrl(): string {
    return 'https://www.doubao.com/chat/';
  }

  getConversationId(): string {
    const match = /\/chat\/(\d{6,})/.exec(location.pathname);
    return match ? match[1] : ensurePendingId(this.id);
  }

  rotateConversationId(): string {
    return rotatePendingId(this.id);
  }

  getConversationTitle(): string {
    const el = document.querySelector<HTMLElement>(S.title);
    const fromDom = textOf(el);
    if (fromDom) return fromDom;
    return stripSuffix(document.title, ['豆包']) || '未命名对话';
  }

  getScrollContainer(): HTMLElement | null {
    const list = document.querySelector<HTMLElement>(S.list);
    if (!list) return null;
    const named = Array.from(list.querySelectorAll<HTMLElement>('[class*="scroller"]')).find(
      (el) => getComputedStyle(el).overflowY !== 'visible' || el.scrollHeight > el.clientHeight + 16,
    );
    if (named) return named;
    let el: HTMLElement | null = list;
    while (el && el !== document.body) {
      const style = getComputedStyle(el);
      if ((style.overflowY === 'auto' || style.overflowY === 'scroll') && el.scrollHeight > el.clientHeight + 24) {
        return el;
      }
      el = el.parentElement;
    }
    return named ?? list;
  }

  private buildUnit(row: HTMLElement, scrollEl: Element | null): MessageUnit | null {
    const msg = row.querySelector<HTMLElement>(S.message);
    if (!msg) return null;
    const roleRaw = (msg.getAttribute('data-message-role') ?? '').toLowerCase();
    const role: Role | null = roleRaw === 'assistant' ? 'assistant' : roleRaw === 'user' ? 'user' : null;
    if (!role) return null;

    const content = msg.querySelector<HTMLElement>(S.content);
    if (!content) return null;

    const id =
      content.getAttribute('data-message-id') ||
      hashText(`${role}|${textOf(content).slice(0, 200)}`);
    // AI 用整条 message_content（云电脑一条回复有多个 text 块）；用户用纯文本块
    const contentElement =
      role === 'assistant' ? content : (content.querySelector<HTMLElement>(S.textContent) ?? content);
    const streaming = Array.from(content.querySelectorAll<HTMLElement>(S.textContent)).some(
      (el) => el.getAttribute('data-streaming') === 'true',
    );

    return {
      id,
      role,
      index: -1,
      order: absoluteTop(row, scrollEl),
      element: msg,
      contentElement,
      streaming,
    };
  }

  getMessageUnits(): MessageUnit[] {
    const list = document.querySelector<HTMLElement>(S.list);
    if (!list) return [];
    const scroll = this.getScrollContainer();
    const units = Array.from(list.querySelectorAll<HTMLElement>(S.row))
      .map((row) => this.buildUnit(row, scroll))
      .filter((unit): unit is MessageUnit => Boolean(unit));
    return dedupeUnits(units).sort((a, b) => a.order - b.order);
  }

  getUnitForNode(node: Node | null): MessageUnit | null {
    if (!node) return null;
    const el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
    const content = el?.closest<HTMLElement>(S.content);
    if (!content) return null;
    const id = content.getAttribute('data-message-id') ?? '';
    const units = this.getMessageUnits();
    const hit = units.find((unit) => unit.id === id);
    if (hit) return hit;
    const row = content.closest<HTMLElement>(S.row);
    return row ? this.buildUnit(row, this.getScrollContainer()) : null;
  }

  getComposerRefs(): ComposerRef[] {
    const editors = Array.from(document.querySelectorAll<HTMLElement>(S.editor)).filter(
      (editor) => !editor.closest('#ai-decision-notes-root'),
    );
    const roots: HTMLElement[] = [];
    const refs: ComposerRef[] = [];
    for (const editor of editors) {
      const root = editor.closest<HTMLElement>(S.composerRoot) ?? editor.parentElement;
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
    const nodes = Array.from(document.querySelectorAll<HTMLElement>(S.newChat)).filter(
      (el) => !el.closest(S.officeTask) && !el.closest('#ai-decision-notes-root'),
    );
    const visible = nodes.find((el) => isVisible(el));
    return visible ?? nodes[0] ?? null;
  }

  getUploadInput(ref: ComposerRef): HTMLInputElement | null {
    const local = Array.from(ref.form.querySelectorAll<HTMLInputElement>('input[type="file"]'));
    if (local.length) {
      return local.find((input) => (input.getAttribute('accept') ?? '').includes('.md')) ?? local[0];
    }
    // 聊天模式的第二个 input 在 body 下的 radix portal 里
    return document.querySelector<HTMLInputElement>(S.uploadPortal);
  }

  countAttachmentChips(ref: ComposerRef): number {
    return ref.form.querySelectorAll(
      '[class*="attachment"], [class*="upload-preview"], [data-testid*="file-preview"], [class*="file-card"]',
    ).length;
  }

  getTurnKeys(): string[] {
    return Array.from(document.querySelectorAll<HTMLElement>(`${S.content}[data-message-id]`))
      .map((el) => el.getAttribute('data-message-id') ?? '')
      .filter(Boolean);
  }

  findMessageElement(messageId: string): HTMLElement | null {
    const hit = this.getMessageUnits().find((unit) => unit.id === messageId);
    if (hit) return hit.element;
    return (
      document
        .querySelector<HTMLElement>(`${S.content}[data-message-id="${cssEscape(messageId)}"]`)
        ?.closest<HTMLElement>(S.message) ?? null
    );
  }

  isStreaming(): boolean {
    return this.isBusy();
  }

  isBusy(): boolean {
    if (document.querySelector(`${S.list} [data-streaming="true"]`)) return true;
    const brk = document.querySelector<HTMLElement>(S.breakButton);
    if (brk && isVisible(brk)) return true;
    return Boolean(document.querySelector(S.loading));
  }

  supportsMessageIndex(): boolean {
    return false;
  }

  getUnavailableReason(): string | null {
    if (this.isNewChatPage()) return null;
    if (!document.querySelector(S.list)) return '未识别到豆包对话消息（当前可能不是会话页）';
    return null;
  }

  /** 云电脑模式：composer 里没有 file input，挂载前需要切回「对话」 */
  private cloudMode(): boolean {
    return textOf(document.querySelector<HTMLElement>(S.actionMode)) === '云电脑';
  }

  async prepareAttach(_ref: ComposerRef, _io: AttachIo): Promise<AttachPrepare> {
    if (!this.cloudMode()) return 'ready';
    const btn = document.querySelector<HTMLElement>(S.actionMode);
    if (!btn) return 'failed';
    btn.click();
    await sleep(300);

    // 弹层结构未在快照中：只接受可见、精确文本「对话/聊天」的候选项，绝不按位置猜
    for (const selector of ['[role="menuitem"]', '[role="option"]', 'button', 'li', 'div']) {
      const item = Array.from(document.querySelectorAll<HTMLElement>(selector)).find(
        (el) => isVisible(el) && !el.contains(btn) && /^(对话|聊天)$/.test(textOf(el)),
      );
      if (item) {
        item.click();
        break;
      }
    }

    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      if (!this.cloudMode()) return 'switched';
      await sleep(120);
    }
    return 'failed';
  }
}
