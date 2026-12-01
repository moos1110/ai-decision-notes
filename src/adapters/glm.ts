import type { Role } from '../shared/types';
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
import type { ComposerRef, MessageUnit, PlatformAdapter } from './types';

/**
 * 智谱清言（chatglm.cn / AgentMore）适配器。
 *
 * - 路由：`/` 首页；`/chat/general/:chatId` 普通对话；`/chat/:clawId/:chatId` 任务（工作模式）。
 * - composer：`.chat-sender` + `textarea.el-textarea__inner`，无 form；有 `input.file-input[type=file]`。
 * - 消息没有平台 ID：用「角色 + 正文前 120 字」哈希生成稳定 ID（流式增长时前缀不变）。
 * - 一条回复可能有多个 `.part-bubble`，正文根取 `.assistant-message-item__content`。
 * - 群聊 / 分享页暂不适配，`getUnavailableReason` 明确提示。
 */

const S = {
  list: '.chat-list',
  row: '.chat-list__message-row',
  user: '.user-message-item',
  userBody: '.user-message-item__text-content',
  userBubble: '.user-message-item__text-bubble',
  userContent: '.user-message-item__content',
  ai: '.assistant-message-item',
  aiBody: '.assistant-message-item__content',
  aiBubble: '.assistant-message-item__bubble-content',
  aiWrapper: '.message-content-wrapper',
  partBubble: '.part-bubble',
  running:
    '.think-title.is-running, .thinking-header .header-title.is-running, .thinking-step .step-status.is-running, .todo-status.in_progress',
  terminal: '.assistant-message-item__terminated, .assistant-message-item__error',
  sender: '.chat-sender',
  editor: 'textarea.el-textarea__inner',
  inputBox: '.input-box-wrapper',
  fileInput: 'input.file-input[type="file"]',
  stop: 'button.send-button--stop',
  thinkingBubble: '.bubble.thinking',
  historyLoading: '.history-loading',
  newChatNav: '.sidebar-nav__item[aria-label="新对话"]',
  newChatRecent: '.sidebar-recent__action[aria-label="新对话"]',
  selectedRow: '.sidebar-recent__row--selected[aria-label]',
} as const;

const HOST_RE = /^https:\/\/chatglm\.cn(\/|$)/;
const HOST_ID = 'ai-decision-notes-root';

/** 真实会话行上的平台属性 */
const ATTR = {
  id: 'data-message-id',
  history: 'data-history-id',
  role: 'data-message-role',
  status: 'data-message-status',
} as const;

/** 只有明确「进行中」的状态才算忙；error/abort/intervene 一律按已结束处理，避免永久 busy */
const STATUS_ACTIVE = new Set(['loading', 'pending']);
const STATUS_SETTLED = new Set(['finish', 'error', 'abort', 'aborted', 'intervene']);

const noted = new Set<string>();
/** 只在 localStorage['aidn:debug']==='1' 时输出一次，便于拿到真实页面后校准兜底链 */
function note(key: string, data?: unknown): void {
  try {
    if (localStorage.getItem('aidn:debug') !== '1') return;
  } catch {
    return;
  }
  if (noted.has(key)) return;
  noted.add(key);
  console.debug(`[aidn:glm] ${key}`, data ?? '');
}

function pathOf(): string {
  return location.pathname;
}

export class GlmAdapter implements PlatformAdapter {
  id = 'glm';
  name = '智谱清言';

  matches(url: string): boolean {
    return HOST_RE.test(url);
  }

  isNewChatPage(): boolean {
    return pathOf() === '/';
  }

  newChatUrl(): string {
    return 'https://chatglm.cn/';
  }

