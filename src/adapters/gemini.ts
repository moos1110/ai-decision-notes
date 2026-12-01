import { setUploadFiles } from '../core/new-chat';
import {
  ensurePendingId,
  hashText,
  isVisible,
  rotatePendingId,
  stripSuffix,
  textOf,
} from './common';
import type { AttachIo, AttachOutcome, ComposerRef, MessageUnit, PlatformAdapter } from './types';

/**
 * Google Gemini 适配器。
 *
 * - 会话 `/app/<16hex>`，新对话 `/app`；Angular SPA，chat-window / composer 可能被复用。
 * - 语义标签齐全：`.conversation-container > user-query / model-response`。
 * - composer 没有常驻 file input；拖拽走 `.text-input-field[xapfileselectordropzone]`。
 *   首次拖拽未识别到附件时，直接打开「上传和工具」写 hidden file input，不再二次拖拽。
 * - 工作模式（Remy / is-remy-mode）与普通模式同构：消息骨架、正文根、composer 均一致，
 *   新增的交互卡（mini-app / generated-file / questionnaire）由转换层输出占位。
 */

const S = {
  history: '#chat-history',
  scroller: 'infinite-scroller[data-test-id="chat-history-container"]',
  turn: '.conversation-container',
  user: 'user-query',
  assistant: 'model-response',
  userBody: '.query-text, .query-content',
  assistantBody: 'message-content > .markdown.markdown-main-panel, .markdown.markdown-main-panel',
  composer: 'rich-textarea div.ql-editor[contenteditable="true"], [role="textbox"][contenteditable="true"]',
  /** 真正收文件的 drop 指令（内层，chip 在这里渲染） */
  dropField: '.text-input-field[xapfileselectordropzone]',
  /** 属性缺失时按类名取内层 */
  dropFieldLoose: '.text-input-field',
  /** 外层拖放宿主：只负责遮罩/拖拽态，不消费文件 */
  dropHost: '.xap-uploader-dropzone, [file-drop-zone]',
  /** dragenter 后由 Angular 懒渲染的拖拽遮罩 */
  dropIndicator: 'file-drop-indicator',
  inputContainer: 'input-container',
  newChat: '[data-test-id="new-chat-button"] a, a[aria-label="发起新对话"]',
  title: 'a[aria-current="page"] .title-text',
} as const;

/** 附件证据：本站是 data-test-id，不是 data-testid */
const CHIP_SELECTORS = [
  '.uploader-file-preview-container',
  'uploader-file-preview',
  '.attachment-preview-wrapper',
  '[data-test-id*="attachment"]',
  '[data-testid*="attachment"]',
] as const;

/** 测试可临时改小；生产：2 帧、单次证据窗口 1.5s、轮询 120ms */
export const GEMINI_ATTACH_TIMING = {
  frames: 2,
  verify: 1500,
  poll: 120,
};

function debug(...args: unknown[]): void {
  try {
    if (localStorage.getItem('aidn:debug') === '1') console.info('[aidn:gemini]', ...args);
  } catch {
    // 忽略
  }
}

function describe(el: Element): string {
  const cls = (el.getAttribute('class') ?? '').split(/\s+/).slice(0, 2).join('.');
  return `${el.tagName.toLowerCase()}${cls ? `.${cls}` : ''}`;
}

