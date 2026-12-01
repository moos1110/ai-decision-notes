import type { Role } from '../shared/types';
import { setUploadFiles, sleep, waitFor } from '../core/new-chat';
import {
  climbUntil,
  dedupeUnits,
  ensurePendingId,
  hashText,
  isVisible,
  rotatePendingId,
  stripSuffix,
  textOf,
} from './common';
import type { AttachIo, AttachOutcome, ComposerRef, MessageUnit, PlatformAdapter } from './types';

/**
 * 千问（www.qianwen.com）适配器：普通聊天 + Go 工作模式。
 *
 * - 普通会话 `/chat/<id>`，草稿 `/` 或 `/chat`；
 * - Go 任务 `/chat/workbench/<encodeURIComponent(taskId)>`，新任务 `/chat/workbench`。
 * - 每轮 `.chat-round[data-chat]`；用户正文 `.question-text-card`。
 * - Go 每轮有两个 `.answer-common-card`：执行过程里的那个祖先含 `execution-process`，
 *   最终回复的不含；正文必须取后者，否则会把思考/工具过程当正文。
 * - composer 是没有 form 的 Slate 编辑器，根节点 `[data-chat-input-shell]`。
 */

const HOST_ID = 'ai-decision-notes-root';

const S = {
  list: '.message-list-scroll-container',
  row: '.chat-round[data-chat]',
  question: '[class*="message-select-wrapper-question"]',
  answer: '[class*="message-select-wrapper-answer"]',
  questionBody: '.question-text-card',
  answerBody: '.answer-common-card',
  answerFallback: '.chat-answers-card-wrap',
  process: '[class*="execution-process"]',
  markdown: '.qk-markdown',
  complete: 'qk-markdown-complete',
  sessionActive: '[data-session-active="true"][data-session-id]',
  taskItem: '[data-task-id][class*="navItemSelected"]',
  taskTrigger: '[data-task-navigation-trigger]',
  newChat: '[data-session-switch-target="new-chat"]',
  newTaskLink: 'a[href*="/chat/workbench"]',
  newTaskButton: 'button[aria-label="新建任务"]',
  composerShell: '[data-chat-input-shell="true"]',
  composerLayout: '[data-chat-input-layout="true"]',
  composerFallback: '[class*="composerHost"]',
  editor:
    '[contenteditable="true"][data-slate-editor="true"], [role="textbox"][contenteditable="true"]',
  attachButtons: 'button[aria-label], [role="button"][aria-label]',
  stop: 'button[aria-label*="停止"]',
  switchState: '[data-session-switch-state]',
} as const;

const ATTACH_LABELS = ['添加附件', '上传文件', '上传', '附件'] as const;

const CHIP_SELECTOR =
  '[class*="attachment"], [class*="upload-card"], [class*="file-card"], [class*="fileItem"], [class*="file-item"]';

function pathOf(): string {
  return location.pathname.replace(/\/+$/, '') || '/';
}

