import type { PlatformAdapter } from '../adapters/types';
import { isNewChatPage } from '../adapters/common';
import { ATTACH_TARGETS } from '../adapters/targets';
import {
  assessCompleteness,
  diffForPersist,
  harvest,
  harvestedToChatMessage,
  mergeMessages,
  resetHarvestCache,
} from '../core/collector';
import { anchorFromQuote, anchorToRange } from '../core/anchor';
import { fragmentToMarkdown } from '../core/dom-to-markdown';
import { buildFilename, buildMarkdown } from '../core/exporter';
import { firstUserMarkdown, hopFromConversation } from '../core/continuation';
import { ensureMarkdown } from '../core/markdown';
import { clearPendingUpload, peekPendingUpload, putPendingUpload } from '../core/new-chat';
import { buildTextIndex } from '../core/text';
import { HighlightPainter } from './highlight/painter';
import { captureSelection, rangeRect, type SelectionFailure, type SelectionResult } from '../core/selection';
import { computeToolbarLayout } from '../core/toolbar-position';
import {
  bind as bindChain,
  clearChainState,
  deleteChainNodesForConversation,
  exportChainSlice,
  findNodeByFilename,
  recordExport,
  renameBind,
  resolveChain,
  resolveFromNode,
  restoreChainSlice,
  setBindEnabled,
  unbind as unbindChain,
} from '../storage/chain';
import {
  ATTITUDES,
  PANEL_WIDTH_MAX,
  PANEL_WIDTH_MIN,
  QUOTE_HEIGHT_MAX,
  QUOTE_HEIGHT_MIN,
} from '../shared/constants';
import {
  collectBackup,
  restoreBackup,
  type BackupFile,
  type BackupOptions,
  type RestoreOptions,
  type RestoreReport,
} from '../storage/backup';
import type {
  Annotation,
  AttachNotice,
  AttachStage,
  Attitude,
  CapturedSelection,
  ChatMessage,
  CompletenessReport,
  ContinuationHop,
  Conversation,
  ExportChain,
  ExportOptions,
  PendingUpload,
  ResolvedTheme,
  Settings,
  ShortcutPreset,
  SortMode,
  ThemePreference,
  ToastAction,
} from '../shared/types';
import { downloadTextFile, truncate, uid } from '../shared/utils';
import {
  clearAllData,
  deleteAnnotation as deleteAnnotationRow,
  deleteConversationAnnotations,
  deleteConversationCascade,
  deleteConversationMessages as deleteConversationMessagesRow,
  ensureConversationRecord,
  listConversationSummaries,
  loadAnnotation,
  loadAnnotations,
  loadConversation,
  loadMessages,
  migrateConversationId,
  saveAnnotation,
  saveMessages,
  saveSettings,
  storageUsage,
  touchConversationUpdatedAt,
  upsertConversation,
  type ConversationSummary,
} from '../storage/repository';

export interface ToolbarState {
  selection: CapturedSelection;
  /** 视口坐标，已做过边界收敛 */
  left: number;
  top: number;
}

export interface ToastState {
  id: number;
  text: string;
  kind: 'info' | 'warn' | 'error';
  /** 可选动作（如「撤销」） */
  action?: ToastAction;
}

/** 数据管理弹窗的列表状态 */
export interface DataState {
  loading: boolean;
  error: string | null;
  rows: ConversationSummary[];
  /** 当前站点的浏览器占用（含网站自身缓存），仅作参考 */
  usage: { usage: number; quota: number } | null;
  loadedAt: number | null;
}

const EMPTY_DATA: DataState = { loading: false, error: null, rows: [], usage: null, loadedAt: null };

export interface AppState {
  ready: boolean;
  open: boolean;
  width: number;
  /** 已提交的宽度：只有它参与网页留白，拖动过程中正文不动 */
  committedWidth: number;
  /** 当前站点适配器 id（跨 AI 目标选择的默认值） */
  platform: string;
  /** 当前站点展示名，数据管理弹窗写「当前站点：xxx」 */
  platformName: string;
  conversationId: string;
  title: string;
  url: string;
  annotations: Annotation[];
  messages: ChatMessage[];
  completeness: CompletenessReport;
  filter: Attitude | 'all';
  search: string;
  sort: SortMode;
  toolbar: ToolbarState | null;
  exportOpen: boolean;
  newChatOpen: boolean;
  settingsOpen: boolean;
  /** 数据管理弹窗 */
  dataOpen: boolean;
  /** 备份与恢复弹窗 */
  backupOpen: boolean;
  data: DataState;
  /** 新对话挂载失败时的面板提示 */
  attachNotice: AttachNotice | null;
  /** 当前对话的接续链（更早的对话快照）；null 表示无接续 */
  chain: ExportChain | null;
  /** 面板实际生效的深浅色（auto 解析后的结果） */
  resolvedTheme: ResolvedTheme;
  /** 内容是否已稳定：false 时暂停页面写入与采集 */
  contentReady: boolean;
  settings: Settings;
  toast: ToastState | null;
  busy: string | null;
}

/** 一次导出的完整产物：内容、文件名，以及要写入接续链的元信息 */
interface ExportPayload {
  conversation: Conversation;
  /** 最终写入文件的内容：本轮 + 全部继承的历史原文 */
  content: string;
  /** 只含本轮的内容（不含历史），作为接续链节点的原文 */
  roundContent: string;
  filename: string;
  /** 本次使用的导出模式与附加选项（只作用于本轮） */
  options: ExportOptions;
  /** 本次实际继承的前序对话，按时间从早到晚；空数组 = 不继承 */
  hops: ContinuationHop[];
  /** 新节点应挂到的父节点；null = 作为新链的起点 */
  parentNodeId: string | null;
}

const EMPTY_REPORT: CompletenessReport = {
  complete: false,
  reasons: [],
  messageCount: 0,
  userCount: 0,
  assistantCount: 0,
  minIndex: null,
  maxIndex: null,
  domMinIndex: null,
  atTop: true,
  indexGap: false,
  indexed: false,
  streaming: false,
  fromCache: 0,
  missing: 0,
};

/** 划词失败提示：composer / none / empty 保持静默，避免选择抖动刷屏 */
const SELECTION_HINTS: Partial<Record<SelectionFailure, string>> = {
  editable: '可编辑模块的内容会随修改变化，暂不支持划线标注（导出完整上下文时仍保留正文）',
  outside: '只能在 AI 回复的正文里划线标注',
  'outside-body': '这块区域不属于 AI 回复正文（可能是操作栏或附件区），无法标注',
  'user-message': '只能标注 AI 回复内容，用户消息不参与标注',
  'multi-message': '一次只能标注一条 AI 回复中的内容',
  media: '图片、视频、图表、公式等非文本内容暂不支持划线标注，请选择周围的文字',
  unanchored: '这段内容无法建立稳定的文本锚点，已取消本次标注',
};

