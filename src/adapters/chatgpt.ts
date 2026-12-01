import type { Role } from '../shared/types';
import type { ComposerRef, MessageUnit, PlatformAdapter } from './types';

/**
 * ChatGPT 适配层。
 *
 * 只依赖"语义属性 + 结构"而不依赖哈希类名，并且同时兼容三种 DOM 形态：
 *  1. unit-key ：新版权威结构，消息单元带 `{conversationId}:{index}:{role}`，能拿到可靠序号
 *  2. author-role：长期存在的 `[data-message-author-role]` + `[data-message-id]`
 *  3. turn     ：更老的 `[data-testid^="conversation-turn"]` 轮次容器（角色从子节点/标题推断）
 *
 * 三者都拿不到时不会硬编码任何内容，而是返回空集合，由上层提示"未识别到消息"。
 */
const ATTR = {
  unitKey: 'data-chatgpt-search-unit-key',
  messageIds: 'data-chatgpt-search-message-ids',
  messageId: 'data-message-id',
  turnId: 'data-turn-id',
  role: 'data-message-author-role',
  turnState: 'data-talvt-turn-state',
  conversationId: 'data-chatgpt-selection-conversation-id',
  composerForm: 'data-chatgpt-composer',
  composerPlacement: 'data-composer-placement',
  composerConversation: 'data-above-composer-conversation-id',
  composerMapConversation: 'data-map-composer-conversation',
  composerAttachments: 'data-composer-attachments',
  turnKey: 'data-turn-key',
} as const;

const SELECTORS = {
  unitKey: `[${ATTR.unitKey}]`,
  authorRole: `[${ATTR.role}]`,
  turn: '[data-testid^="conversation-turn"], article[data-testid*="conversation-turn"]',
  scrollContainer: [
    '[class*="thread-scroll-container"]',
    '[class*="scrollContainer-"]',
    '[data-testid="thread-scroll-container"]',
    '[data-testid="conversation-panel"]',
  ].join(', '),
  assistantBody: '[data-markdown-text-style="assistant-message"]',
  markdownBody: '.markdown',
  responseBody: '[data-response-body]',
  userBubble: '[data-user-message-bubble]',
  preWrap: '.whitespace-pre-wrap',
  turnState: `[${ATTR.turnState}]`,
  streamingFlag: '.result-streaming, [data-is-streaming="true"], [data-streaming="true"]',
  stopButton: '[data-testid="stop-button"], button[aria-label*="停止"], button[aria-label*="Stop"]',
  composer: '.ProseMirror[contenteditable="true"], #prompt-textarea',
} as const;

/** 「新对话」控件候选，按优先级逐个尝试（站点改版时只需在这里补一条） */
const NEW_CHAT_SELECTORS = [
  '[data-testid="create-new-chat-button"]',
  '[data-testid="new-chat-button"]',
  'button[aria-label="新聊天"]',
  'button[aria-label="New chat"]',
  'a[aria-label="新聊天"]',
  'a[aria-label="New chat"]',
  '#sidebar a[href="/"]',
  'nav a[href="/"]',
  'a[href="/"]',
];

type Strategy = 'unit-key' | 'author-role' | 'turn';

const ACTIVE_SHELL = '[data-app-shell-active-page="true"]';
const INACTIVE_SHELL = '[data-app-shell-active-page="false"]';
/** 回复/写作块内部的 form 不是输入框，挂载文件时必须排除 */
const MESSAGE_SCOPE =
  '[data-response-body],[data-dil-response],[data-markdown-text-style],[data-chatgpt-search-unit-key]';

