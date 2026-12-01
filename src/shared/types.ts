/** 用户对某段 AI 内容的真实态度。只有 accept 才算「已确认的决策」。 */
export type Attitude = 'accept' | 'ok' | 'discuss' | 'reject';

export type Role = 'user' | 'assistant' | 'system';

/** 网页原文标记的显示形式（全局统一，二者互斥） */
export type HighlightMode = 'background' | 'underline' | 'off';

/**
 * 可重锚定的文本锚点。
 * start/end 是相对「消息正文根节点」的原始文本索引偏移（与 buildTextIndex 完全一致）。
 */
export interface TextAnchor {
  messageId: string;
  start: number;
  end: number;
  /** 原始切片，用于重锚校验；与展示用的 quote 可能不同（quote 经过归一化） */
  text: string;
  /** 前后各 32 字符，用于文本变化后的二次定位 */
  prefix: string;
  suffix: string;
}

export interface Conversation {
  /** 稳定会话 ID：优先取 URL 中的会话 UUID */
  id: string;
  platform: string;
  title: string;
  url: string;
  createdAt: number;
  updatedAt: number;
}

export interface ChatMessage {
  /** `${conversationId}|${messageId}` 作为 IndexedDB 主键 */
  key: string;
  id: string;
  conversationId: string;
  platform: string;
  role: Role;
  /** 平台给出的顺序号（ChatGPT 为 turn unit 的序号），-1 表示未知 */
  index: number;
  /** DOM 出现顺序，作为排序兜底 */
  order: number;
  /** 已转换为 Markdown 的消息正文 */
  markdown: string;
  /** 尚未生成完成 */
  streaming: boolean;
  /** 消息内的图片/视频/附件/交互组件数量 */
  attachments: number;
  /** 媒体指纹：同长度 URL 换图也能让缓存与落库失效（旧数据可能缺失） */
  mediaSignature?: string;
  updatedAt: number;
}

export interface AttitudeChange {
  from: Attitude;
  to: Attitude;
  at: number;
}

export interface Annotation {
  id: string;
  conversationId: string;
  platform: string;
  /** 所属 AI 回复的稳定消息 ID */
  messageId: string;
  /** 消息在会话中的平台序号（用于排序与追溯） */
  messageIndex: number;
  /** 原始引文（纯文本）：禁止修改 */
  quote: string;
  /** 引文的 Markdown 版本，用于面板渲染；旧数据可能缺失 */
  quoteMarkdown?: string;
  /** 原文锚点，用于在网页上绘制标记；旧数据可能缺失 */
  anchor?: TextAnchor;
  attitude: Attitude;
  /** 用户备注，可为 Markdown */
  note: string;
  /** 整理后表述：与原引文分开存储，可选 */
  refined: string;
  sourceUrl: string;
  createdAt: number;
  updatedAt: number;
  /** 当前是否有效（默认 true，删除即物理删除；保留字段便于未来软删除） */
  active: boolean;
  history: AttitudeChange[];
}

/** 接续链一段的计数快照：新节点不再保存完整消息与批注，只留计数 */
export interface ContinuationStats {
  messages: number;
  annotations: number;
  user: number;
  assistant: number;
}

/**
 * 接续链的一段：某次导出时对「一段对话」的快照。
 *
 * 只保存该段自己的内容（不含更早的段），导出时按段顺序拼装，
 * 避免链路越长文件里重复内容越多。
 *
 * 新节点把「该轮生成的 Markdown 原文」存在 `exportedMarkdown` 里，
 * 后续导出直接把各段原文按时间拼接；`messages` / `annotations` 只作为
 * 旧数据兼容字段，在已有原文时允许为空数组。
 */
export interface ContinuationHop {
  conversation: Conversation;
  messages: ChatMessage[];
  annotations: Annotation[];
  capturedAt: number;
  /** 段体积超限时省略聊天正文，仅保留批注与计数 */
  omitted?: boolean;
  /** 该轮导出生成的 Markdown 原文（只含本轮，不含更早继承内容） */
  exportedMarkdown?: string;
  /** 该轮使用的导出模式 */
  mode?: ExportMode;
  /** 该轮的消息/批注计数；messages、annotations 为空时用它展示统计 */
  stats?: ContinuationStats;
}

/** 当前会话绑定的接续链（resolveChain 的结果进入面板状态） */
export interface ExportChain {
  /** 本次导出应挂到哪个父节点上 */
  nodeId: string;
  /** 用户是否启用继承（断开后保留节点，可恢复） */
  enabled: boolean;
  /** 更早的对话，按时间从早到晚 */
  hops: ContinuationHop[];
  /** 绑定来源：bind = 挂载时自动记录；attachment = 按文件名兜底识别 */
  source: 'bind' | 'attachment';
  /** 链路中的节点已被清理（只拿到部分前缀） */
  truncated?: boolean;
  /** attachment 来源时命中的那段对话标题 */
  matchedTitle?: string;
}