function clampPanelWidth(width: number): number {
  return Math.min(PANEL_WIDTH_MAX, Math.max(PANEL_WIDTH_MIN, Math.round(width)));
}

export class AppStore {
  private state: AppState;
  private listeners = new Set<() => void>();
  private harvestTimer: ReturnType<typeof setTimeout> | null = null;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private toastSeq = 0;
  private painter: HighlightPainter;
  private backfillAttempts = new Map<string, number>();
  private attachRunner: ((mode: 'start' | 'boot' | 'retry') => void) | null = null;
  private pendingHarvest = false;
  private harvesting = false;
  private lastBusy = false;
  /** 已确认稳定但站点仍在生成：等忙→闲再置就绪，避免流式中途分栏 */
  private readyPending = false;
  private readyTimer: ReturnType<typeof setTimeout> | null = null;
  private persisted = new Map<string, string>();
  /** 本次页面会话里已补写过 conversations 记录的会话，避免每次采集都写一次 */
  private recordedConversations = new Set<string>();
  /**
   * 挂载成功时若还停在源会话（SPA 尚未切换），先记下待绑定关系，
   * 等路由切到新会话再落库，避免把「接续」写回源会话自己。
   */
  private pendingBind: { lineageId: string; fromConversationId: string } | null = null;
  /** 最近一次可撤销删除的恢复动作；切换会话 / 刷新后失效 */
  private pendingUndo: { restore: () => Promise<void> } | null = null;

  constructor(
    private adapter: PlatformAdapter,
    settings: Settings,
    initial: {
      annotations: Annotation[];
      messages: ChatMessage[];
      conversationId: string;
      title: string;
      resolvedTheme: ResolvedTheme;
    },
  ) {
    const width = clampPanelWidth(settings.panelWidth);
    this.state = {
      ready: true,
      open: settings.panelOpen,
      width,
      committedWidth: width,
      platform: adapter.id,
      platformName: adapter.name,
      conversationId: initial.conversationId,
      title: initial.title,
      url: location.href,
      annotations: initial.annotations,
      messages: initial.messages,
      completeness: EMPTY_REPORT,
      filter: 'all',
      search: '',
      sort: 'message',
      toolbar: null,
      exportOpen: false,
      newChatOpen: false,
      settingsOpen: false,
      dataOpen: false,
      backupOpen: false,
      data: EMPTY_DATA,
      attachNotice: null,
      chain: null,
      resolvedTheme: initial.resolvedTheme,
      // 就绪由首轮采集决定：加载期不出分栏，也不采集
      contentReady: false,
      settings,
      toast: null,
      busy: null,
    };
    this.painter = new HighlightPainter(adapter);
    this.painter.setMode(settings.highlightMode);
    // 记下激活瞬间的忙闲，否则「激活后才结束」的流式会漏掉 busy→idle 的切换
    this.lastBusy = adapter.isBusy();
  }

  getSnapshot = (): AppState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private patch(partial: Partial<AppState>): void {
    this.state = { ...this.state, ...partial };
    this.listeners.forEach((listener) => listener());
  }

  private persistSettings(): void {
    void saveSettings(this.state.settings);
  }

  // ---------------------------------------------------------------- 采集

  async harvestNow(options: { persist?: boolean } = {}): Promise<boolean> {
    if (this.harvesting) return false;
    const conversationId = this.adapter.getConversationId();
    if (conversationId !== this.state.conversationId) {
      await this.handleRouteChange(conversationId);
      return true;
    }

    this.harvesting = true;
    try {
      let harvested: ReturnType<typeof harvest>['messages'] = [];
      let streaming = false;
      let units: ReturnType<typeof harvest>['units'] = [];
      try {
        const result = harvest(this.adapter);
        harvested = result.messages;
        streaming = result.streaming;
        units = result.units;
      } catch (error) {
        console.error('[AI 决策摘要] 采集失败', error);
        return false;
      }
      const fresh = harvested.map((message) => harvestedToChatMessage(message, conversationId, this.adapter.id));
      // 新对话还没拿到真实会话 ID 时不落库，避免把旧线程残留写进新会话
      if (options.persist !== false && !conversationId.startsWith('pending-')) {
        const changed = diffForPersist(this.persisted, fresh);
        if (changed.length) void saveMessages(changed);
      }
      // 只有采集到消息才补写会话记录：让「只浏览、未标注」的会话也能出现在数据管理列表
      if (!conversationId.startsWith('pending-') && fresh.length) {
        this.ensureConversationRow(conversationId);
      }

      const { merged, fromCache } = mergeMessages(this.state.messages, fresh);
      let report = assessCompleteness({
        domMessages: harvested,
        merged,
        fromCache,
        scrollEl: this.adapter.getScrollContainer(),
        streaming,
        indexed: this.adapter.supportsMessageIndex(),
        firstRole: merged[0]?.role ?? null,
      });

      // 站点专属的「未识别」提示（Gemini 工作模式 / 豆包非会话页 / DeepSeek 未加载）
      const unavailable = merged.length === 0 ? this.adapter.getUnavailableReason?.() : null;
      if (unavailable) {
        report = {
          ...report,
          reasons: [
            unavailable,
            ...report.reasons.filter((reason) => reason !== '尚未采集到任何聊天消息，请确认当前页面是已开始的对话。'),
          ],
        };
      }

      this.patch({ messages: merged, completeness: report, url: location.href, title: this.adapter.getConversationTitle() });

      this.painter.setAnnotations(this.state.annotations);
      this.painter.refresh(false, units);
      void this.backfillAnchors();
      return true;
    } finally {
      this.harvesting = false;
    }
  }

  /**
   * 补写会话记录（只保留标题与链接，不含任何消息内容）。
   * 每个会话在本次页面会话里只写一次，避免采集过程中反复读写。
   */
  private ensureConversationRow(conversationId: string): void {
    if (this.recordedConversations.has(conversationId)) return;
    this.recordedConversations.add(conversationId);
    void ensureConversationRecord({
      id: conversationId,
      platform: this.adapter.id,
      title: this.adapter.getConversationTitle() || this.state.title,
      url: location.href,
    }).catch(() => undefined);
  }

  /** 流式期间只记标记，等 idle 后再采一次，避免和站点渲染抢主线程 */
  scheduleHarvest(delay = 1200): void {
    if (!this.state.contentReady) return;
    this.pendingHarvest = true;
    // 忙闲由 1s 轮询与 resumeAfterStable 维护；这里不再每次 DOM 变动都查站点。
    // flushIfIdle 在真正采集前仍会做一次权威 isBusy() 判断。
    if (this.lastBusy) return;
    if (this.harvestTimer) clearTimeout(this.harvestTimer);
    this.harvestTimer = setTimeout(() => {
      this.harvestTimer = null;
      void this.flushIfIdle();
    }, delay);
  }