  getConversationId(): string {
    const path = pathOf();
    const general = /^\/chat\/general\/([^/?#]+)/.exec(path);
    if (general) return general[1];
    const group = /^\/chat\/group\/([^/?#]+)/.exec(path);
    if (group) return group[1];
    const showcase = /^\/chat\/showcase\/([^/?#]+)/.exec(path);
    if (showcase) return showcase[1];
    const task = /^\/chat\/([^/?#]+)\/([^/?#]+)/.exec(path);
    if (task) return task[2];
    return ensurePendingId(this.id);
  }

  rotateConversationId(): string {
    return rotatePendingId(this.id);
  }

  getConversationTitle(): string {
    if (this.isNewChatPage()) return '新对话';
    const selected = document.querySelector<HTMLElement>(S.selectedRow);
    const fromSidebar = textOf(selected).replace(/^\[(任务|Agent)\]\s*/, '');
    // aria-label 在 row 上，textContent 可能为空，单独读属性
    const label = (selected?.getAttribute('aria-label') ?? '').replace(/^\[(任务|Agent)\]\s*/, '');
    const title = label || fromSidebar;
    if (title) return title;
    return stripSuffix(document.title, ['智谱清言', 'AgentMore']) || '未命名对话';
  }

  getScrollContainer(): HTMLElement | null {
    const lists = Array.from(document.querySelectorAll<HTMLElement>(S.list)).filter(
      (el) => !el.closest(`#${HOST_ID}`),
    );
    if (lists.length) {
      return lists.sort(
        (a, b) =>
          b.querySelectorAll(`${S.user}, ${S.ai}`).length -
          a.querySelectorAll(`${S.user}, ${S.ai}`).length,
      )[0];
    }
    const first = document.querySelector<HTMLElement>(`${S.user}, ${S.ai}`);
    if (!first) return null;
    note('list-fallback-ancestor');
    return climbUntil(
      first,
      (el) => {
        const style = getComputedStyle(el);
        return (
          (style.overflowY === 'auto' || style.overflowY === 'scroll') &&
          el.scrollHeight > el.clientHeight + 24
        );
      },
      12,
    );
  }

  getMessageUnits(): MessageUnit[] {
    const list = this.getScrollContainer();
    if (!list) return [];

    const items = Array.from(list.querySelectorAll<HTMLElement>(`${S.user}, ${S.ai}`)).filter(
      (el) => !el.closest(`#${HOST_ID}`),
    );
    const seen = new Map<string, number>();
    const units: MessageUnit[] = [];

    items.forEach((item, order) => {
      const row = item.closest<HTMLElement>(S.row) ?? item;
      const attrRole = row.getAttribute(ATTR.role);
      const role: Role =
        attrRole === 'user' || attrRole === 'assistant'
          ? attrRole
          : item.matches(S.user)
            ? 'user'
            : 'assistant';
      const contentElement = this.pickBody(item, role);

      const platformId = row.getAttribute(ATTR.id)?.trim();
      const historyId = row.getAttribute(ATTR.history)?.trim();
      let id: string;
      if (platformId) {
        id = platformId;
      } else if (historyId) {
        id = `${historyId}_${role}`;
      } else {
        const head = textOf(contentElement).slice(0, 120);
        const base =
          head.length >= 8
            ? hashText(`${role}|${head}`)
            : (note('id-short-text', { role }),
              hashText(`${role}|${order}|${item.textContent?.length ?? 0}`));
        const occurrence = (seen.get(base) ?? 0) + 1;
        seen.set(base, occurrence);
        id = occurrence === 1 ? base : `${base}~${occurrence}`;
      }

      const status = (row.getAttribute(ATTR.status) ?? '').trim().toLowerCase();
      units.push({
        id,
        role,
        index: -1,
        order,
        element: item,
        contentElement,
        streaming: STATUS_ACTIVE.has(status),
      });
    });

    // 只让最后一条 assistant 承担 streaming，避免历史里的残留状态误报
    const lastAi = [...units].reverse().find((unit) => unit.role === 'assistant');
    for (const unit of units) {
      if (unit !== lastAi) unit.streaming = false;
    }
    if (lastAi) {
      const row = lastAi.element.closest<HTMLElement>(S.row);
      const status = (row?.getAttribute(ATTR.status) ?? '').trim().toLowerCase();
      if (STATUS_ACTIVE.has(status)) {
        lastAi.streaming = true;
      } else if (!status) {
        lastAi.streaming =
          !lastAi.element.querySelector(S.terminal) &&
          Boolean(lastAi.element.querySelector(S.running));
      } else {
        lastAi.streaming = false;
      }
    }

    return dedupeUnits(units);
  }

  private pickBody(item: HTMLElement, role: Role): HTMLElement {
    const chain =
      role === 'user'
        ? [S.userBody, S.userBubble, S.userContent]
        : [S.aiBody, S.aiBubble, S.aiWrapper];
    for (const selector of chain) {
      const hit = item.querySelector<HTMLElement>(selector);
      if (hit) {
        note(`body:${role}:${selector}`);
        return hit;
      }
    }
    if (role === 'assistant') {
      const part = item.querySelector<HTMLElement>(S.partBubble);
      if (part) {
        note('body:assistant:part-bubble');
        return part;
      }
    }
    note(`body:${role}:item`);
    return item;
  }

  getUnitForNode(node: Node | null): MessageUnit | null {
    if (!node) return null;
    const el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
    if (!el) return null;
    if (el.closest(`#${HOST_ID}`) || el.closest(S.sender)) return null;
    if (!el.closest(`${S.user}, ${S.ai}`)) return null;
    return this.getMessageUnits().find((unit) => unit.element.contains(el)) ?? null;
  }

  getComposerRefs(): ComposerRef[] {
    const refs: ComposerRef[] = [];
    const seen = new Set<HTMLElement>();
    document.querySelectorAll<HTMLElement>(S.editor).forEach((editor) => {
      if (editor.closest(`#${HOST_ID}`)) return;
      const root = editor.closest<HTMLElement>(S.sender);
      if (!root || seen.has(root)) return;
      if (root.classList.contains('chat-sender--approval')) {
        note('composer:approval-skip');
        return;
      }
      const box = root.querySelector<HTMLElement>(S.inputBox);
      if (box && (box.hidden || box.style.display === 'none')) {
        note('composer:hidden-skip');
        return;
      }
      seen.add(root);
      refs.push({
        form: root,
        editor,
        placement: this.isNewChatPage() ? 'home' : 'thread',
        conversationId: null,
        draft: this.isNewChatPage(),
        visible: isVisible(root) || isVisible(editor),
      });
    });
    return refs;
  }

  getActiveComposer(): ComposerRef | null {
    const refs = this.getComposerRefs();
    // 审批态 / 隐藏输入框已在 getComposerRefs 里剔除，这里可以安全回退
    return refs.find((ref) => ref.visible) ?? refs[0] ?? null;
  }

  getComposer(): HTMLElement | null {
    return this.getActiveComposer()?.editor ?? null;
  }

  getNewChatControl(): HTMLElement | null {
    const nodes = [
      ...Array.from(document.querySelectorAll<HTMLElement>(S.newChatNav)),
      ...Array.from(document.querySelectorAll<HTMLElement>(S.newChatRecent)),
      ...Array.from(document.querySelectorAll<HTMLElement>('[aria-label="新对话"]')),
    ].filter(
      (el) =>
        !el.closest(`#${HOST_ID}`) && el.getAttribute('aria-label') !== '创建任务',
    );
    return nodes.find((el) => isVisible(el)) ?? nodes[0] ?? null;
  }

  getUploadInput(ref: ComposerRef): HTMLInputElement | null {
    const candidates = Array.from(
      ref.form.querySelectorAll<HTMLInputElement>(`${S.fileInput}, input[type="file"]`),
    ).filter((input) => (input.getAttribute('accept') ?? '').trim() !== 'image/*');
    return candidates.find((input) => input.multiple) ?? candidates[0] ?? null;
  }

  countAttachmentChips(ref: ComposerRef): number {
    const scope = ref.form.closest<HTMLElement>('.chat-footer') ?? ref.form;
    const direct = scope.querySelectorAll('.upload-card, .edit-attachment-card').length;
    if (direct) return direct;
    return scope.querySelectorAll('.upload-list > *').length;
  }

  /** 侧栏会话行没有 id / data-* / href，无法作为轮次键 */
  /** 一轮一个 history_id；用于判断旧线程是否卸载 */
  getTurnKeys(): string[] {
    const list = this.getScrollContainer();
    if (!list) return [];
    const keys = Array.from(list.querySelectorAll<HTMLElement>(S.row))
      .map((row) => row.getAttribute(ATTR.history)?.trim() ?? '')
      .filter(Boolean);
    return [...new Set(keys)];
  }

  findMessageElement(messageId: string): HTMLElement | null {
    const escaped = messageId.replace(/["\\]/g, '\\$&');
    const row = document.querySelector<HTMLElement>(`[${ATTR.id}="${escaped}"]`);
    const item = row?.querySelector<HTMLElement>(`${S.user}, ${S.ai}`);
    if (item) return item;
    return this.getMessageUnits().find((unit) => unit.id === messageId)?.element ?? null;
  }

  isStreaming(): boolean {
    return this.isBusy();
  }

  isBusy(): boolean {
    const ref = this.getActiveComposer();
    const scope: ParentNode = ref?.form ?? document;
    const stop = scope.querySelector<HTMLElement>(S.stop);
    // 停止按钮只在生成期存在；不依赖 isVisible（测试环境 rect 为 0）
    if (stop && !stop.hidden && stop.style.display !== 'none') return true;

    if (document.querySelector(`${S.list} ${S.historyLoading}`)) return true;

    const list = this.getScrollContainer();
    if (!list) return false;
    if (list.querySelector(S.thinkingBubble)) return true;

    const rows = Array.from(list.querySelectorAll<HTMLElement>(S.row));
    const lastRow = rows[rows.length - 1];
    if (!lastRow) return false;

    const status = (lastRow.getAttribute(ATTR.status) ?? '').trim().toLowerCase();
    if (STATUS_ACTIVE.has(status)) return true;
    if (STATUS_SETTLED.has(status)) return false;

    const last = lastRow.querySelector<HTMLElement>(S.ai);
    if (!last || last.querySelector(S.terminal)) return false;
    return Boolean(last.querySelector(S.running));
  }

  supportsMessageIndex(): boolean {
    return false;
  }

  getSqueezeTarget(): HTMLElement | null {
    return (
      document.querySelector<HTMLElement>('main') ??
      document.querySelector<HTMLElement>('.layout-main')
    );
  }

  getUnavailableReason(): string | null {
    if (this.isNewChatPage()) return null;
    const path = pathOf();

    if (/^\/(shareDetail)\//.test(path) || /^\/chat\/showcase\//.test(path)) {
      return '当前是智谱清言的分享/展示页面，不含可标注的对话结构。';
    }
    if (/^\/chat\/group\//.test(path)) {
      return '当前是智谱清言群聊页面，暂未适配群聊消息结构。';
    }

    const list = document.querySelector<HTMLElement>(S.list);
    if (!list) {
      return '未识别到智谱清言对话区域，请确认页面已加载完成，或当前不是对话页。';
    }
    if (!list.querySelector(`${S.user}, ${S.ai}`)) {
      if (list.querySelector(S.historyLoading)) {
        return '智谱清言对话正在加载历史消息，请稍候…';
      }
      if (
        list.querySelector(
          '.agent-output, .todo-card, .part-bubble-container--report, .report-container',
        )
      ) {
        return '当前可能是智谱清言「任务 / Agent」会话，消息结构与普通对话不同，暂未适配。';
      }
      return '未识别到智谱清言对话消息：页面可能仍在加载，或当前会话使用了未适配的消息结构。请刷新后重试。';
    }
    return null;
  }
}