export type ExportMode = 'summary' | 'user' | 'full';

export interface ExportOptions {
  mode: ExportMode;
  includeNotes: boolean;
  includeMessageIndex: boolean;
  includeTime: boolean;
  includeUrl: boolean;
  includeRefined: boolean;
  includePrompt: boolean;
}

/** 面板主题偏好：auto 跟随网页，其余为手动覆盖 */
export type ThemePreference = 'auto' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

/** 快捷键修饰键预设 */
export type ShortcutPreset = 'alt' | 'ctrl-alt';

/** toast 上的动作按钮（如「撤销」） */
export interface ToastAction {
  label: string;
  run: () => void;
}

export interface Settings {
  promptTemplate: string;
  exportOptions: ExportOptions;
  panelWidth: number;
  panelOpen: boolean;
  /** 网页原文标记形式 */
  highlightMode: HighlightMode;
  /** 摘要片段高度：null = 动态（内容多高就多高），数字 = 固定像素高度 */
  quoteHeight: number | null;
  /** 面板主题 */
  theme: ThemePreference;
  /** 面板打开时是否把网页主内容向左挤（默认开启 = 分栏；关闭 = 覆盖） */
  squeezePage: boolean;
  /** 打开导出弹窗时是否沿用上一次导出的模式与勾选项 */
  rememberExportOptions: boolean;
  /** 删除后是否提供撤销（清除全部仍不可撤销） */
  undoDelete: boolean;
  /** 撤销窗口时长，仅允许 5000 / 10000 / 30000 */
  undoWindowMs: number;
  /** 是否启用页面内快捷键 */
  shortcutsEnabled: boolean;
  /** 快捷键修饰键预设 */
  shortcutPreset: ShortcutPreset;
  /**
   * 用户是否亲手改过 squeezePage。仅用于升级迁移：
   * 旧数据里 false 既可能是默认值，也可能是显式关闭，没有这个标记无法区分。
   */
  squeezePageCustomized: boolean;
}

export type SortMode = 'message' | 'time-desc' | 'time-asc' | 'attitude';

export interface CompletenessReport {
  complete: boolean;
  /** 面向用户的说明 */
  reasons: string[];
  messageCount: number;
  userCount: number;
  assistantCount: number;
  /** 合并 DOM 与本地缓存后的最早/最晚序号 */
  minIndex: number | null;
  maxIndex: number | null;
  /** DOM 中最早的消息序号（用于判断顶部是否缺失） */
  domMinIndex: number | null;
  /** 是否已滚动到对话顶部 */
  atTop: boolean;
  /** 疑似中间缺号 */
  indexGap: boolean;
  /** 是否基于消息序号校验（false 表示只能按滚动位置/首条角色推断） */
  indexed: boolean;
  /** 有尚未生成完成的消息 */
  streaming: boolean;
  /** 有多少条来自本地缓存（当前 DOM 中已不可见） */
  fromCache: number;
  /** 检测到缺少多少条（基于序号缺口推算，0 表示未发现） */
  missing: number;
}

export interface HarvestedMessage {
  id: string;
  role: Role;
  index: number;
  order: number;
  markdown: string;
  streaming: boolean;
  attachments: number;
  mediaSignature?: string;
  element: HTMLElement;
}

export interface CapturedSelection {
  quote: string;
  /** 选区的 Markdown 版本（可能为空） */
  quoteMarkdown?: string;
  /** 选区在消息正文中的偏移锚点 */
  anchor?: TextAnchor;
  messageId: string | null;
  messageIndex: number;
  role: Role | null;
  rect: { left: number; top: number; bottom: number; width: number; height: number };
  createdAt: number;
}

/** 「新对话」待挂载的文件载荷（同标签页接力用） */
export interface PendingUpload {
  filename: string;
  content: string;
  createdAt: number;
  /** 发起挂载的源会话，用于拒绝"仍停留在旧会话"的情况 */
  fromConversationId: string;
  /** 已经尝试挂载的次数 */
  attempts: number;
  lastError?: string;
  /** 本次挂载承载的接续链节点；挂载成功后由新对话页写入绑定 */
  lineageId?: string;
}

export type AttachStage =
  | 'idle'
  | 'preparing'
  | 'waiting'
  | 'attaching'
  | 'success'
  | 'failed';

/** 面板内「挂载失败」提示 */
export interface AttachNotice {
  filename: string;
  reason: string;
  retryable: boolean;
  attempts: number;
}