function isVisible(el: Element): boolean {
  // 历史副本（data-app-shell-active-page="false"）一律不算可见
  if (el.closest(INACTIVE_SHELL)) return false;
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

/** 计算兜底 ID 时跳过可编辑内容：用户编辑卡片不应改变消息 ID */
function textForHash(el: HTMLElement): string {
  let out = '';
  const walk = (node: Node): void => {
    if (out.length >= 240) return;
    if (node.nodeType === Node.TEXT_NODE) {
      out += node.nodeValue ?? '';
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const element = node as Element;
    if (element.matches('[contenteditable="true"], [contenteditable=""], [role="textbox"]')) return;
    element.childNodes.forEach(walk);
  };
  walk(el);
  return out.slice(0, 240);
}

function parseUnitKey(key: string | null | undefined): { index: number; role: Role } | null {
  if (!key) return null;
  const match = /:(\d+):(user|assistant|system)$/.exec(key.trim());
  if (!match) return null;
  return { index: Number(match[1]), role: match[2] as Role };
}

function normalizeRole(value: string | null | undefined): Role | null {
  if (!value) return null;
  const v = value.trim().toLowerCase();
  if (v === 'user' || v === 'assistant' || v === 'system') return v;
  if (v === 'human') return 'user';
  if (v === 'ai' || v === 'bot' || v === 'model') return 'assistant';
  return null;
}

/** 从 "ChatGPT 说：" / "You said:" 这类可访问性标题推断角色 */
function roleFromLabel(text: string): Role | null {
  const t = text.replace(/\s+/g, ' ').trim().replace(/[:：]\s*$/, '');
  if (!t || t.length > 40) return null;
  if (/^(you said|you|user|human)$/i.test(t)) return 'user';
  if (/^(chatgpt said|chatgpt|assistant|ai|model|bot)$/i.test(t)) return 'assistant';
  if (/^(你说|您说|用户说|你|您)$/.test(t)) return 'user';
  if (/^(chatgpt\s*说|助手说|助理说|ai\s*说|模型说)$/i.test(t)) return 'assistant';
  return null;
}

/** 无平台 ID 时的稳定兜底：角色 + 文本摘要哈希，保证刷新后仍能关联标注 */
function hashText(input: string): string {
  let hash = 5381;
  for (let i = 0; i < input.length; i += 1) hash = ((hash << 5) + hash + input.charCodeAt(i)) >>> 0;
  return `h${hash.toString(36)}`;
}

export class ChatGptAdapter implements PlatformAdapter {
  id = 'chatgpt';
  name = 'ChatGPT';

  matches(url: string): boolean {
    return /^https:\/\/(chatgpt\.com|chat\.openai\.com)(\/|$)/.test(url);
  }

  getConversationId(): string {
    const fromUrl = /\/(?:g\/[^/]+\/)?c\/([0-9a-zA-Z-]{8,})/.exec(location.pathname);
    if (fromUrl) return fromUrl[1];

    // 新对话页必须优先用临时 ID：SPA 切换瞬间 DOM 里还是旧会话，
    // 读 data-chatgpt-selection-conversation-id 会拿到旧 ID，导致上层误判"会话没变"。
    if (location.pathname === '/') return this.ensurePendingConversationId();

    const scope = this.activeScope();
    const fromDom = scope.querySelector(`[${ATTR.conversationId}]`)?.getAttribute(ATTR.conversationId);
    if (fromDom) return fromDom;

    // 没有 URL ID 时，用消息单元前缀；再退化为标签页级临时 ID
    const anyUnit = scope.querySelector(SELECTORS.unitKey);
    const prefix = (anyUnit?.getAttribute(ATTR.unitKey) ?? '').split(':')[0];
    if (prefix && prefix.length > 8) return prefix;

    return this.ensurePendingConversationId();
  }

  private pendingKey(): string {
    return `aidn:pending-conversation:${location.pathname}`;
  }

  private ensurePendingConversationId(): string {
    const key = this.pendingKey();
    let pending = sessionStorage.getItem(key);
    if (!pending) {
      pending = `pending-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      sessionStorage.setItem(key, pending);
    }
    return pending;
  }

  /** 每次「新对话」分配新的临时 ID，避免沿用上一次草稿的标注与缓存 */
  rotateConversationId(): string {
    const id = `pending-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const key = location.pathname === '/' ? this.pendingKey() : 'aidn:pending-conversation:/';
    try {
      sessionStorage.setItem(key, id);
    } catch {
      // 存储不可用时仍返回新 ID，至少本次会话内不串
    }
    return id;
  }

  getConversationTitle(): string {
    const raw = (document.title || '').trim();
    const cleaned = raw
      .replace(/^ChatGPT\s*[-–—|]\s*/i, '')
      .replace(/\s*[-–—|]\s*ChatGPT\s*$/i, '')
      .replace(/\s*[-–—|]\s*OpenAI\s*$/i, '')
      .replace(/\s+/g, ' ')
      .trim();
    return cleaned || '未命名对话';
  }

  /** 容器是否属于 URL 指向的会话（分屏/残留 DOM 时用来排除其它会话） */
  private belongsToCurrentConversation(container: HTMLElement, conversationId: string): boolean {
    if (!conversationId || conversationId.startsWith('pending-')) return false;

    const marker = container.querySelector(`[${ATTR.conversationId}]`)?.getAttribute(ATTR.conversationId);
    if (marker === conversationId) return true;

    const unit = container.querySelector(`[${ATTR.unitKey}]`)?.getAttribute(ATTR.unitKey) ?? '';
    return unit.split(':')[0] === conversationId;
  }

  /** 活动 page surface；多份历史副本并存时只认这一份 */
  private activeScope(): ParentNode {
    const shells = Array.from(document.querySelectorAll<HTMLElement>(ACTIVE_SHELL)).filter(isVisible);
    return shells[0] ?? document;
  }

  /** 当前可见的对话根节点：优先当前会话 + 可见 + 消息最多，避免命中隐藏/其它会话的 DOM */
  private getActiveRoot(): ParentNode {
    const scope = this.activeScope();
    const containers = Array.from(scope.querySelectorAll<HTMLElement>(SELECTORS.scrollContainer)).filter(
      (el) => !el.closest(INACTIVE_SHELL),
    );
    if (containers.length) {
      const visible = containers.filter(isVisible);
      const pool = visible.length ? visible : containers;
      const conversationId = this.getConversationId();
      let best: HTMLElement | null = null;
      let bestScore = -1;
      for (const el of pool) {
        const count = el.querySelectorAll(`${SELECTORS.unitKey}, ${SELECTORS.authorRole}, ${SELECTORS.turn}`).length;
        const score = count + (this.belongsToCurrentConversation(el, conversationId) ? 10_000 : 0);
        if (score > bestScore) {
          best = el;
          bestScore = score;
        }
      }
      if (best && bestScore > 0) return best;
    }
    return document;
  }

  /** 某一策略下的候选节点（按 DOM 顺序，已处理嵌套） */
  private candidates(root: ParentNode, strategy: Strategy): HTMLElement[] {
    let nodes: HTMLElement[];
    if (strategy === 'unit-key') nodes = Array.from(root.querySelectorAll<HTMLElement>(SELECTORS.unitKey));
    else if (strategy === 'author-role') nodes = Array.from(root.querySelectorAll<HTMLElement>(SELECTORS.authorRole));
    else nodes = Array.from(root.querySelectorAll<HTMLElement>(SELECTORS.turn));

    // 说明：若一轮里同时包含用户与 AI，它们会带 data-message-author-role，
    // 上一优先级（author-role）已经能逐条命中，这里只在完全没有角色属性时才兜底。

    // 去掉嵌套候选（外层已经代表整条消息）
    return nodes.filter((node) => {
      if (node.closest(INACTIVE_SHELL)) return false;
      const parent = node.parentElement;
      if (!parent) return false;
      if (strategy === 'unit-key') return !parent.closest(SELECTORS.unitKey);
      if (strategy === 'author-role') return !parent.closest(SELECTORS.authorRole);
      return !parent.closest(SELECTORS.turn);
    });
  }

  private roleOf(el: HTMLElement, parsed: { index: number; role: Role } | null): Role | null {
    const direct = normalizeRole(el.getAttribute(ATTR.role));
    if (direct) return direct;

    const inner = el.querySelector<HTMLElement>(SELECTORS.authorRole);
    const innerRole = normalizeRole(inner?.getAttribute(ATTR.role));
    if (innerRole) return innerRole;

    if (parsed) return parsed.role;

    const heading = el.querySelector('h1, h2, h3, h4, h5, h6');
    const headingRole = roleFromLabel(heading?.textContent ?? '');
    if (headingRole) return headingRole;

    const prev = el.previousElementSibling;
    if (prev && /^H[1-6]$/.test(prev.tagName)) {
      const prevRole = roleFromLabel(prev.textContent ?? '');
      if (prevRole) return prevRole;
    }

    if (el.querySelector(SELECTORS.assistantBody) || el.querySelector(SELECTORS.markdownBody)) return 'assistant';
    if (el.querySelector(SELECTORS.userBubble)) return 'user';
    return null;
  }

  private idOf(el: HTMLElement, key: string): string {
    const testId = el.getAttribute('data-testid') ?? '';
    const fromTestId = /^conversation-turn-(.+)$/.exec(testId)?.[1] ?? '';

    return (
      el.getAttribute(ATTR.messageId) ||
      el.querySelector<HTMLElement>(`[${ATTR.messageId}]`)?.getAttribute(ATTR.messageId) ||
      el.getAttribute(ATTR.turnId) ||
      (el.getAttribute(ATTR.messageIds) ?? '').split(/\s+/)[0] ||
      fromTestId ||
      key ||
      hashText(`${this.roleOf(el, null) ?? 'unknown'}|${textForHash(el)}`)
    );
  }

  private contentOf(el: HTMLElement, role: Role): HTMLElement {
    if (role === 'assistant') {
      return (
        el.querySelector<HTMLElement>(SELECTORS.assistantBody) ??
        el.querySelector<HTMLElement>(SELECTORS.markdownBody) ??
        el.querySelector<HTMLElement>(SELECTORS.responseBody) ??
        el
      );
    }
    return (
      el.querySelector<HTMLElement>(SELECTORS.userBubble) ??
      el.querySelector<HTMLElement>(SELECTORS.preWrap) ??
      el.querySelector<HTMLElement>(SELECTORS.markdownBody) ??
      el
    );
  }

  private buildUnit(el: HTMLElement, order: number): MessageUnit | null {
    const key = el.getAttribute(ATTR.unitKey) ?? '';
    const parsed = parseUnitKey(key);
    const role = this.roleOf(el, parsed);
    if (!role) return null;

    const id = this.idOf(el, key);
    if (!id) return null;

    const stateEl = el.closest(SELECTORS.turnState);
    const state = stateEl?.getAttribute(ATTR.turnState) ?? '';
    const streaming =
      (Boolean(state) && state !== 'complete') ||
      Boolean(el.querySelector(SELECTORS.streamingFlag)) ||
      el.classList.contains('result-streaming');

    return {
      id,
      role,
      index: parsed?.index ?? -1,
      order,
      element: el,
      contentElement: this.contentOf(el, role),
      streaming,
    };
  }

  getMessageUnits(): MessageUnit[] {
    const root = this.getActiveRoot();
    const strategies: Strategy[] = ['unit-key', 'author-role', 'turn'];

    for (const strategy of strategies) {
      const nodes = this.candidates(root, strategy);
      if (!nodes.length) continue;

      const pendingMode = this.getConversationId().startsWith('pending-');
      const units: MessageUnit[] = [];
      const seen = new Set<HTMLElement>();
      for (const node of nodes) {
        if (seen.has(node)) continue;
        seen.add(node);
        // SPA 切到新对话时旧线程可能还挂在 DOM 上：新对话不该继承它的消息
        if (pendingMode && strategy === 'unit-key') {
          const prefix = (node.getAttribute(ATTR.unitKey) ?? '').split(':')[0];
          if (prefix && !prefix.startsWith('pending-')) continue;
        }
        const unit = this.buildUnit(node, units.length);
        if (unit) units.push(unit);
      }
      if (!units.length) continue;

      // 去重：同一消息 ID 只保留第一个可见副本
      const byId = new Map<string, MessageUnit>();
      for (const unit of units) {
        const existed = byId.get(unit.id);
        if (!existed) {
          byId.set(unit.id, unit);
          continue;
        }
        if (isVisible(unit.element) && !isVisible(existed.element)) byId.set(unit.id, unit);
      }

      return [...byId.values()].sort((a, b) => {
        if (a.index >= 0 && b.index >= 0 && a.index !== b.index) return a.index - b.index;
        return a.order - b.order;
      });
    }

    return [];
  }

  /** 当前 DOM 结构是否提供可靠的消息序号（决定完整性判定方式） */
  supportsMessageIndex(): boolean {
    const root = this.getActiveRoot();
    const node = root.querySelector<HTMLElement>(SELECTORS.unitKey);
    return Boolean(parseUnitKey(node?.getAttribute(ATTR.unitKey)));
  }

  getUnitForNode(node: Node | null): MessageUnit | null {
    if (!node) return null;
    const el = node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement;
    if (!el) return null;

    const root =
      el.closest<HTMLElement>(SELECTORS.unitKey) ??
      el.closest<HTMLElement>(SELECTORS.authorRole) ??
      el.closest<HTMLElement>(SELECTORS.turn);
    if (!root) return null;

    const activeRoot = this.getActiveRoot();
    if (activeRoot instanceof Element && !activeRoot.contains(root)) return null;

    const unit = this.buildUnit(root, 0);
    if (unit) return unit;

    // turn 容器内可能包含多条消息，退回最近的角色节点
    const roleNode = el.closest<HTMLElement>(SELECTORS.authorRole);
    return roleNode ? this.buildUnit(roleNode, 0) : null;
  }

  getScrollContainer(): HTMLElement | null {
    const all = Array.from(document.querySelectorAll<HTMLElement>(SELECTORS.scrollContainer));
    const visible = all.filter(isVisible);
    const candidates = visible.length ? visible : all;
    const withOverflow = candidates.filter((el) => el.scrollHeight > el.clientHeight + 16);
    const pool = withOverflow.length ? withOverflow : candidates;
    if (pool.length) {
      return pool.reduce((best, el) => ((el.scrollHeight ?? 0) > (best.scrollHeight ?? 0) ? el : best), pool[0]);
    }

    // 兜底：从第一条消息向上寻找可滚动祖先
    const unit = document.querySelector<HTMLElement>(`${SELECTORS.unitKey}, ${SELECTORS.authorRole}`);
    let el: HTMLElement | null = unit;
    while (el && el !== document.body) {
      const style = getComputedStyle(el);
      if ((style.overflowY === 'auto' || style.overflowY === 'scroll') && el.scrollHeight > el.clientHeight + 24) return el;
      el = el.parentElement;
    }
    return null;
  }

  getComposerRefs(): ComposerRef[] {
    const forms = new Set<HTMLFormElement>();
    document.querySelectorAll<HTMLFormElement>(`form[${ATTR.composerForm}]`).forEach((form) => forms.add(form));
    document.querySelectorAll<HTMLElement>(SELECTORS.composer).forEach((editor) => {
      const form = editor.closest('form');
      if (form) forms.add(form as HTMLFormElement);
    });

    const refs: ComposerRef[] = [];
    forms.forEach((form) => {
      if (form.closest('#ai-decision-notes-root')) return;
      // 写作块/回复里的编辑器不是 composer
      if (form.closest(MESSAGE_SCOPE)) return;
      const editor = form.querySelector<HTMLElement>(SELECTORS.composer);
      if (!editor) return;

      const placementRaw = form.getAttribute(ATTR.composerPlacement) ?? '';
      const placement: ComposerRef['placement'] =
        placementRaw === 'home' || placementRaw === 'thread' ? placementRaw : 'unknown';

      const conversationRaw =
        form.getAttribute(ATTR.composerConversation) ??
        form.querySelector(`[${ATTR.composerConversation}]`)?.getAttribute(ATTR.composerConversation) ??
        form.getAttribute(ATTR.composerMapConversation) ??
        '';
      const conversationId = conversationRaw ? conversationRaw.replace(/^chatgpt:/, '') : null;
      const draft = Boolean(conversationId?.includes('local-chatgpt')) || placement === 'home';

      refs.push({
        form,
        editor,
        placement,
        conversationId,
        draft,
        visible: isVisible(form) || isVisible(editor),
      });
    });
    return refs;
  }

  getActiveComposer(): ComposerRef | null {
    const all = this.getComposerRefs();
    const visible = all.filter((ref) => ref.visible);
    // 无布局信息（如测试环境）时退回全部候选；真正的可见性校验由挂载流程负责
    const refs = visible.length ? visible : all;
    if (!refs.length) return null;

    const current = this.getConversationId();
    const currentIsReal = !current.startsWith('pending-');

    let best: ComposerRef | null = null;
    let bestScore = Number.NEGATIVE_INFINITY;
    for (const ref of refs) {
      let score = 0;
      // 已有会话：绑定当前会话的 thread composer 最优先
      if (currentIsReal && ref.conversationId === current) score += 200;
      // 新对话：草稿位优先
      if (ref.draft) score += 100;
      if (ref.placement === 'home') score += 60;
      if (ref.placement === 'thread' && currentIsReal) score += 40;
      if (ref.form.contains(document.activeElement)) score += 30;
      const rect = ref.form.getBoundingClientRect();
      score += Math.min(20, Math.max(0, (rect.bottom / Math.max(1, window.innerHeight)) * 20));
      if (score > bestScore) {
        best = ref;
        bestScore = score;
      }
    }
    return best;
  }

  getComposer(): HTMLElement | null {
    return this.getActiveComposer()?.editor ?? null;
  }

  getNewChatControl(): HTMLElement | null {
    for (const selector of NEW_CHAT_SELECTORS) {
      const nodes = Array.from(document.querySelectorAll<HTMLElement>(selector)).filter(
        (node) => !node.closest('#ai-decision-notes-root'),
      );
      if (!nodes.length) continue;
      const visible = nodes.find(isVisible);
      return visible ?? nodes[0];
    }
    return null;
  }

  getUploadInput(ref: ComposerRef): HTMLInputElement | null {
    const inputs = Array.from(ref.form.querySelectorAll<HTMLInputElement>('input[type="file"]'));
    // 先排除只接受图片/视频的输入框，优先"附加文件"这类通用入口
    const usable = inputs.filter((input) => {
      const accept = (input.getAttribute('accept') ?? '').toLowerCase();
      if (!accept) return true;
      return /\.md|\.txt|text\/|pdf|docx|application\//.test(accept);
    });
    const preferred = usable.find((input) =>
      /附加文件|attach|upload|上传/i.test(`${input.getAttribute('aria-label') ?? ''} ${input.id}`),
    );
    return preferred ?? usable[0] ?? null;
  }

  countAttachmentChips(ref: ComposerRef): number {
    const box = ref.form.querySelector(`[${ATTR.composerAttachments}]`);
    return box ? box.children.length : 0;
  }

  getTurnKeys(): string[] {
    return Array.from(this.activeScope().querySelectorAll(`[${ATTR.turnKey}]`))
      .map((el) => el.getAttribute(ATTR.turnKey) ?? '')
      .filter(Boolean);
  }

  findMessageElement(messageId: string): HTMLElement | null {
    const units = this.getMessageUnits();
    const hit = units.find((u) => u.id === messageId);
    if (hit) return hit.element;
    return this.activeScope().querySelector<HTMLElement>(`[${ATTR.messageId}="${CSS.escape(messageId)}"]`);
  }

  /**
   * 轻量忙闲判断：只看停止按钮 / 流式标记 / 未完成的轮次状态。
   * 不遍历消息单元，可以在等待启动与 1.5s 轮询里频繁调用。
   */
  isBusy(): boolean {
    // 只认活动 shell：历史副本里可能残留 stale 的停止按钮
    const shell = document.querySelector<HTMLElement>(ACTIVE_SHELL);
    const scope: ParentNode = shell ?? document;
    if (scope.querySelector(SELECTORS.stopButton)) return true;
    if (scope.querySelector(SELECTORS.streamingFlag)) return true;
    return Boolean(scope.querySelector(`${SELECTORS.turnState}:not([${ATTR.turnState}="complete"])`));
  }

  isStreaming(): boolean {
    return this.isBusy();
  }
}
