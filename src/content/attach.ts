import type { AttachIo, AttachOutcome, ComposerRef, PlatformAdapter } from '../adapters/types';
import { isNewChatPage, newChatUrl } from '../adapters/common';
import {
  buildMarkdownFile,
  clearPendingUpload,
  isExpired,
  peekPendingUpload,
  setUploadFiles,
  sleep,
  updatePendingUpload,
} from '../core/new-chat';
import type { AttachNotice, AttachStage, PendingUpload } from '../shared/types';

/**
 * 「新对话 → 挂载 .md」控制器。
 *
 * 关键点：ChatGPT 的 SPA 切换存在「URL 已变 '/'、旧线程 composer 仍在 DOM」的窗口，
 * 而且页面上可能同时存在 home 与 thread 两个 composer。因此：
 *  1. 必须等旧轮次 key 消失、home 草稿位出现且稳定后才挂载；
 *  2. 上传 input 必须取自同一个 form；
 *  3. 只有在目标 form 内看到附件条目（或文件名）才算成功。
 */

export interface AttachHooks {
  onStage: (stage: AttachStage, detail?: string) => void;
  onSuccess: (payload: PendingUpload) => void;
  onFailure: (notice: AttachNotice) => void;
}

export interface AttachScene {
  fromConversationId: string;
  wasNewChat: boolean;
  freshPage: boolean;
  turnKeys: Set<string>;
  /** composer 身份容器（ChatGPT 是 form，其它站点是 composer 根 div） */
  form: HTMLElement | null;
}

export interface ReadySignals {
  ref: ComposerRef | null;
  currentKeys: string[];
  unitCount: number;
}

/**
 * 就绪判定（纯函数，便于单测）。
 * 目标：宁可等待/失败，也不能把文件写进旧会话的 composer。
 */
export function evaluateReady(scene: AttachScene, signals: ReadySignals): boolean {
  const { ref, currentKeys, unitCount } = signals;
  if (!ref || !ref.visible) return false;

  const boundToFrom =
    Boolean(ref.conversationId) &&
    (ref.conversationId === scene.fromConversationId ||
      Boolean(ref.conversationId?.endsWith(scene.fromConversationId)));

  // 情况 A：composer 自带会话绑定（真实站点）
  //   只要它已经不是源会话、且处于新对话草稿位，就说明这个输入框属于新对话。
  //   这比"旧 DOM 是否卸载"更可靠：站点复用同一 composer 节点时也能正确放行。
  if (ref.conversationId) {
    const homeLike = ref.draft || ref.placement === 'home' || ref.placement === 'unknown';
    return !boundToFrom && homeLike;
  }

  // 情况 B：没有会话绑定（旧结构/新站点）→ 只能靠结构证据
  const oldTurnsGone = scene.turnKeys.size > 0 && currentKeys.every((key) => !scene.turnKeys.has(key));
  // ref.draft 是新站点（composer 被 SPA 复用）唯一可靠的新对话信号；ChatGPT 情况 A 不会走到这里
  const identityOk = scene.wasNewChat || ref.draft || scene.form !== ref.form;
  const structureOk = scene.turnKeys.size > 0 ? oldTurnsGone : unitCount === 0;
  return identityOk && structureOk;
}

const DEFAULT_READY_TIMEOUT = 15000;
const SAMPLE_INTERVAL = 300;

/** 测试用：允许通过 localStorage 缩短就绪超时，避免 E2E 干等 15 秒 */
function readyTimeout(): number {
  try {
    const custom = Number(localStorage.getItem('aidn:ready-timeout'));
    if (Number.isFinite(custom) && custom >= 500) return custom;
  } catch {
    // 忽略
  }
  return DEFAULT_READY_TIMEOUT;
}
const NAVIGATION_GRACE = 1500;
const MAX_ATTEMPTS = 3;

function debug(...args: unknown[]): void {
  try {
    if (localStorage.getItem('aidn:debug') === '1') console.info('[aidn:attach]', ...args);
  } catch {
    // 忽略
  }
}

function defaultInputAttach(adapter: PlatformAdapter, ref: ComposerRef, file: File): AttachOutcome {
  const input = adapter.getUploadInput(ref);
  if (!input) return 'unsupported';
  return setUploadFiles(input, file);
}

function attachMessage(result: AttachOutcome): string {
  switch (result) {
    case 'write-failed':
      return '输入框没有接受这次文件写入，请重试或下载 .md 手动上传';
    case 'dispatch-failed':
      return '文件已写入输入框，但页面没有响应文件选择事件，请重试';
    case 'unverified':
      return '已尝试把文件拖入输入框，但没有观察到附件出现，请重试或下载 .md';
    case 'unsupported':
      return '当前页面没有可用的文件上传入口，请下载 .md 手动上传';
    default:
      return '挂载失败，请重试或下载 .md 手动上传';
  }
}

export class AttachController {
  private flow = 0;
  private busy = false;

  constructor(
    private adapter: PlatformAdapter,
    private hooks: AttachHooks,
  ) {}