  /**
   * 轮询忙闲：站点常用「移除 class」结束流式，不会产生 childList 变化，
   * 只靠 DOM 观察会永远收不到结束信号。
   */
  pollBusy(): void {
    // 就绪前也要跑：markReady 挂在等待「忙→闲」，否则会永远停在加载态
    if (!this.state.contentReady && !this.readyPending) return;
    const busy = this.adapter.isBusy();
    const wasBusy = this.lastBusy;
    this.lastBusy = busy;
    if (wasBusy && !busy) {
      if (this.readyPending) this.commitReady();
      this.scheduleHarvest(200);
    }
    if (!busy) void this.flushIfIdle();
  }

  /** 由 1.5s 轮询与防抖定时器共同调用：确认空闲后才真正采集 */
  async flushIfIdle(): Promise<void> {
    if (!this.state.contentReady || !this.pendingHarvest || this.harvesting) return;
    if (this.adapter.isBusy()) return;
    this.pendingHarvest = false;
    if (this.harvestTimer) {
      clearTimeout(this.harvestTimer);
      this.harvestTimer = null;
    }
    await this.harvestNow();
  }

  markReady(): void {
    if (this.state.contentReady) return;
    // 站点还在生成时先不分栏：等忙→闲再一次性挤压，避免流式中途重排正文
    if (this.adapter.isBusy()) {
      this.readyPending = true;
      this.lastBusy = true;
      if (this.readyTimer) clearTimeout(this.readyTimer);
      // 兜底：忙标记卡死时不能让面板永远停在加载态
      this.readyTimer = setTimeout(() => this.commitReady(), 10_000);
      return;
    }
    this.commitReady();
  }

  private commitReady(): void {
    if (this.readyTimer) {
      clearTimeout(this.readyTimer);
      this.readyTimer = null;
    }
    this.readyPending = false;
    if (this.state.contentReady) return;
    this.patch({ contentReady: true });
    // 等待期 scheduleHarvest 被闸门挡住，就绪后补采一次
    this.scheduleHarvest(300);
    void this.refreshChain();
  }

  /** 切换对话：先停止一切页面写入与采集，等新内容稳定后再恢复 */
  suspendForNavigation(): void {
    if (this.harvestTimer) {
      clearTimeout(this.harvestTimer);
      this.harvestTimer = null;
    }
    if (this.readyTimer) {
      clearTimeout(this.readyTimer);
      this.readyTimer = null;
    }
    this.readyPending = false;
    this.pendingHarvest = false;
    this.painter.suspend();
    this.patch({ contentReady: false, toolbar: null });
  }

  async resumeAfterStable(): Promise<void> {
    const conversationId = this.adapter.getConversationId();
    if (conversationId !== this.state.conversationId) await this.loadConversationData(conversationId);
    this.lastBusy = this.adapter.isBusy();
    // 先采集、再置就绪：contentReady 才真正代表「首轮采集已完成」
    await this.harvestNow();
    this.markReady();
  }

  async handleRouteChange(nextId?: string): Promise<void> {
    const changed = await this.loadConversationData(nextId);
    if (!changed) return;
    this.updateBadge();
    await this.harvestNow();
  }

  /** 只加载会话数据，不采集、不画高亮；恢复流程由调用方决定时机 */
  private async loadConversationData(nextId?: string): Promise<boolean> {
    const conversationId = nextId ?? this.adapter.getConversationId();
    if (conversationId === this.state.conversationId) return false;

    // 新对话拿到真实 URL ID 后迁移临时数据
    if (this.state.conversationId.startsWith('pending-') && !conversationId.startsWith('pending-')) {
      await migrateConversationId(this.state.conversationId, conversationId);
      await renameBind(this.adapter.id, this.state.conversationId, conversationId);
    }

    resetHarvestCache();
    this.persisted.clear();
    // 换会话后上一条删除的撤销不再指向当前页面，直接失效
    this.pendingUndo = null;
    this.patch({ toolbar: null, exportOpen: false, settingsOpen: false, dataOpen: false, busy: null });

    const [annotations, messages] = await Promise.all([
      loadAnnotations(conversationId),
      loadMessages(conversationId),
    ]);
    this.patch({
      conversationId,
      annotations,
      messages,
      completeness: EMPTY_REPORT,
      title: this.adapter.getConversationTitle(),
    });
    this.painter.setAnnotations(annotations);

    // 挂载成功时还没切到新会话的绑定，等路由真的切过来再落库
    // 新对话此时可能仍是 pending-*，先绑临时 ID，拿到真实 ID 后由 renameBind 迁移
    const pending = this.pendingBind;
    if (pending && conversationId !== pending.fromConversationId) {
      this.pendingBind = null;
      await bindChain(this.adapter.id, conversationId, pending.lineageId);
    }
    await this.refreshChain();
    return true;
  }

  // ---------------------------------------------------------------- 选区