function cssEscape(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(value);
  return value.replace(/["\\]/g, '\\$&');
}

/** accept 只列图片时不能用于挂载 Markdown */
function isImageOnlyAccept(accept: string): boolean {
  const parts = accept
    .split(',')
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
  return parts.length > 0 && parts.every((part) => part.startsWith('image/'));
}

function buildTransfer(file: File): DataTransfer {
  const transfer = new DataTransfer();
  transfer.items.add(file);
  return transfer;
}

function dragEvent(type: string, transfer: DataTransfer): DragEvent {
  return new DragEvent(type, {
    bubbles: true,
    cancelable: true,
    composed: true,
    dataTransfer: transfer,
  });
}

export class QianwenAdapter implements PlatformAdapter {
  id = 'qianwen';
  name = '千问';

  matches(url: string): boolean {
    return /^https:\/\/(www\.)?qianwen\.com(\/|$)/.test(url);
  }

  isNewChatPage(): boolean {
    const path = pathOf();
    return path === '/' || path === '/chat' || path === '/chat/workbench';
  }

  newChatUrl(): string {
    return this.isWorkbench()
      ? 'https://www.qianwen.com/chat/workbench'
      : 'https://www.qianwen.com/';
  }

  getConversationId(): string {
    const path = pathOf();
    const task = /^\/chat\/workbench\/([^/?#]+)/.exec(path);
    if (task) {
      try {
        return decodeURIComponent(task[1]);
      } catch {
        return task[1];
      }
    }
    const chat = /^\/chat\/([^/?#]+)/.exec(path);
    // workbench 是 Go 入口，不是普通会话 ID
    if (chat && chat[1] !== 'workbench') return chat[1];
    return ensurePendingId(this.id);
  }

  rotateConversationId(): string {
    return rotatePendingId(this.id);
  }

  getConversationTitle(): string {
    if (this.isNewChatPage()) return this.isWorkbench() ? '新任务' : '新对话';

    if (this.isWorkbench()) {
      const item = this.currentTaskItem();
      if (item) {
        const trigger = item.querySelector<HTMLElement>(S.taskTrigger);
        const label = (trigger?.getAttribute('aria-label') ?? '').trim();
        const title = label || textOf(trigger) || textOf(item);
        if (title) return title;
      }
    } else {
      const fromSession = textOf(document.querySelector<HTMLElement>(S.sessionActive));
      if (fromSession) return fromSession;
    }

    return stripSuffix(document.title, ['千问-阿里 AI 助手', '千问']) || '未命名对话';
  }

  getScrollContainer(): HTMLElement | null {
    const lists = Array.from(document.querySelectorAll<HTMLElement>(S.list)).filter(
      (el) => !el.closest(`#${HOST_ID}`),
    );
    if (lists.length) {
      return lists.sort((a, b) => {
        const diff =
          b.querySelectorAll(S.row).length - a.querySelectorAll(S.row).length;
        if (diff) return diff;
        return Number(isVisible(b)) - Number(isVisible(a));
      })[0];
    }

    const first = document.querySelector<HTMLElement>(S.row);
    if (!first) return null;
    const strict = climbUntil(
      first,
      (el) => {
        const style = getComputedStyle(el);
        return (
          (style.overflowY === 'auto' || style.overflowY === 'scroll') &&
          el.scrollHeight > el.clientHeight + 24
        );
      },
      16,
    );
    if (strict) return strict;
    return climbUntil(
      first,
      (el) => {
        const style = getComputedStyle(el);
        return style.overflowY === 'auto' || style.overflowY === 'scroll';
      },
      16,
    );
  }

  getMessageUnits(): MessageUnit[] {
    const scope: ParentNode = this.getScrollContainer() ?? document;
    const rows = Array.from(scope.querySelectorAll<HTMLElement>(S.row)).filter(
      (row) => !row.closest(`#${HOST_ID}`),
    );

    const units: MessageUnit[] = [];
    rows.forEach((row) => {
      units.push(...this.buildRowUnits(row, units.length));
    });

    const lastAi = [...units].reverse().find((unit) => unit.role === 'assistant');
    for (const unit of units) unit.streaming = false;
    if (lastAi) lastAi.streaming = this.isAnswerStreaming(lastAi.contentElement);

    return dedupeUnits(units);
  }

  getUnitForNode(node: Node | null): MessageUnit | null {
    if (!node) return null;
    const el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
    if (!el) return null;
    if (el.closest(`#${HOST_ID}`)) return null;
    // 输入框不是消息正文
    if (el.closest(S.composerShell) || el.closest(S.composerLayout)) return null;

    const wrapper = el.closest<HTMLElement>(`${S.question}, ${S.answer}`);
    if (!wrapper) return null;
    const row = wrapper.closest<HTMLElement>(S.row);
    if (!row) return null;

    return (
      this.buildRowUnits(row, 0).find(
        (unit) => unit.element === wrapper || unit.element.contains(el),
      ) ?? null
    );
  }

  getComposerRefs(): ComposerRef[] {
    const editors = Array.from(document.querySelectorAll<HTMLElement>(S.editor)).filter(
      (editor) => !editor.closest(`#${HOST_ID}`),
    );
    const draft = this.isNewChatPage();
    const roots: HTMLElement[] = [];
    const refs: ComposerRef[] = [];

    for (const editor of editors) {
      const root =
        editor.closest<HTMLElement>(S.composerShell) ??
        editor.closest<HTMLElement>(S.composerLayout) ??
        editor.closest<HTMLElement>(S.composerFallback) ??
        editor.parentElement;
      if (!root || roots.includes(root)) continue;
      roots.push(root);
      refs.push({
        form: root,
        editor,
        placement: draft ? 'home' : 'thread',
        conversationId: draft ? null : this.getConversationId(),
        draft,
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
    const workbench = this.isWorkbench();

    if (workbench) {
      const links = Array.from(document.querySelectorAll<HTMLElement>(S.newTaskLink)).filter(
        (el) => !el.closest(`#${HOST_ID}`) && textOf(el).includes('新任务'),
      );
      const link = links.find(isVisible) ?? links[0];
      if (link) return link;

      const button = Array.from(document.querySelectorAll<HTMLElement>(S.newTaskButton)).find(
        (el) => !el.closest(`#${HOST_ID}`),
      );
      if (button) return button;
    } else {
      const nodes = Array.from(document.querySelectorAll<HTMLElement>(S.newChat)).filter(
        (el) => !el.closest(`#${HOST_ID}`),
      );
      const hit = nodes.find(isVisible) ?? nodes[0];
      if (hit) return hit;
    }

    return this.findControlByText(workbench ? ['新任务'] : ['新对话']);
  }

  getUploadInput(ref: ComposerRef): HTMLInputElement | null {
    const usable = (input: HTMLInputElement) =>
      !isImageOnlyAccept(input.getAttribute('accept') ?? '');

    const local = Array.from(
      ref.form.querySelectorAll<HTMLInputElement>('input[type="file"]'),
    ).filter(usable);
    if (local.length) return local.find((input) => input.multiple) ?? local[0];

    const all = Array.from(
      document.querySelectorAll<HTMLInputElement>('input[type="file"]'),
    ).filter((input) => !input.closest(`#${HOST_ID}`) && usable(input));
    return all.find((input) => input.multiple) ?? all[0] ?? null;
  }

  countAttachmentChips(ref: ComposerRef): number {
    return Array.from(ref.form.querySelectorAll<HTMLElement>(CHIP_SELECTOR)).filter(
      (el) => !el.matches('button') && !el.closest('button'),
    ).length;
  }

  getUploadDropTarget(ref: ComposerRef): Element | null {
    return ref.form;
  }

  async attachFile(ref: ComposerRef, file: File, io: AttachIo): Promise<AttachOutcome> {
    const baseline = io.countChips();
    const hasEvidence = () =>
      io.hasFilename(file.name) ||
      io.countChips() > baseline ||
      this.countAttachmentChips(ref) > baseline;
    let attempted = false;

    if (hasEvidence()) return 'ok';

    const input = this.getUploadInput(ref);
    if (input) {
      attempted = true;
      const result = setUploadFiles(input, file);
      if (result === 'write-failed') return 'write-failed';
      if (await this.waitForAttachment(ref, baseline, file, io, 1500)) return 'ok';
    } else {
      // 快照里没有常驻 file input：点附件按钮，等待菜单/上传器动态挂载
      const button = this.findAttachButton(ref);
      if (button) {
        attempted = true;
        const before = new Set(
          Array.from(document.querySelectorAll<HTMLInputElement>('input[type="file"]')),
        );
        button.click();
        const appeared = await waitFor<HTMLInputElement>(
          () => this.getUploadInput(ref) ?? this.findNewFileInput(before),
          2000,
          100,
        );
        if (appeared) {
          const result = setUploadFiles(appeared, file);
          if (result === 'write-failed') return 'write-failed';
          if (await this.waitForAttachment(ref, baseline, file, io, 1500)) return 'ok';
        }
      }
    }

    const target = this.getUploadDropTarget(ref);
    if (!target) return attempted ? 'unverified' : 'unsupported';
    if (!target.isConnected) return attempted ? 'unverified' : 'unsupported';

    attempted = true;
    try {
      const transfer = buildTransfer(file);
      for (const type of ['dragenter', 'dragover', 'drop'] as const) {
        target.dispatchEvent(dragEvent(type, transfer));
      }
    } catch {
      return 'dispatch-failed';
    }

    if (await this.waitForAttachment(ref, baseline, file, io, 1500)) return 'ok';
    return attempted ? 'unverified' : 'unsupported';
  }

  getTurnKeys(): string[] {
    const keys = Array.from(document.querySelectorAll<HTMLElement>(S.row))
      .filter((row) => !row.closest(`#${HOST_ID}`))
      .map((row) => row.getAttribute('data-chat')?.trim() ?? '')
      .filter(Boolean);
    return [...new Set(keys)];
  }

  findMessageElement(messageId: string): HTMLElement | null {
    const hit = this.getMessageUnits().find((unit) => unit.id === messageId);
    if (hit) return hit.element;

    const match = /^(.*):(user|assistant)(?::(\d+))?$/.exec(messageId);
    if (!match) return null;
    const row = document.querySelector<HTMLElement>(
      `.chat-round[data-chat="${cssEscape(match[1])}"]`,
    );
    if (!row) return null;
    const selector = match[2] === 'user' ? S.question : S.answer;
    const wrappers = Array.from(row.querySelectorAll<HTMLElement>(selector));
    const index = Number(match[3] ?? '1') || 1;
    return wrappers[index - 1] ?? wrappers[0] ?? null;
  }

  isStreaming(): boolean {
    return this.isBusy();
  }

  isBusy(): boolean {
    const stop = document.querySelector<HTMLElement>(S.stop);
    if (stop && !stop.hidden && stop.style.display !== 'none') return true;

    const state = document
      .querySelector<HTMLElement>(S.switchState)
      ?.getAttribute('data-session-switch-state');
    if (state && state !== 'ready') return true;

    // 只检查最后一轮，避免历史里残留的未完成节点把页面永久判成忙
    const rounds = this.rounds();
    const last = rounds[rounds.length - 1];
    if (!last) return false;
    const answer = last.querySelector<HTMLElement>(S.answer);
    if (!answer) return false;
    const card = this.finalAnswerCards(answer).pop();
    if (!card) return false;
    const markdown = this.lastMarkdown(card);
    return Boolean(markdown && !markdown.classList.contains(S.complete));
  }

  supportsMessageIndex(): boolean {
    return false;
  }

  getSqueezeTarget(): HTMLElement | null {
    // Go 模式有 main；普通聊天快照没有 main，退回主内容列，否则面板会悬浮在对话上
    return (
      document.querySelector<HTMLElement>('main') ??
      document.querySelector<HTMLElement>('.mainContent-FPQMqL') ??
      document.querySelector<HTMLElement>('[data-session-switch-state]')
    );
  }

  getUnavailableReason(): string | null {
    if (this.isNewChatPage()) return null;
    const rounds = this.rounds();
    if (!rounds.length) {
      if (this.isWorkbench() && document.querySelector(S.process)) {
        return '千问任务仍在执行或仅包含工作过程，暂未识别到可标注的最终回复。';
      }
      return '未识别到千问对话消息，请确认会话已加载完成';
    }
    if (this.isWorkbench() && !this.getMessageUnits().some((unit) => unit.role === 'assistant')) {
      return '千问任务仍在执行或仅包含工作过程，暂未识别到可标注的最终回复。';
    }
    return null;
  }

  // ------------------------------------------------------------------ 内部工具

  private isWorkbench(): boolean {
    const path = pathOf();
    if (path === '/chat/workbench' || path.startsWith('/chat/workbench/')) return true;
    return Boolean(
      document.querySelector('[data-session-switch-surface="claw-chat"]'),
    );
  }

  private currentTaskItem(): HTMLElement | null {
    const selected = document.querySelector<HTMLElement>(S.taskItem);
    if (selected) return selected;
    const mainId = document
      .querySelector<HTMLElement>('main[data-session-id]')
      ?.getAttribute('data-session-id');
    if (!mainId) return null;
    return document.querySelector<HTMLElement>(`[data-task-id="${cssEscape(mainId)}"]`);
  }

  private rounds(): HTMLElement[] {
    const scope: ParentNode = this.getScrollContainer() ?? document;
    return Array.from(scope.querySelectorAll<HTMLElement>(S.row)).filter(
      (row) => !row.closest(`#${HOST_ID}`),
    );
  }

  private buildRowUnits(row: HTMLElement, startOrder: number): MessageUnit[] {
    const rowId = row.getAttribute('data-chat')?.trim() ?? '';
    const base = rowId || hashText(`row|${textOf(row).slice(0, 120)}`);
    const wrappers = Array.from(
      row.querySelectorAll<HTMLElement>(`${S.question}, ${S.answer}`),
    );
    const seen: Record<'user' | 'assistant', number> = { user: 0, assistant: 0 };
    const units: MessageUnit[] = [];

    wrappers.forEach((wrapper, i) => {
      const role: Role = wrapper.matches(S.question) ? 'user' : 'assistant';
      seen[role] += 1;
      const id =
        seen[role] === 1 ? `${base}:${role}` : `${base}:${role}:${seen[role]}`;
      const contentElement =
        role === 'user'
          ? (wrapper.querySelector<HTMLElement>(S.questionBody) ?? wrapper)
          : this.pickAnswerBody(wrapper);

      units.push({
        id,
        role,
        index: -1,
        order: startOrder + i,
        element: wrapper,
        contentElement,
        streaming: false,
      });
    });

    return units;
  }

  private pickAnswerBody(wrapper: HTMLElement): HTMLElement {
    const card = this.finalAnswerCards(wrapper).pop();
    if (card) return card;
    return wrapper.querySelector<HTMLElement>(S.answerFallback) ?? wrapper;
  }

  /** 排除执行过程卡片，只保留真正的最终回复 */
  private finalAnswerCards(wrapper: HTMLElement): HTMLElement[] {
    return Array.from(wrapper.querySelectorAll<HTMLElement>(S.answerBody)).filter(
      (card) => !card.closest(S.process),
    );
  }

  private lastMarkdown(card: HTMLElement): HTMLElement | null {
    const list = card.matches(S.markdown)
      ? [card]
      : Array.from(card.querySelectorAll<HTMLElement>(S.markdown));
    return list[list.length - 1] ?? null;
  }

  private isAnswerStreaming(contentElement: HTMLElement): boolean {
    const markdown = this.lastMarkdown(contentElement);
    return Boolean(markdown && !markdown.classList.contains(S.complete));
  }

  private findNewFileInput(before: Set<HTMLInputElement>): HTMLInputElement | null {
    return (
      Array.from(document.querySelectorAll<HTMLInputElement>('input[type="file"]')).find(
        (input) =>
          !before.has(input) &&
          !input.closest(`#${HOST_ID}`) &&
          !isImageOnlyAccept(input.getAttribute('accept') ?? ''),
      ) ?? null
    );
  }

  private findAttachButton(ref: ComposerRef): HTMLElement | null {
    const search = (root: ParentNode): HTMLElement | null => {
      const buttons = Array.from(root.querySelectorAll<HTMLElement>(S.attachButtons)).filter(
        (el) => !el.closest(`#${HOST_ID}`),
      );
      for (const label of ATTACH_LABELS) {
        const exact =
          buttons.find(
            (el) => (el.getAttribute('aria-label') ?? '').trim() === label && isVisible(el),
          ) ?? buttons.find((el) => (el.getAttribute('aria-label') ?? '').trim() === label);
        if (exact) return exact;
      }
      return (
        buttons.find(
          (el) =>
            ATTACH_LABELS.some((label) =>
              (el.getAttribute('aria-label') ?? '').includes(label),
            ) && isVisible(el),
        ) ??
        buttons.find((el) =>
          ATTACH_LABELS.some((label) =>
            (el.getAttribute('aria-label') ?? '').includes(label),
          ),
        ) ??
        null
      );
    };
    return search(ref.form) ?? search(document);
  }

  private async waitForAttachment(
    ref: ComposerRef,
    baseline: number,
    file: File,
    io: AttachIo,
    timeout: number,
  ): Promise<boolean> {
    const started = Date.now();
    const check = () =>
      io.hasFilename(file.name) ||
      io.countChips() > baseline ||
      this.countAttachmentChips(ref) > baseline;
    if (check()) return true;
    while (Date.now() - started < timeout) {
      await sleep(120);
      if (check()) return true;
    }
    return false;
  }

  private findControlByText(texts: string[]): HTMLElement | null {
    const candidates = Array.from(
      document.querySelectorAll<HTMLElement>(
        'a, button, [role="button"], [data-session-switch-target]',
      ),
    );
    const exact = candidates.find(
      (el) => !el.closest(`#${HOST_ID}`) && isVisible(el) && texts.includes(textOf(el)),
    );
    if (exact) return exact;

    // 文本落在 span 上时，向上找可点击祖先
    for (const span of Array.from(document.querySelectorAll<HTMLElement>('span'))) {
      if (span.childElementCount > 0) continue;
      if (span.closest(`#${HOST_ID}`) || !isVisible(span)) continue;
      if (!texts.includes(textOf(span))) continue;
      return span.closest<HTMLElement>('a, button, [role="button"]') ?? span;
    }
    return null;
  }
}