function waitFrames(count: number): Promise<void> {
  return new Promise((resolve) => {
    let remaining = count;
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const tick = () => {
      remaining -= 1;
      if (remaining <= 0) done();
      else if (typeof requestAnimationFrame === 'function') requestAnimationFrame(tick);
      else setTimeout(tick, 16);
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(tick);
    else setTimeout(tick, 16);
    // 后台标签页 rAF 可能不触发
    setTimeout(done, 120);
  });
}

function buildTransfer(file: File): DataTransfer {
  const transfer = new DataTransfer();
  transfer.items.add(file);
  transfer.effectAllowed = 'all';
  transfer.dropEffect = 'copy';
  return transfer;
}

function dragEvent(
  type: string,
  transfer: DataTransfer,
  point: { x: number; y: number },
): DragEvent {
  return new DragEvent(type, {
    bubbles: true,
    cancelable: true,
    composed: true,
    dataTransfer: transfer,
    relatedTarget: null,
    clientX: point.x,
    clientY: point.y,
    screenX: point.x,
    screenY: point.y,
  });
}

/** 只改 Gemini 内部的重试副本，不动全局 buildMarkdownFile */
function withType(file: File, type: string): File {
  if (file.type === type) return file;
  return new File([file], file.name, { type, lastModified: file.lastModified });
}

function countChipsIn(root: ParentNode): number {
  return root.querySelectorAll(CHIP_SELECTORS.join(',')).length;
}

function readToast(): string {
  return textOf(
    document.querySelector('[role="alert"], mat-snack-bar-container, .mat-mdc-snack-bar-label'),
  );
}

function cssEscape(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(value);
  return value.replace(/["\\]/g, '\\$&');
}

export class GeminiAdapter implements PlatformAdapter {
  id = 'gemini';
  name = 'Gemini';

  matches(url: string): boolean {
    return /^https:\/\/gemini\.google\.com(\/|$)/.test(url);
  }

  isNewChatPage(): boolean {
    return !/\/app\/[0-9a-f]{8,}/i.test(location.pathname);
  }

  newChatUrl(): string {
    return 'https://gemini.google.com/app';
  }

  getConversationId(): string {
    const match = /\/app\/([0-9a-f]{8,})/i.exec(location.pathname);
    return match ? match[1] : ensurePendingId(this.id);
  }

  rotateConversationId(): string {
    return rotatePendingId(this.id);
  }

  getConversationTitle(): string {
    const fromDom = textOf(document.querySelector<HTMLElement>(S.title));
    if (fromDom) return fromDom;
    return stripSuffix(document.title, ['Google Gemini']) || '未命名对话';
  }

  getScrollContainer(): HTMLElement | null {
    const history = document.querySelector<HTMLElement>(S.history);
    const scroller = document.querySelector<HTMLElement>(S.scroller) ?? history;
    if (!scroller) return null;
    const candidates = [scroller, history].filter((el): el is HTMLElement => Boolean(el));
    return (
      candidates.find((el) => {
        const style = getComputedStyle(el);
        return (
          (style.overflowY === 'auto' || style.overflowY === 'scroll') &&
          el.scrollHeight > el.clientHeight + 16
        );
      }) ?? scroller
    );
  }

  getMessageUnits(): MessageUnit[] {
    const scroller = this.getScrollContainer();
    if (!scroller) return [];
    const turns = Array.from(scroller.querySelectorAll<HTMLElement>(S.turn));
    const units: MessageUnit[] = [];

    turns.forEach((turn, turnIndex) => {
      const userQuery =
        turn.querySelector<HTMLElement>(`:scope > ${S.user}`) ?? turn.querySelector<HTMLElement>(S.user);
      const modelResponse =
        turn.querySelector<HTMLElement>(`:scope > ${S.assistant}`) ??
        turn.querySelector<HTMLElement>(S.assistant);
      const containerId = turn.id || '';

      if (userQuery) {
        const id =
          userQuery.id ||
          (containerId ? `u_${containerId}` : hashText(`user|${textOf(userQuery).slice(0, 200)}`));
        units.push({
          id,
          role: 'user',
          index: turnIndex * 2,
          order: units.length,
          element: userQuery,
          contentElement: userQuery.querySelector<HTMLElement>(S.userBody) ?? userQuery,
          streaming: false,
        });
      }

      if (modelResponse) {
        const messageContent = modelResponse.querySelector<HTMLElement>('message-content[id^="message-content-id-"]');
        const id =
          messageContent?.id.replace('message-content-id-', '') ||
          (containerId ? `r_${containerId}` : hashText(`assistant|${textOf(modelResponse).slice(0, 200)}`));
        const footer = modelResponse.querySelector<HTMLElement>('.response-footer');
        const streaming =
          Boolean(
            modelResponse.querySelector(
              '.markdown[aria-busy="true"], .response-container-header-processing-state:not(:empty)',
            ),
          ) || Boolean(footer && !footer.classList.contains('complete'));
        units.push({
          id,
          role: 'assistant',
          index: turnIndex * 2 + 1,
          order: units.length,
          element: modelResponse,
          contentElement:
            modelResponse.querySelector<HTMLElement>(S.assistantBody) ?? modelResponse,
          streaming,
        });
      }
    });

    return units;
  }

  getUnitForNode(node: Node | null): MessageUnit | null {
    if (!node) return null;
    const el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
    if (!el) return null;
    const units = this.getMessageUnits();
    return units.find((unit) => unit.element.contains(el)) ?? null;
  }

  getComposerRefs(): ComposerRef[] {
    const editors = Array.from(document.querySelectorAll<HTMLElement>(S.composer)).filter(
      (editor) => !editor.closest('#ai-decision-notes-root') && !editor.classList.contains('ql-clipboard'),
    );
    const roots: HTMLElement[] = [];
    const refs: ComposerRef[] = [];
    for (const editor of editors) {
      const root =
        editor.closest<HTMLElement>('input-area-v2') ??
        editor.closest<HTMLElement>('input-container') ??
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
    const nodes = Array.from(document.querySelectorAll<HTMLElement>(S.newChat)).filter(
      (el) => !el.closest('#ai-decision-notes-root'),
    );
    return nodes.find((el) => isVisible(el)) ?? nodes[0] ?? null;
  }

  /** Gemini 没有 file input：返回 null，挂载走 attachFile 的 drop 通道 */
  getUploadInput(): HTMLInputElement | null {
    return null;
  }

  getUploadDropTarget(ref: ComposerRef): Element | null {
    // 1) 首选内层文件选择器：chip 与 uploader 都在这里，事件冒泡到外层宿主
    const field =
      ref.form.querySelector<HTMLElement>(S.dropField) ??
      ref.form.querySelector<HTMLElement>(S.dropFieldLoose);
    if (field) return field;

    // 2) 内层被 Angular 移出 composer 时，在同一 chat-window 内再找
    const scope = ref.form.closest<HTMLElement>('chat-window') ?? document;
    const scoped =
      scope.querySelector<HTMLElement>(S.dropField) ??
      scope.querySelector<HTMLElement>(S.dropFieldLoose);
    if (scoped) return scoped;

    // 3) 内层完全不可用时才退回外层宿主；Gems 模式（file-drop-zone=false）视为不支持
    const host =
      ref.form.closest<HTMLElement>(S.dropHost) ?? scope.querySelector<HTMLElement>(S.dropHost);
    if (host && host.getAttribute('file-drop-zone') !== 'false') return host;

    return null;
  }

  countAttachmentChips(ref: ComposerRef): number {
    const root = ref.form.closest<HTMLElement>(S.inputContainer) ?? ref.form;
    return countChipsIn(root);
  }

  getTurnKeys(): string[] {
    return Array.from(document.querySelectorAll<HTMLElement>(`${S.turn}[id]`))
      .map((el) => el.id)
      .filter(Boolean);
  }

  findMessageElement(messageId: string): HTMLElement | null {
    const hit = this.getMessageUnits().find((unit) => unit.id === messageId);
    if (hit) return hit.element;
    if (messageId.startsWith('r_')) {
      return document.getElementById(`message-content-id-${messageId}`);
    }
    if (messageId.startsWith('u_')) {
      return document.querySelector<HTMLElement>(
        `.conversation-container#${cssEscape(messageId.slice(2))} user-query`,
      );
    }
    return null;
  }

  isStreaming(): boolean {
    return this.isBusy();
  }

  isBusy(): boolean {
    return Boolean(
      document.querySelector(
        [
          'chat-window.enable-thoughts-streaming',
          '.response-container-header-processing-state:not(:empty)',
          '.markdown[aria-busy="true"]',
          'pending-request.conversation-container',
          '.response-footer:not(.complete)',
        ].join(', '),
      ),
    );
  }

  supportsMessageIndex(): boolean {
    return true;
  }

  getUnavailableReason(): string | null {
    if (this.isNewChatPage()) return null;
    if (!this.getScrollContainer()) {
      return '未识别到 Gemini 对话消息，请确认页面已加载完成';
    }
    return null;
  }

  /**
   * Gemini 的上传入口是拖放区，没有 input[type=file]。
   * 派发 dragenter/dragover/drop，并观察 1.2s 内是否出现附件 chip / 文件名。
   */
  private hasEvidence(root: HTMLElement, baseline: number, name: string): boolean {
    if (countChipsIn(root) > baseline) return true;
    const needle = name.replace(/\.md$/i, '');
    if (needle.length < 4) return false;

    // 排除编辑器里的草稿文字，避免用户在输入框里粘贴文件名造成假阳性
    const editorText = root.querySelector('.ql-editor')?.textContent ?? '';
    const haystack = editorText
      ? (root.textContent ?? '').split(editorText).join(' ')
      : (root.textContent ?? '');
    if (haystack.includes(name) || haystack.includes(needle)) return true;

    return Array.from(root.querySelectorAll('[title],[aria-label]')).some((el) => {
      const value = `${el.getAttribute('title') ?? ''} ${el.getAttribute('aria-label') ?? ''}`;
      return value.includes(needle) || value.includes(name);
    });
  }

  /** MutationObserver 抢第一时间，轮询兜住属性/外部插入的漏网 */
  private waitForEvidence(
    root: HTMLElement,
    baseline: number,
    name: string,
    timeout: number,
  ): Promise<boolean> {
    return new Promise((resolve) => {
      let done = false;
      let observer: MutationObserver | null = null;
      let timer: ReturnType<typeof setInterval> | null = null;
      let guard: ReturnType<typeof setTimeout> | null = null;

      const finish = (ok: boolean) => {
        if (done) return;
        done = true;
        observer?.disconnect();
        if (timer) clearInterval(timer);
        if (guard) clearTimeout(guard);
        resolve(ok);
      };
      const check = () => {
        if (this.hasEvidence(root, baseline, name)) finish(true);
      };

      observer = new MutationObserver(check);
      observer.observe(root, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['class', 'title', 'aria-label'],
      });
      timer = setInterval(check, GEMINI_ATTACH_TIMING.poll);
      guard = setTimeout(() => finish(false), timeout);
      check();
    });
  }

  /** 单次拖拽：等两帧让站点的遮罩渲染完，再 dragover / drop */
  private hitAt(point: { x: number; y: number }): Element | null {
    try {
      return typeof document.elementFromPoint === 'function'
        ? document.elementFromPoint(point.x, point.y)
        : null;
    } catch {
      return null;
    }
  }

  private pointFor(el: Element, fallback: Element): { x: number; y: number } {
    const rect = el.getBoundingClientRect();
    const base =
      rect.width >= 16 && rect.height >= 16 ? rect : fallback.getBoundingClientRect();
    if (base.width < 16 || base.height < 16) {
      return { x: base.left + base.width / 2, y: base.top + base.height / 2 };
    }
    return {
      x: Math.min(Math.max(base.left + base.width / 2, base.left + 8), base.right - 8),
      y: Math.min(Math.max(base.top + base.height / 2, base.top + 8), base.bottom - 8),
    };
  }

  private hasDragClass(ref: ComposerRef, field: Element): boolean {
    const host = ref.form.closest<HTMLElement>(S.dropHost);
    return Boolean(
      host?.classList.contains('xap-drag-in-progress') ||
        field.classList.contains('xap-drag-in-progress'),
    );
  }

  private dragClassOf(ref: ComposerRef): { field: boolean; host: boolean } {
    const host = ref.form.closest<HTMLElement>(S.dropHost);
    const field = this.getUploadDropTarget(ref);
    return {
      field: field?.classList.contains('xap-drag-in-progress') ?? false,
      host: host?.classList.contains('xap-drag-in-progress') ?? false,
    };
  }

  /**
   * 失败清理：先 dragleave（内层+宿主）。只有站点仍停在拖拽态时才补 dragend；
   * drop 后绝不能立刻 dragend——外部文件拖入时页面收不到 dragend，会被当成取消上传。
   */
  private async clearDragState(ref: ComposerRef, field: Element): Promise<void> {
    const host = ref.form.closest<HTMLElement>(S.dropHost);
    const point = this.pointFor(field, field);
    const transfer = new DataTransfer();
    field.dispatchEvent(dragEvent('dragleave', transfer, point));
    host?.dispatchEvent(dragEvent('dragleave', transfer, point));
    await waitFrames(1);
    if (this.hasDragClass(ref, field)) {
      field.dispatchEvent(dragEvent('dragend', transfer, point));
      await waitFrames(1);
    }
  }

  private async dragAttempt(
    ref: ComposerRef,
    field: Element,
    root: HTMLElement,
    baseline: number,
    file: File,
  ): Promise<{ ok: boolean; dropped: boolean; toast: string }> {
    const started = Date.now();
    const transfer = buildTransfer(withType(file, ''));
    const point = this.pointFor(field, field);
    const hit = this.hitAt(point);

    const enterPrevented = !field.dispatchEvent(dragEvent('dragenter', transfer, point));
    await waitFrames(GEMINI_ATTACH_TIMING.frames);

    const overPrevented = !field.dispatchEvent(dragEvent('dragover', transfer, point));
    const dropEffect = transfer.dropEffect;
    const ack = enterPrevented || overPrevented || this.hasDragClass(ref, field);
    // 合成事件的 dropEffect 在部分 Chrome 版本会保持 none，不能拿它当拒收判据
    if (!ack) {
      await this.clearDragState(ref, field);
      debug('drop-report', {
        attempt: 'field',
        target: describe(field),
        hit: hit ? describe(hit) : null,
        connected: field.isConnected,
        isTrusted: false,
        type: transfer.files[0]?.type ?? '',
        files: transfer.files.length,
        types: Array.from(transfer.types),
        prevented: { enter: enterPrevented, over: overPrevented, drop: false },
        dropEffect,
        dragClass: this.dragClassOf(ref),
        chipsBefore: baseline,
        chipsAfter: countChipsIn(root),
        ack,
        dropped: false,
        ok: false,
        toast: readToast(),
        ms: Date.now() - started,
      });
      return { ok: false, dropped: false, toast: readToast() };
    }
    await waitFrames(1);

    const over1Prevented = !field.dispatchEvent(dragEvent('dragover', transfer, point));
    await waitFrames(1);
    const over2Prevented = !field.dispatchEvent(dragEvent('dragover', transfer, point));
    const dropEvent = dragEvent('drop', transfer, point);
    const dropPrevented = !field.dispatchEvent(dropEvent);

    const ok = await this.waitForEvidence(
      root,
      baseline,
      file.name,
      GEMINI_ATTACH_TIMING.verify,
    );
    if (!ok) await this.clearDragState(ref, field);

    const toast = readToast();
    debug('drop-report', {
      attempt: 'field',
      target: describe(field),
      hit: hit ? describe(hit) : null,
      connected: field.isConnected,
      isTrusted: dropEvent.isTrusted,
      type: transfer.files[0]?.type ?? '',
      files: transfer.files.length,
      types: Array.from(transfer.types),
      prevented: {
        enter: enterPrevented,
        over: overPrevented || over1Prevented || over2Prevented,
        drop: dropPrevented,
      },
      dropEffect: transfer.dropEffect,
      dragClass: this.dragClassOf(ref),
      chipsBefore: baseline,
      chipsAfter: countChipsIn(root),
      ack,
      dropped: true,
      ok,
      toast,
      ms: Date.now() - started,
    });
    return { ok, dropped: true, toast };
  }

  // ---------------------------------------------------------------- input 兜底

  private getUploadMenuButton(ref: ComposerRef): HTMLElement | null {
    return (
      ref.form.querySelector<HTMLElement>('button[jslog^="300142"][aria-haspopup="menu"]') ??
      ref.form.querySelector<HTMLElement>('button[aria-haspopup="menu"][aria-label*="上传"]') ??
      document.querySelector<HTMLElement>('button[jslog^="300142"][aria-haspopup="menu"]')
    );
  }

  /** 只取文档 input：accept 含 .md 且不含 image/*；uploader 直属优先，images-files-uploader 备选 */
  private uploadInputs(): HTMLInputElement[] {
    const all = Array.from(
      document.querySelectorAll<HTMLInputElement>(
        'gem-menu input.hidden-file-input[type="file"], .cdk-overlay-container input.hidden-file-input[type="file"]',
      ),
    );
    const docs = all.filter((input) => {
      const accept = (input.getAttribute('accept') ?? '').toLowerCase();
      return accept.includes('.md') && !accept.includes('image/');
    });
    const direct = docs.filter((input) => !input.closest('images-files-uploader'));
    const nested = docs.filter((input) => input.closest('images-files-uploader'));
    return [...direct, ...nested].slice(0, 2);
  }

  private async waitForUploadInput(timeout: number): Promise<HTMLInputElement | null> {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const inputs = this.uploadInputs();
      if (inputs.length) return inputs[0];
      await waitFrames(1);
    }
    return null;
  }

  private pointerClick(el: HTMLElement): void {
    const rect = el.getBoundingClientRect();
    const point = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    for (const type of ['mousedown', 'mouseup'] as const) {
      el.dispatchEvent(
        new MouseEvent(type, {
          bubbles: true,
          cancelable: true,
          composed: true,
          clientX: point.x,
          clientY: point.y,
          button: 0,
        }),
      );
    }
    el.click();
  }

  private closeUploadMenu(button: HTMLElement | null): void {
    if (!button) return;
    if (button.getAttribute('aria-expanded') === 'true') {
      button.click();
      if (button.getAttribute('aria-expanded') === 'true') {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      }
    }
  }

  /** 拖拽一次失败后的保底：打开「上传和工具」，写 hidden file input */
  private async inputFallback(
    ref: ComposerRef,
    file: File,
    root: HTMLElement,
    baseline: number,
  ): Promise<AttachOutcome> {
    const started = Date.now();
    const button = this.getUploadMenuButton(ref);
    let inputs = this.uploadInputs();

    if (!inputs.length && button?.getAttribute('aria-expanded') === 'true') {
      const existing = await this.waitForUploadInput(600);
      if (existing) inputs = this.uploadInputs();
    }

    if (!inputs.length && button) {
      button.click();
      let found = await this.waitForUploadInput(900);
      if (!found && button.getAttribute('aria-expanded') === 'true') {
        found = await this.waitForUploadInput(800);
      }
      if (!found && button.getAttribute('aria-expanded') !== 'true') {
        this.pointerClick(button);
        found = await this.waitForUploadInput(1500);
      }
      if (found) inputs = this.uploadInputs();
    }

    if (!inputs.length) {
      this.closeUploadMenu(button);
      debug('input-report', {
        ariaBefore: button?.getAttribute('aria-expanded') ?? null,
        ariaAfter: button?.getAttribute('aria-expanded') ?? null,
        inputs: 0,
        ok: false,
        ms: Date.now() - started,
      });
      return 'unsupported';
    }

    let wrote = false;
    let chosen = '';
    let writeResult = 'write-failed';

    for (const input of inputs) {
      if (this.hasEvidence(root, baseline, file.name)) {
        this.closeUploadMenu(button);
        return 'ok';
      }
      chosen = `${describe(input)} accept=${(input.getAttribute('accept') ?? '').slice(0, 24)}`;
      writeResult = setUploadFiles(input, file);
      if (writeResult === 'ok') wrote = true;
      if (await this.waitForEvidence(root, baseline, file.name, 1200)) {
        this.closeUploadMenu(button);
        debug('input-report', {
          ariaBefore: button?.getAttribute('aria-expanded') ?? null,
          ariaAfter: button?.getAttribute('aria-expanded') ?? null,
          inputs: inputs.length,
          chosen,
          writeResult,
          ok: true,
          ms: Date.now() - started,
        });
        return 'ok';
      }
    }

    this.closeUploadMenu(button);
    debug('input-report', {
      ariaBefore: button?.getAttribute('aria-expanded') ?? null,
      ariaAfter: button?.getAttribute('aria-expanded') ?? null,
      inputs: inputs.length,
      chosen,
      writeResult,
      chips: countChipsIn(root),
      overlayLeft: document.querySelectorAll('.cdk-overlay-container > *').length,
      ok: false,
      ms: Date.now() - started,
    });
    return wrote ? 'unverified' : 'write-failed';
  }

  /**
   * 只拖一次：内层 drop 未识别到附件时，立即走「上传和工具」hidden input。
   * drop 后不发 dragend，避免站点把上传当成取消。
   */
  async attachFile(ref: ComposerRef, file: File, _io: AttachIo): Promise<AttachOutcome> {
    const root = ref.form.closest<HTMLElement>(S.inputContainer) ?? ref.form;
    const baseline = countChipsIn(root);
    if (this.hasEvidence(root, baseline, file.name)) return 'ok';

    const field = this.getUploadDropTarget(ref);
    if (field) {
      const result = await this.dragAttempt(ref, field, root, baseline, file);
      if (result.ok) return 'ok';
      await this.clearDragState(ref, field);
    }

    // 只拖一次：失败后直接打开上传菜单，不再做第二次深层拖拽或额外等待
    const fallback = await this.inputFallback(ref, file, root, baseline);
    if (fallback === 'ok') return 'ok';
    if (!field && fallback === 'unsupported') return 'unsupported';
    return fallback === 'write-failed' ? 'write-failed' : 'unverified';
  }
}
