import type { Role } from '../shared/types';

export interface MessageUnit {
  /** 稳定的消息 ID（平台提供），用于跨刷新关联标注 */
  id: string;
  role: Role;
  /** 平台顺序号；-1 表示无法获取 */
  index: number;
  /** DOM 顺序，排序兜底 */
  order: number;
  /** 消息外层容器（用于滚动定位） */
  element: HTMLElement;
  /** 正文根节点（用于转换为 Markdown） */
  contentElement: HTMLElement;
  streaming: boolean;
}

/**
 * 一次 composer（输入框）的完整引用。
 * 必须按「composer 身份容器」解析，不能用 document.querySelector 取第一个——
 * ChatGPT 在 SPA 切换期间会同时存在旧会话与草稿两个 composer。
 */
export interface ComposerRef {
  /**
   * 身份容器。ChatGPT 是 <form>；DeepSeek / Gemini / 豆包没有 form，
   * 用 composer 根节点（div）代替。语义不变：同一会话必须拿到同一个容器。
   */
  form: HTMLElement;
  editor: HTMLElement;
  placement: 'home' | 'thread' | 'unknown';
  /** 绑定的会话 ID（已去掉 chatgpt: 前缀）；null 表示页面结构未提供 */
  conversationId: string | null;
  /** 是否为新对话草稿位（local-chatgpt、placement=home 或新对话路由） */
  draft: boolean;
  visible: boolean;
}

/** 站点挂载结果；unverified 仅用于 drop 通道（已派发但观察不到附件） */
export type AttachOutcome = 'ok' | 'write-failed' | 'dispatch-failed' | 'unverified' | 'unsupported';

/** 挂载前的站点准备（豆包：云电脑 → 对话） */
export type AttachPrepare = 'ready' | 'switched' | 'failed';

export interface AttachIo {
  /** 目标 composer 内当前附件数（基线比较） */
  countChips(): number;
  /** 容器内是否已经出现该文件名 */
  hasFilename(name: string): boolean;
}

/**
 * 平台适配层：所有平台相关的选择器只能出现在这里，
 * 上层（选区、面板、采集、导出、新对话挂载）只依赖本接口。
 */
export interface PlatformAdapter {
  id: string;
  name: string;
  matches(url: string): boolean;
  getConversationId(): string;
  /** 为「新对话」分配一个全新的临时会话 ID（避免复用上一次草稿） */
  rotateConversationId(): string;
  getConversationTitle(): string;
  /** 当前会话的全部消息单元，已按顺序排序 */
  getMessageUnits(): MessageUnit[];
  /** 某个 DOM 节点所属的消息单元 */
  getUnitForNode(node: Node | null): MessageUnit | null;
  getScrollContainer(): HTMLElement | null;
  /** 当前活跃 composer 的编辑区（按 form 级身份择优） */
  getComposer(): HTMLElement | null;
  /** 当前页面上所有 composer（含隐藏的旧会话 composer） */
  getComposerRefs(): ComposerRef[];
  /** 当前活跃 composer：可见 + 会话归属择优，绝不取第一个 */
  getActiveComposer(): ComposerRef | null;
  /** 站点左上角的「新对话 / 新聊天」控件 */
  getNewChatControl(): HTMLElement | null;
  /** 指定 composer 内的文件上传 input（优先文本/文档类） */
  getUploadInput(ref: ComposerRef): HTMLInputElement | null;
  /** 指定 composer 里已挂载的附件数量（用于基线比较） */
  countAttachmentChips(ref: ComposerRef): number;
  /** 当前页面上所有轮次唯一键，用于判断旧线程是否卸载 */
  getTurnKeys(): string[];
  findMessageElement(messageId: string): HTMLElement | null;
  /** 页面上是否还有正在生成的回复 */
  isStreaming(): boolean;
  /** 轻量忙闲判断：不得遍历消息单元，用于启动稳定判定与轮询 */
  isBusy(): boolean;
  /** 当前 DOM 是否提供可靠的消息序号（决定完整性校验方式） */
  supportsMessageIndex(): boolean;

  // —— 以下均为可选：ChatGPT 不实现，走共享默认值，行为不变 ——
  /** 当前是否处于新对话草稿页；缺省 = location.pathname === '/' */
  isNewChatPage?(): boolean;
  /** 新对话的绝对 URL；缺省 = location.origin + '/' */
  newChatUrl?(): string;
  /** 挂载前准备（豆包云电脑 → 对话）；failed 时上层重试一次再降级下载 */
  prepareAttach?(ref: ComposerRef, io: AttachIo): Promise<AttachPrepare>;
  /** 站点自有挂载实现（Gemini drop / 豆包 portal input）；缺省走 getUploadInput + setUploadFiles */
  attachFile?(ref: ComposerRef, file: File, io: AttachIo): Promise<AttachOutcome>;
  /** drop 目标（Gemini 无 file input） */
  getUploadDropTarget?(ref: ComposerRef): Element | null;
  /** 面板分栏挤压目标；缺省 main（ChatGPT/Gemini/豆包），DeepSeek 返回内容列 */
  getSqueezeTarget?(): HTMLElement | null;
  /** 采集不到消息时的站点专属提示（Gemini 工作模式等） */
  getUnavailableReason?(): string | null;
}