  cancel(): void {
    this.flow += 1;
    this.busy = false;
  }

  async run(mode: 'start' | 'boot' | 'retry'): Promise<void> {
    const payload = peekPendingUpload();
    if (!payload) return;
    if (this.busy) {
      debug('skip: busy');
      return;
    }
    if (isExpired(payload)) {
      this.fail(payload, '文件已过期，可下载后手动上传', false);
      return;
    }

    const flow = ++this.flow;
    this.busy = true;
    const alive = () => flow === this.flow;

    try {
      const scene = this.captureScene(mode === 'boot');
      debug('run', { mode, scene: { ...scene, turnKeys: scene.turnKeys.size } });

      if (mode !== 'boot' && !isNewChatPage(this.adapter)) {
        this.hooks.onStage('preparing');
        const control = this.adapter.getNewChatControl();
        if (control) control.click();
        else location.assign(newChatUrl(this.adapter));

        await sleep(NAVIGATION_GRACE);
        if (!alive()) return;
        if (!isNewChatPage(this.adapter)) {
          // 站点按钮没生效：整页跳转后由 boot 续跑
          debug('fallback navigation');
          location.assign(newChatUrl(this.adapter));
          return;
        }
      }

      if (!isNewChatPage(this.adapter)) {
        this.fail(payload, '尚未进入新对话，请点击左上角「新聊天」后重试', true);
        return;
      }

      this.hooks.onStage('waiting');
      const ref = await this.waitForReady(scene, alive);
      if (!alive()) return;
      if (!ref) {
        this.fail(payload, '未能确认已进入新对话（旧会话仍未卸载）', true);
        return;
      }
      debug('ready', { placement: ref.placement, conversationId: ref.conversationId });

      const makeIo = (target: ComposerRef): AttachIo => ({
        countChips: () => this.adapter.countAttachmentChips(target),
        hasFilename: (name) => (target.form.textContent ?? '').includes(name),
      });

      this.hooks.onStage('attaching');
      if (this.adapter.prepareAttach) {
        const prep = await this.adapter.prepareAttach(ref, makeIo(ref));
        if (!alive()) return;
        if (prep === 'failed') {
          this.fail(payload, '目标页面当前模式不支持附件上传（未能切换到「对话」模式）', true);
          return;
        }
      }

      // 切模式后 composer 可能被重建，重新取一次活跃输入框
      const targetRef = this.adapter.getActiveComposer() ?? ref;
      const file = buildMarkdownFile(payload.filename, payload.content);
      const result = this.adapter.attachFile
        ? await this.adapter.attachFile(targetRef, file, makeIo(targetRef))
        : defaultInputAttach(this.adapter, targetRef, file);

      if (result !== 'ok') {
        this.fail(payload, attachMessage(result), true);
        return;
      }

      // 写入即成功：先清载荷，避免面板重渲染触发第二次挂载
      clearPendingUpload();
      this.hooks.onStage('success');
      this.hooks.onSuccess(payload);
      debug('attached', payload.filename);
    } finally {
      if (alive()) this.busy = false;
    }
  }

  private captureScene(freshPage: boolean): AttachScene {
    return {
      fromConversationId: this.adapter.getConversationId(),
      wasNewChat: isNewChatPage(this.adapter),
      freshPage,
      turnKeys: new Set(this.adapter.getTurnKeys()),
      form: this.adapter.getActiveComposer()?.form ?? null,
    };
  }

  private async waitForReady(scene: AttachScene, alive: () => boolean): Promise<ComposerRef | null> {
    const deadline = Date.now() + readyTimeout();
    let stableForm: HTMLElement | null = null;
    let stableSince = 0;

    while (Date.now() < deadline) {
      if (!alive()) return null;
      if (!isNewChatPage(this.adapter) || document.visibilityState !== 'visible') {
        await sleep(SAMPLE_INTERVAL);
        continue;
      }

      const ref = this.adapter.getActiveComposer();
      const currentKeys = this.adapter.getTurnKeys();
      const unitCount = this.adapter.getMessageUnits().length;
      const ready = evaluateReady(scene, { ref, currentKeys, unitCount });

      if (ready && ref) {
        if (stableForm === ref.form) {
          if (Date.now() - stableSince >= SAMPLE_INTERVAL) return ref;
        } else {
          stableForm = ref.form;
          stableSince = Date.now();
        }
      } else {
        stableForm = null;
        debug('not ready', {
          path: location.pathname,
          unitCount,
          keys: currentKeys.length,
          placement: ref?.placement ?? null,
          conversationId: ref?.conversationId ?? null,
        });
      }

      await sleep(SAMPLE_INTERVAL);
    }
    return null;
  }

  private fail(payload: PendingUpload, reason: string, retryable: boolean): void {
    const attempts = (payload.attempts ?? 0) + 1;
    updatePendingUpload({ attempts, lastError: reason });
    this.hooks.onStage('failed', reason);
    this.hooks.onFailure({
      filename: payload.filename,
      reason,
      retryable: retryable && attempts < MAX_ATTEMPTS,
      attempts,
    });
  }
}