  private showToast(
    text: string,
    kind: ToastState['kind'] = 'info',
    options: { action?: ToastAction; durationMs?: number } = {},
  ): void {
    this.toastSeq += 1;
    this.patch({ toast: { id: this.toastSeq, text, kind, action: options.action } });
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      this.patch({ toast: null });
    }, options.durationMs ?? 2600);
  }

  notify(text: string, kind: ToastState['kind'] = 'info'): void {
    this.showToast(text, kind);
  }

  /**
   * 登记一次删除的撤销机会：关闭删除保护时只提示，不注册；
   * 新的删除会直接覆盖旧快照，只保留最近一次。
   */
  private registerUndo(message: string, restore: () => Promise<void>): void {
    if (!this.state.settings.undoDelete) {
      this.showToast(message);
      return;
    }
    this.pendingUndo = { restore };
    this.showToast(message, 'info', {
      durationMs: this.state.settings.undoWindowMs,
      action: { label: '撤销', run: () => void this.undoDelete() },
    });
  }

  /** toast 上的「撤销」：取走快照并恢复；失败时提示原因 */
  private async undoDelete(): Promise<void> {
    const pending = this.pendingUndo;
    if (!pending) return;
    this.pendingUndo = null;
    if (this.toastTimer) {
      clearTimeout(this.toastTimer);
      this.toastTimer = null;
    }
    this.patch({ toast: null });
    try {
      await pending.restore();
      this.showToast('已撤销删除');
    } catch (error) {
      this.showToast(`撤销失败：${(error as Error).message}`, 'error');
    }
  }

  /** 用户松开鼠标 / 键盘选择结束 */
  refreshSelection(): void {
    const result: SelectionResult = captureSelection(this.adapter);
    if (!result.ok) {
      if (this.state.toolbar) this.patch({ toolbar: null });
      const hint = SELECTION_HINTS[result.reason];
      if (hint) this.showToast(hint, 'warn');
      return;
    }

    const { selection } = result;
    const rect = selection.rect;
    // 选区整体在视口之外（例如页面刚滚动过）时不显示，避免浮在无意义的位置
    if (rect.bottom < 0 || rect.top > window.innerHeight) {
      this.patch({ toolbar: null });
      return;
    }

    const { left, top } = computeToolbarLayout(rect, {
      width: window.innerWidth,
      height: window.innerHeight,
    });

    this.patch({ toolbar: { selection, left, top } });
  }

  /** 窗口尺寸变化后，选区会被重排，需要按当前 Range 重新定位（不能用旧快照） */
  repositionToolbar(): void {
    if (!this.state.toolbar) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return;
    const { left, top } = computeToolbarLayout(rangeRect(sel.getRangeAt(0)), {
      width: window.innerWidth,
      height: window.innerHeight,
    });
    this.patch({ toolbar: { ...this.state.toolbar, left, top } });
  }

  hideToolbar(): void {
    if (this.state.toolbar) this.patch({ toolbar: null });
  }

  async applyAttitude(attitude: Attitude): Promise<void> {
    const toolbar = this.state.toolbar;
    if (!toolbar) return;
    const { selection } = toolbar;
    // 没有锚点就不落库：否则会出现「面板有记录、网页永不高亮」
    if (!selection.anchor) {
      this.patch({ toolbar: null });
      this.showToast('这段内容无法建立稳定的文本锚点，未创建标注', 'warn');
      return;
    }
    const now = Date.now();
    const annotation: Annotation = {
      id: uid('ann_'),
      conversationId: this.state.conversationId,
      platform: this.adapter.id,
      messageId: selection.messageId ?? '',
      messageIndex: selection.messageIndex,
      quote: selection.quote,
      quoteMarkdown: selection.quoteMarkdown,
      anchor: selection.anchor,
      attitude,
      note: '',
      refined: '',
      sourceUrl: location.href,
      createdAt: now,
      updatedAt: now,
      active: true,
      history: [],
    };

    // 清掉原生选区，否则蓝色选中态会盖住刚画上的标记
    try {
      window.getSelection()?.removeAllRanges();
    } catch {
      // 忽略：选区可能已被浏览器回收
    }

    this.patch({ annotations: [...this.state.annotations, annotation], toolbar: null });
    this.painter.setAnnotations(this.state.annotations);
    this.painter.refresh(true);
    this.showToast(`已记录：${ATTITUDES[attitude].icon} ${ATTITUDES[attitude].label}`, 'info');
    this.updateBadge();
    try {
      await saveAnnotation(annotation);
      await this.touchConversation();
    } catch (error) {
      this.showToast(`保存失败：${(error as Error).message}`, 'error');
    }
  }

  private async touchConversation(): Promise<void> {
    const conversation: Conversation = {
      id: this.state.conversationId,
      platform: this.adapter.id,
      title: this.state.title,
      url: location.href,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    await upsertConversation(conversation);
  }

  async updateAnnotation(
    id: string,
    patch: Partial<Pick<Annotation, 'attitude' | 'note' | 'refined' | 'anchor' | 'quoteMarkdown'>>,
  ): Promise<void> {
    const current = this.state.annotations.find((a) => a.id === id);
    if (!current) return;
    const now = Date.now();
    const history = [...current.history];
    if (patch.attitude && patch.attitude !== current.attitude) {
      history.push({ from: current.attitude, to: patch.attitude, at: now });
    }
    const next: Annotation = {
      ...current,
      ...patch,
      // 原始引文永不可改
      quote: current.quote,
      updatedAt: now,
      history,
    };
    this.patch({ annotations: this.state.annotations.map((a) => (a.id === id ? next : a)) });
    if (patch.attitude) {
      this.painter.setAnnotations(this.state.annotations);
      this.painter.refresh(true);
    }
    try {
      await saveAnnotation(next);
      await this.touchConversation();
    } catch (error) {
      this.showToast(`保存失败：${(error as Error).message}`, 'error');
    }
  }

  async removeAnnotation(id: string): Promise<void> {
    const target = this.state.annotations.find((a) => a.id === id);
    this.patch({ annotations: this.state.annotations.filter((a) => a.id !== id) });
    this.painter.setAnnotations(this.state.annotations);
    this.painter.refresh(true);
    this.updateBadge();
    try {
      await deleteAnnotationRow(id);
      if (target) {
        await this.touchConversation();
        this.registerUndo('已删除 1 条摘要', async () => {
          await saveAnnotation(target);
          await this.reloadCurrentAnnotations();
          await this.refreshDataList();
        });
      }
    } catch (error) {
      this.showToast(`删除失败：${(error as Error).message}`, 'error');
    }
  }

  // ---------------------------------------------------------------- 面板

  toggleOpen(): void {
    const open = !this.state.open;
    this.patch({ open, settingsOpen: open ? this.state.settingsOpen : false });
    this.patch({ settings: { ...this.state.settings, panelOpen: open } });
    this.persistSettings();
  }

  setWidth(width: number, commit = false): void {
    const clamped = clampPanelWidth(width);
    if (!commit) {
      // 拖动中只改面板，正文宽度等松手后一次调整
      this.patch({ width: clamped });
      return;
    }
    this.patch({
      width: clamped,
      committedWidth: clamped,
      settings: { ...this.state.settings, panelWidth: clamped },
    });
    this.persistSettings();
  }

  setFilter(filter: Attitude | 'all'): void {
    this.patch({ filter });
  }

  setSearch(search: string): void {
    this.patch({ search });
  }

  setSort(sort: SortMode): void {
    this.patch({ sort });
  }

  openExport(): void {
    this.patch({ exportOpen: true, newChatOpen: false, settingsOpen: false, dataOpen: false, toolbar: null });
    void this.refreshChain();
  }

  closeExport(): void {
    this.patch({ exportOpen: false });
  }

  openNewChat(): void {
    this.patch({ newChatOpen: true, exportOpen: false, settingsOpen: false, dataOpen: false, toolbar: null });
    void this.refreshChain();
  }

  closeNewChat(): void {
    this.patch({ newChatOpen: false });
  }

  /** 设置：网页标记形式 */
  setHighlightMode(mode: Settings['highlightMode']): void {
    const settings: Settings = { ...this.state.settings, highlightMode: mode };
    this.patch({ settings });
    this.persistSettings();
    this.painter.setMode(mode);
  }

  /** 宿主通知：auto 模式下页面主题变化后更新实际生效值 */
  setResolvedTheme(theme: ResolvedTheme): void {
    if (theme === this.state.resolvedTheme) return;
    this.patch({ resolvedTheme: theme });
  }

  /** 设置：面板打开时是否挤压页面（默认分栏，关闭则覆盖） */
  setSqueezePage(squeeze: boolean): void {
    this.patch({
      settings: { ...this.state.settings, squeezePage: squeeze, squeezePageCustomized: true },
    });
    this.persistSettings();
  }

  /** 设置：打开导出弹窗时沿用上一次导出的模式与勾选项 */
  setRememberExportOptions(remember: boolean): void {
    this.patch({
      settings: { ...this.state.settings, rememberExportOptions: remember },
    });
    this.persistSettings();
  }

  /** 设置：删除后提供撤销 */
  setUndoDelete(value: boolean): void {
    this.patch({ settings: { ...this.state.settings, undoDelete: value } });
    this.persistSettings();
  }

  /** 设置：撤销窗口（仅允许 5000 / 10000 / 30000，其余回落 10000） */
  setUndoWindow(ms: number): void {
    const next = ms === 5000 || ms === 10000 || ms === 30000 ? ms : 10000;
    this.patch({ settings: { ...this.state.settings, undoWindowMs: next } });
    this.persistSettings();
  }

  /** 设置：是否启用页面内快捷键 */
  setShortcutsEnabled(value: boolean): void {
    this.patch({ settings: { ...this.state.settings, shortcutsEnabled: value } });
    this.persistSettings();
  }

  /** 设置：快捷键修饰键预设 */
  setShortcutPreset(preset: ShortcutPreset): void {
    this.patch({ settings: { ...this.state.settings, shortcutPreset: preset } });
    this.persistSettings();
  }

  /** 设置：面板主题（auto / light / dark） */
  setThemePreference(pref: ThemePreference): void {
    this.patch({
      settings: { ...this.state.settings, theme: pref },
      resolvedTheme: pref === 'auto' ? this.state.resolvedTheme : pref,
    });
    this.persistSettings();
  }

  /** 顶部按钮：按当前实际主题取反，并锁定为手动值 */
  toggleTheme(): void {
    this.setThemePreference(this.state.resolvedTheme === 'dark' ? 'light' : 'dark');
  }

  /** 设置：摘要片段高度（null = 动态） */
  setQuoteHeight(height: number | null): void {
    const next = height === null ? null : Math.min(QUOTE_HEIGHT_MAX, Math.max(QUOTE_HEIGHT_MIN, Math.round(height)));
    const settings: Settings = { ...this.state.settings, quoteHeight: next };
    this.patch({ settings });
    this.persistSettings();
  }

  toggleSettings(): void {
    const settingsOpen = !this.state.settingsOpen;
    // 打开设置时收起其它弹窗，避免两个 overlay 叠在一起
    this.patch(
      settingsOpen
        ? { settingsOpen, exportOpen: false, newChatOpen: false, dataOpen: false, toolbar: null }
        : { settingsOpen },
    );
  }

  async savePromptTemplate(template: string): Promise<void> {
    const settings: Settings = { ...this.state.settings, promptTemplate: template };
    this.patch({ settings });
    await saveSettings(settings);
    this.showToast('提示词模板已保存');
  }

  // ---------------------------------------------------------------- 接续链

  /**
   * 解析当前对话接续自哪些历史对话。
   * 优先用挂载时写入的绑定；没有绑定再按「首条消息里挂载的文件名」兜底识别。
   */
  async refreshChain(): Promise<ExportChain | null> {
    const platform = this.adapter.id;
    const conversationId = this.adapter.getConversationId();
    if (!conversationId) {
      this.patch({ chain: null });
      return null;
    }

    const bound = await resolveChain(platform, conversationId);
    if (bound) {
      const chain: ExportChain = {
        nodeId: bound.nodeId,
        enabled: bound.enabled,
        hops: bound.hops,
        source: 'bind',
        truncated: bound.truncated,
      };
      this.patch({ chain });
      return chain;
    }

    // 兜底：用户可能是「下载 .md 后手动上传」，此时没有挂载通道写入的绑定
    const text = firstUserMarkdown(this.state.messages);
    const matched = text ? await findNodeByFilename(text, { excludeConversationId: conversationId }) : null;
    const resolved = matched ? await resolveFromNode(matched.nodeId) : null;
    if (matched && resolved && resolved.hops.length) {
      const chain: ExportChain = {
        nodeId: matched.nodeId,
        enabled: true,
        hops: resolved.hops,
        source: 'attachment',
        truncated: resolved.truncated,
        matchedTitle: matched.hop.conversation.title,
      };
      this.patch({ chain });
      return chain;
    }

    this.patch({ chain: null });
    return null;
  }

  /** 面板上的「断开 / 恢复接续」：只改开关，不动任何批注与消息 */
  async setChainEnabled(enabled: boolean): Promise<void> {
    const chain = this.state.chain;
    if (!chain) return;
    const conversationId = this.adapter.getConversationId();
    if (chain.source === 'bind') {
      await setBindEnabled(this.adapter.id, conversationId, enabled);
    } else {
      // 兜底识别没有绑定记录：补写一条，断开/恢复才能跨刷新保持
      await bindChain(this.adapter.id, conversationId, chain.nodeId, enabled);
    }
    this.patch({ chain: { ...chain, enabled, source: 'bind' } });
    this.showToast(enabled ? '已恢复接续' : '已断开接续，本次导出不再继承此前对话');
  }

  /** 挂载成功：把「本对话接续自哪个节点」记下来，供之后导出时回溯 */
  async bindAttachedChain(payload: PendingUpload): Promise<void> {
    const lineageId = payload.lineageId;
    if (!lineageId) return;
    const live = this.adapter.getConversationId();
    // 还停在源会话（SPA 未完成切换）：等路由切到新对话再绑，避免写回源会话自己。
    // 源会话是真实 ID 才需要等待；pending-* 说明本来就是同一个新对话草稿，可直接绑。
    if (payload.fromConversationId && live === payload.fromConversationId && !live.startsWith('pending-')) {
      this.pendingBind = { lineageId, fromConversationId: payload.fromConversationId };
      return;
    }
    if (!live) return;
    await bindChain(this.adapter.id, live, lineageId);
    await this.refreshChain();
  }

  // ---------------------------------------------------------------- 导出

  /** 生成一次导出的全部产物；exportNow 与 startNewChat 共用，避免两处拼装走样 */
  private async buildExportPayload(options: ExportOptions, inherit = true): Promise<ExportPayload> {
    await this.harvestNow();
    const chain = await this.refreshChain();
    const useChain = Boolean(inherit && chain && chain.enabled);
    const hops = useChain && chain ? chain.hops : [];
    const conversation: Conversation = {
      id: this.state.conversationId,
      platform: this.adapter.id,
      title: this.state.title,
      url: location.href,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    const input = {
      conversation,
      messages: this.state.messages,
      annotations: this.state.annotations,
      options,
      promptTemplate: this.state.settings.promptTemplate,
      chain: hops,
    };
    return {
      conversation,
      // 最终内容 = 本轮 + 继承的历史原文；roundContent 只保留本轮，写入接续链
      content: buildMarkdown(input),
      roundContent: buildMarkdown({ ...input, chain: [] }),
      filename: buildFilename(input),
      options,
      hops,
      parentNodeId: useChain && chain ? chain.nodeId : null,
    };
  }

  /** 预览用载荷：生成内容与文件名，但不写接续链、不下载、不关闭弹窗 */
  async previewExport(
    options: ExportOptions,
    inherit = true,
  ): Promise<{ content: string; filename: string }> {
    const payload = await this.buildExportPayload(options, inherit);
    return { content: payload.content, filename: payload.filename };
  }

  /** 把本次导出写成接续链的一个节点（下载路径也写，供之后手动上传时按文件名识别） */
  private async persistChainNode(payload: ExportPayload): Promise<string | null> {
    try {
      const messages = this.state.messages;
      const annotations = this.state.annotations;
      return await recordExport({
        parentNodeId: payload.parentNodeId,
        // 只存本轮 Markdown 原文与计数：完整 messages/annotations 不再写入新节点，节省空间
        hop: hopFromConversation(payload.conversation, [], [], Date.now(), {
          exportedMarkdown: payload.roundContent,
          mode: payload.options.mode,
          stats: {
            messages: messages.length,
            annotations: annotations.length,
            user: messages.filter((message) => message.role === 'user').length,
            assistant: messages.filter((message) => message.role === 'assistant').length,
          },
        }),
        filename: payload.filename,
      });
    } catch {
      // 链写入失败不影响导出本身
      return null;
    }
  }

  async exportNow(options: ExportOptions, inherit = true): Promise<void> {
    const payload = await this.buildExportPayload(options, inherit);
    downloadTextFile(payload.filename, payload.content);
    await this.persistChainNode(payload);
    this.patch({ exportOpen: false, settings: { ...this.state.settings, exportOptions: options } });
    this.persistSettings();
    this.showToast(`已导出 ${payload.filename}`);
  }

  /**
   * 生成同一份 Markdown，但不开下载：先存载荷，再等同点击站点左上角「新对话」，
   * 新页面上的内容脚本会把文件挂到输入框（不发送）。
   */
  async startNewChat(
    options: ExportOptions,
    targetId: string = this.adapter.id,
    inherit = true,
  ): Promise<void> {
    const payload = await this.buildExportPayload(options, inherit);
    const { filename, content } = payload;
    const lineageId = (await this.persistChainNode(payload)) ?? undefined;

    // 跨 AI：新开标签页，由目标页内容脚本认领并挂载；本页不写 sessionStorage、不触发本页挂载
    if (targetId !== this.adapter.id) {
      const target = ATTACH_TARGETS.find((item) => item.id === targetId);
      if (!target) {
        this.showToast('不支持的目标网页', 'warn');
        return;
      }
      let response: { ok?: boolean; reason?: string } | undefined;
      try {
        response = await chrome.runtime.sendMessage({
          type: 'aidn:xfer:open',
          targetId,
          filename,
          content,
          lineageId,
        });
      } catch {
        response = { ok: false };
      }
      if (!response?.ok) {
        downloadTextFile(filename, content);
        // 降级下载也算一次导出，写入选项，避免「记住上一次」漏记
        this.patch({
          newChatOpen: false,
          settings: { ...this.state.settings, exportOptions: options },
        });
        this.persistSettings();
        this.showToast(`无法打开 ${target.name} 的新对话，已改为下载 .md`, 'warn');
        return;
      }
      this.patch({
        newChatOpen: false,
        exportOpen: false,
        attachNotice: null,
        settings: { ...this.state.settings, exportOptions: options },
      });
      this.persistSettings();
      this.showToast(`已在新标签页打开 ${target.name}，正在挂载…`);
      return;
    }

    // 从已有会话发起时，为「新对话」分配全新的临时会话 ID，避免沿用上一次草稿
    if (!isNewChatPage(this.adapter)) this.adapter.rotateConversationId();

    putPendingUpload({
      filename,
      content,
      createdAt: Date.now(),
      fromConversationId: this.state.conversationId,
      attempts: 0,
      lineageId,
    });

    this.patch({
      newChatOpen: false,
      exportOpen: false,
      attachNotice: null,
      settings: { ...this.state.settings, exportOptions: options },
    });
    this.persistSettings();
    this.showToast('正在新对话中挂载文件…');

    this.attachRunner?.('start');
  }

  // ---------------------------------------------------------------- 新对话挂载

  registerAttachRunner(runner: (mode: 'start' | 'boot' | 'retry') => void): void {
    this.attachRunner = runner;
  }

  /** 挂载阶段变化：等待时用 busy 提示，成功即收起提示 */
  setAttachStage(stage: AttachStage, detail?: string): void {
    if (stage === 'success') {
      this.patch({ busy: null, attachNotice: null });
      return;
    }
    if (stage === 'failed') {
      this.patch({ busy: null });
      return;
    }
    if (stage === 'idle') {
      this.patch({ busy: null });
      return;
    }
    const text = stage === 'waiting' ? '正在等待新对话就绪…' : '正在新对话中挂载文件…';
    this.patch({ busy: detail || text });
  }

  /** 挂载失败：强制展开面板，让用户能看到重试/下载入口 */
  setAttachFailure(notice: AttachNotice): void {
    this.patch({
      attachNotice: notice,
      busy: null,
      open: true,
      settingsOpen: false,
      settings: { ...this.state.settings, panelOpen: true },
    });
    this.persistSettings();
    this.updateBadge();
  }

  retryAttach(): void {
    this.patch({ attachNotice: null });
    this.attachRunner?.('retry');
  }

  /** 关闭提示：同时丢弃待挂载文件，不再自动尝试 */
  dismissAttach(): void {
    clearPendingUpload();
    this.patch({ attachNotice: null, busy: null });
  }

  /** 用户显式选择下载（只有这里会触发浏览器的保存弹窗） */
  downloadPendingAttach(): void {
    const pending = peekPendingUpload();
    if (pending) downloadTextFile(pending.filename, pending.content);
    clearPendingUpload();
    this.patch({ attachNotice: null, busy: null });
  }

  // ---------------------------------------------------------------- 定位

  locateMessage(messageId: string): void {
    const element = this.adapter.findMessageElement(messageId);
    if (!element) {
      this.showToast('该消息尚未加载，请先向上滚动加载历史消息', 'warn');
      return;
    }
    element.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const original = {
      outline: element.style.outline,
      outlineOffset: element.style.outlineOffset,
      borderRadius: element.style.borderRadius,
      transition: element.style.transition,
    };
    element.style.transition = 'outline-color .2s ease';
    element.style.outline = '2px solid #7c9a86';
    element.style.outlineOffset = '4px';
    element.style.borderRadius = '10px';
    setTimeout(() => {
      element.style.outline = original.outline;
      element.style.outlineOffset = original.outlineOffset;
      element.style.borderRadius = original.borderRadius;
      element.style.transition = original.transition;
    }, 1800);
  }

  /** 数据管理里点「定位」：先关弹窗，等一帧再滚回网页上的原回复 */
  locateFromData(messageId: string): void {
    this.closeData();
    if (!messageId) return;
    requestAnimationFrame(() => this.locateMessage(messageId));
  }

  // ---------------------------------------------------------------- 完整性

  async completeHistory(): Promise<void> {
    const scrollEl = this.adapter.getScrollContainer();
    if (!scrollEl) {
      this.showToast('未找到聊天滚动区域，请手动向上滚动加载历史消息', 'warn');
      return;
    }
    const originalTop = scrollEl.scrollTop;
    this.patch({ busy: '正在向上加载历史消息…' });
    try {
      let lastCount = -1;
      for (let round = 0; round < 24; round += 1) {
        scrollEl.scrollTop = 0;
        await new Promise((resolve) => setTimeout(resolve, 550));
        await this.harvestNow();
        const report = this.state.completeness;
        // indexed 用序号；虚拟列表/无序号站点用「到顶 + 条数稳定」判定，避免白转 24 轮
        const done = report.indexed
          ? report.minIndex === 0 && !report.indexGap
          : report.complete || (report.atTop && report.messageCount === lastCount);
        if (done) break;
        lastCount = report.messageCount;
      }
    } finally {
      scrollEl.scrollTop = originalTop;
      this.patch({ busy: null });
    }
    const report = this.state.completeness;
    if (report.complete) this.showToast('历史消息已加载完整');
    else this.showToast(`仍有缺失：${truncate(report.reasons[0] ?? '未知原因', 48)}`, 'warn');
  }

  // ---------------------------------------------------------------- 旧数据回填

  /**
   * 旧版本标注只有纯文本、没有锚点。消息可用时补写一次锚点与 Markdown，
   * 让历史标注也能在网页上显示标记。每条会话最多尝试 3 次。
   */
  private async backfillAnchors(): Promise<void> {
    const conversationId = this.state.conversationId;
    const attempts = this.backfillAttempts.get(conversationId) ?? 0;
    if (attempts >= 3) return;

    const missing = this.state.annotations.filter((item) => !item.anchor);
    if (!missing.length) return;

    // 与 painter 使用同一个正文根：不能再用 unit.element（会把正文根之外的文字算进偏移）
    const bodies = new Map(this.adapter.getMessageUnits().map((unit) => [unit.id, unit.contentElement]));
    const updates: Annotation[] = [];
    let hadElement = false;
    for (const item of missing) {
      const body = bodies.get(item.messageId);
      if (!body) continue;
      hadElement = true;
      const anchor = anchorFromQuote(body, item.messageId, item.quote);
      if (!anchor) continue;

      let quoteMarkdown = item.quoteMarkdown;
      if (!quoteMarkdown) {
        const range = anchorToRange(buildTextIndex(body), anchor);
        if (range) {
          try {
            quoteMarkdown = ensureMarkdown(fragmentToMarkdown(range.cloneContents()), item.quote);
          } catch {
            quoteMarkdown = undefined;
          }
        }
      }
      updates.push({ ...item, anchor, quoteMarkdown, updatedAt: Date.now() });
    }

    // 消息还没加载出来时不计入尝试次数，等下一次 DOM 变化再试
    if (hadElement) this.backfillAttempts.set(conversationId, attempts + 1);
    if (!updates.length) return;

    const byId = new Map(updates.map((item) => [item.id, item]));
    this.patch({ annotations: this.state.annotations.map((item) => byId.get(item.id) ?? item) });
    await Promise.all(updates.map((item) => saveAnnotation(item).catch(() => undefined)));

    this.painter.setAnnotations(this.state.annotations);
    this.painter.refresh(true);
  }

  // ---------------------------------------------------------------- 数据管理

  openData(): void {
    this.patch({
      dataOpen: true,
      exportOpen: false,
      newChatOpen: false,
      settingsOpen: false,
      toolbar: null,
    });
    void this.refreshDataList();
  }

  closeData(): void {
    if (this.state.dataOpen) this.patch({ dataOpen: false });
  }

  openBackup(): void {
    this.patch({
      backupOpen: true,
      exportOpen: false,
      newChatOpen: false,
      settingsOpen: false,
      dataOpen: false,
      toolbar: null,
    });
    // 弹窗里要展示当前站点的会话/摘要/缓存总数：打开时同步刷新一次
    void this.refreshDataList();
  }

  closeBackup(): void {
    if (this.state.backupOpen) this.patch({ backupOpen: false });
  }

  /** 采集当前站点数据并组装备份文件（不落库、不下载） */
  async createBackup(options: BackupOptions): Promise<BackupFile> {
    return collectBackup({
      platform: this.adapter.id,
      platformName: this.state.platformName,
      options,
    });
  }

  /**
   * 恢复备份后重新读取当前会话，刷新面板卡片、网页高亮、角标与数据列表。
   * 设置不在这里热应用：由弹窗提示用户刷新页面。
   */
  async restoreFromBackup(backup: BackupFile, options: RestoreOptions): Promise<RestoreReport> {
    const report = await restoreBackup(backup, options);
    const conversationId = this.state.conversationId;
    const [annotations, messages] = await Promise.all([
      loadAnnotations(conversationId),
      loadMessages(conversationId),
    ]);
    this.patch({ annotations, messages });
    this.painter.setAnnotations(annotations);
    this.painter.refresh(true);
    this.updateBadge();
    // 消息可能已被覆盖：清掉持久化快照，下次采集会重新写入
    this.persisted.clear();
    await this.refreshDataList();
    await this.refreshChain();
    return report;
  }

  /** 只列出会话与条数：内部走索引键遍历，不读取任何消息正文 */
  async refreshDataList(): Promise<void> {
    this.patch({ data: { ...this.state.data, loading: true, error: null } });
    try {
      const [rows, usage] = await Promise.all([
        listConversationSummaries(),
        storageUsage().catch(() => ({ usage: 0, quota: 0 })),
      ]);
      this.patch({
        data: { loading: false, error: null, rows, usage, loadedAt: Date.now() },
      });
    } catch (error) {
      this.patch({
        data: {
          ...this.state.data,
          loading: false,
          error: (error as Error).message || '读取本地数据失败',
        },
      });
    }
  }

  /** 撤销删除后重新读取当前会话的摘要，并同步面板、网页高亮与角标 */
  private async reloadCurrentAnnotations(): Promise<void> {
    const annotations = await loadAnnotations(this.state.conversationId);
    this.patch({ annotations });
    this.painter.setAnnotations(annotations);
    this.painter.refresh(true);
    this.updateBadge();
  }

  /** 撤销删除后重新读取当前会话的消息缓存；清掉持久化快照，让下次采集能重新写回 */
  private async reloadCurrentMessages(): Promise<void> {
    const messages = await loadMessages(this.state.conversationId);
    this.persisted.clear();
    this.patch({ messages, completeness: EMPTY_REPORT });
  }

  /** 删除单条摘要 */
  async deleteSummary(conversationId: string, annotationId: string): Promise<boolean> {
    // 删除前留一份快照：数据管理与面板共用同一个撤销入口
    const snapshot = await loadAnnotation(annotationId);
    try {
      await deleteAnnotationRow(annotationId);
      await touchConversationUpdatedAt(conversationId);
    } catch (error) {
      this.showToast(`删除失败：${(error as Error).message}`, 'error');
      await this.refreshDataList();
      return false;
    }
    if (conversationId === this.state.conversationId) {
      this.patch({ annotations: this.state.annotations.filter((item) => item.id !== annotationId) });
      this.painter.setAnnotations(this.state.annotations);
      this.painter.refresh(true);
      this.updateBadge();
    }
    await this.refreshDataList();
    if (snapshot) {
      this.registerUndo('已删除 1 条摘要', async () => {
        await saveAnnotation(snapshot);
        await touchConversationUpdatedAt(conversationId);
        if (conversationId === this.state.conversationId) await this.reloadCurrentAnnotations();
        await this.refreshDataList();
      });
    }
    return true;
  }

  /** 删除某会话的全部摘要，保留消息缓存 */
  async deleteConversationSummaries(conversationId: string): Promise<boolean> {
    // 删除前快照全部摘要，供撤销时批量写回
    const snapshot = await loadAnnotations(conversationId);
    try {
      await deleteConversationAnnotations(conversationId);
      await touchConversationUpdatedAt(conversationId);
    } catch (error) {
      this.showToast(`删除失败：${(error as Error).message}`, 'error');
      await this.refreshDataList();
      return false;
    }
    if (conversationId === this.state.conversationId) {
      this.patch({ annotations: [] });
      this.painter.setAnnotations([]);
      this.painter.refresh(true);
      this.updateBadge();
    }
    await this.refreshDataList();
    this.registerUndo('已删除该会话的全部摘要', async () => {
      await Promise.all(snapshot.map((item) => saveAnnotation(item)));
      await touchConversationUpdatedAt(conversationId);
      if (conversationId === this.state.conversationId) await this.reloadCurrentAnnotations();
      await this.refreshDataList();
    });
    return true;
  }

  /** 删除某会话的消息缓存，保留摘要 */
  async deleteConversationMessages(conversationId: string): Promise<boolean> {
    // 删除前快照消息缓存，供撤销时写回
    const snapshot = await loadMessages(conversationId);
    try {
      await deleteConversationMessagesRow(conversationId);
    } catch (error) {
      this.showToast(`删除失败：${(error as Error).message}`, 'error');
      await this.refreshDataList();
      return false;
    }
    if (conversationId === this.state.conversationId) {
      // 不清 persisted 的话，下次采集会判定「消息未变化」而永远不再写回
      this.persisted.clear();
      this.patch({ messages: [], completeness: EMPTY_REPORT });
      // 刻意不主动采集：否则会立刻把刚删掉的缓存写回来
    }
    await this.refreshDataList();
    this.registerUndo('已删除该会话的消息缓存', async () => {
      await saveMessages(snapshot);
      this.persisted.clear();
      if (conversationId === this.state.conversationId) await this.reloadCurrentMessages();
      await this.refreshDataList();
    });
    return true;
  }

  /** 删除整条会话：摘要 + 消息 + 会话记录 + 接续链中该会话的快照 */
  async deleteConversationData(conversationId: string): Promise<boolean> {
    const current = conversationId === this.state.conversationId;
    // 删除前保存整条会话与平台接续链的快照，供撤销时还原
    const [conversation, annotations, messages, chainSnapshot] = await Promise.all([
      loadConversation(conversationId),
      loadAnnotations(conversationId),
      loadMessages(conversationId),
      exportChainSlice(this.adapter.id),
    ]);
    try {
      await deleteConversationCascade(conversationId);
      await unbindChain(this.adapter.id, conversationId);
    } catch (error) {
      this.showToast(`删除失败：${(error as Error).message}`, 'error');
      await this.refreshDataList();
      return false;
    }

    const removal = await deleteChainNodesForConversation(this.adapter.id, conversationId);
    if (!removal.saved) {
      this.showToast('本地数据已删除，但接续链清理失败，可稍后重试', 'warn');
    }

    if (current) {
      this.resetConversationState(conversationId);
    } else {
      // 当前对话的链可能引用了被删会话的快照，重算一次
      void this.refreshChain();
    }
    await this.refreshDataList();
    this.registerUndo('已删除整条会话', async () => {
      if (conversation) await upsertConversation(conversation);
      await Promise.all(annotations.map((item) => saveAnnotation(item)));
      await saveMessages(messages);
      await restoreChainSlice(this.adapter.id, chainSnapshot);
      if (conversationId === this.state.conversationId) {
        await this.reloadCurrentAnnotations();
        await this.reloadCurrentMessages();
      }
      await this.refreshDataList();
      await this.refreshChain();
    });
    return true;
  }

  /** 当前会话被清空后的内存态复位，供「清除当前对话」与数据管理共用 */
  private resetConversationState(conversationId: string): void {
    this.persisted.clear();
    resetHarvestCache();
    this.backfillAttempts.delete(conversationId);
    // 会话已被清空 / 删除，旧撤销快照不再有效
    this.pendingUndo = null;
    this.patch({ annotations: [], messages: [], completeness: EMPTY_REPORT, chain: null });
    this.painter.setAnnotations([]);
    this.painter.refresh(true);
    this.updateBadge();
  }

  async clearConversation(): Promise<void> {
    const conversationId = this.state.conversationId;
    await deleteConversationCascade(conversationId);
    await unbindChain(this.adapter.id, conversationId);
    await deleteChainNodesForConversation(this.adapter.id, conversationId);
    this.resetConversationState(conversationId);
    this.showToast('已清除当前对话的摘要与消息缓存');
  }

  async clearAll(): Promise<void> {
    await clearAllData();
    await clearChainState();
    this.persisted.clear();
    this.backfillAttempts.clear();
    this.pendingUndo = null;
    this.patch({ annotations: [], messages: [], completeness: EMPTY_REPORT, chain: null, data: EMPTY_DATA });
    this.painter.setAnnotations([]);
    this.painter.refresh(true);
    this.updateBadge();
    this.showToast('已清除全部本地数据');
  }

  updateBadge(): void {
    try {
      const count = this.state.annotations.length;
      void chrome.runtime?.sendMessage({ type: 'aidn:badge', count });
    } catch {
      // 扩展被重新加载后 content script 上下文会失效，忽略即可
    }
  }
}
