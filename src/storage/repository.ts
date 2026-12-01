import { DEFAULT_EXPORT_OPTIONS, DEFAULT_SETTINGS } from '../shared/constants';
import { DEFAULT_PROMPT_TEMPLATE } from '../shared/prompt';
import type { Annotation, ChatMessage, Conversation, Settings } from '../shared/types';
import {
  idbClear,
  idbDelete,
  idbDeleteMany,
  idbGet,
  idbGetAll,
  idbGetAllByIndex,
  idbGetAllKeysByIndex,
  idbPut,
  idbPutAll,
  idbTallyByIndex,
} from './db';

const SETTINGS_KEY = 'app';

export async function loadSettings(): Promise<Settings> {
  const stored = await idbGet<{ key: string; value: Partial<Settings> }>('settings', SETTINGS_KEY);
  const value = stored?.value ?? {};
  // 旧数据可能没有 theme（或被写成 undefined），必须显式归一化，否则会覆盖默认值
  const theme = value.theme === 'light' || value.theme === 'dark' ? value.theme : 'auto';
  // 升级迁移：旧版没有 squeezePageCustomized，无法区分「没选过」与「选过又关掉」。
  // 因此只有用户亲手改过才沿用存量值，否则跟随当前默认（本版起默认为分栏）。
  const squeezePage =
    value.squeezePageCustomized === true ? value.squeezePage === true : DEFAULT_SETTINGS.squeezePage;
  // 撤销窗口只接受 5 / 10 / 30 秒，其余（含旧数据的缺失值）回落 10 秒
  const undoWindowMs =
    value.undoWindowMs === 5000 || value.undoWindowMs === 10000 || value.undoWindowMs === 30000
      ? value.undoWindowMs
      : DEFAULT_SETTINGS.undoWindowMs;
  return {
    ...DEFAULT_SETTINGS,
    ...value,
    theme,
    squeezePage,
    squeezePageCustomized: value.squeezePageCustomized === true,
    rememberExportOptions: value.rememberExportOptions === true,
    undoDelete: value.undoDelete !== false,
    undoWindowMs,
    shortcutsEnabled: value.shortcutsEnabled !== false,
    shortcutPreset: value.shortcutPreset === 'ctrl-alt' ? 'ctrl-alt' : 'alt',
    exportOptions: { ...DEFAULT_EXPORT_OPTIONS, ...(value.exportOptions ?? {}) },
    promptTemplate: value.promptTemplate?.trim() ? value.promptTemplate : DEFAULT_PROMPT_TEMPLATE,
  };
}

export async function saveSettings(settings: Settings): Promise<void> {
  await idbPut('settings', { key: SETTINGS_KEY, value: settings });
}

export async function upsertConversation(conversation: Conversation): Promise<void> {
  await idbPut('conversations', conversation);
}

export async function listConversations(): Promise<Conversation[]> {
  const list = await idbGetAll<Conversation>('conversations');
  return list.sort((a, b) => b.updatedAt - a.updatedAt);
}

/** 读取单条会话记录（备份 / 撤销用） */
export async function loadConversation(id: string): Promise<Conversation | undefined> {
  return idbGet<Conversation>('conversations', id);
}

/** 读取全部会话记录（备份用，不排序） */
export async function loadAllConversations(): Promise<Conversation[]> {
  return idbGetAll<Conversation>('conversations');
}

export async function saveMessages(messages: ChatMessage[]): Promise<void> {
  await idbPutAll('messages', messages);
}

export async function loadMessages(conversationId: string): Promise<ChatMessage[]> {
  const list = await idbGetAllByIndex<ChatMessage>('messages', 'conversationId', conversationId);
  return list.sort((a, b) => {
    if (a.index >= 0 && b.index >= 0 && a.index !== b.index) return a.index - b.index;
    return a.order - b.order;
  });
}

/** 读取全部消息缓存（备份用；消息正文较大，仅在备份时调用） */
export async function loadAllMessages(): Promise<ChatMessage[]> {
  return idbGetAll<ChatMessage>('messages');
}

export async function saveAnnotation(annotation: Annotation): Promise<void> {
  await idbPut('annotations', annotation);
}

export async function loadAnnotations(conversationId: string): Promise<Annotation[]> {
  const list = await idbGetAllByIndex<Annotation>('annotations', 'conversationId', conversationId);
  return list.sort((a, b) => a.createdAt - b.createdAt);
}

/** 读取单条摘要（备份 / 撤销用） */
export async function loadAnnotation(id: string): Promise<Annotation | undefined> {
  return idbGet<Annotation>('annotations', id);
}

/** 读取全部摘要（备份用，不排序） */
export async function loadAllAnnotations(): Promise<Annotation[]> {
  return idbGetAll<Annotation>('annotations');
}

export async function deleteAnnotation(id: string): Promise<void> {
  await idbDelete('annotations', id);
}

/**
 * 数据管理列表用的会话摘要行。
 * `updatedAt` 为 null 表示只有消息缓存、没有 conversations 记录（从未标注过）。
 */
export interface ConversationSummary {
  id: string;
  title: string;
  /** 会话 URL，用于「打开对话」；仅缓存行没有记录时为 null */
  url: string | null;
  updatedAt: number | null;
  annotationCount: number;
  messageCount: number;
  /** false = 只缓存过消息、从未标注，conversations 表里没有这一行 */
  hasRecord: boolean;
}

/**
 * 列出本机（当前站点）全部会话及其计数。
 *
 * 性能约束：只做「索引键遍历」，不读取任何 message 正文。
 * messages 里是整条 AI 回复的 markdown，用 getAll 统计会把整个库读进内存。
 */
export async function listConversationSummaries(): Promise<ConversationSummary[]> {
  const [records, annotationCounts, messageCounts] = await Promise.all([
    idbGetAll<Conversation>('conversations'),
    idbTallyByIndex('annotations', 'conversationId'),
    idbTallyByIndex('messages', 'conversationId'),
  ]);

  const rows = new Map<string, ConversationSummary>();
  for (const record of records) {
    if (!record?.id) continue;
    rows.set(record.id, {
      id: record.id,
      title: record.title ?? '',
      url: record.url?.trim() || null,
      updatedAt: typeof record.updatedAt === 'number' ? record.updatedAt : null,
      annotationCount: 0,
      messageCount: 0,
      hasRecord: true,
    });
  }

  const ensure = (id: string): ConversationSummary => {
    const existing = rows.get(id);
    if (existing) return existing;
    const created: ConversationSummary = {
      id,
      title: '',
      url: null,
      updatedAt: null,
      annotationCount: 0,
      messageCount: 0,
      hasRecord: false,
    };
    rows.set(id, created);
    return created;
  };

  for (const [id, count] of annotationCounts) if (id) ensure(id).annotationCount = count;
  for (const [id, count] of messageCounts) if (id) ensure(id).messageCount = count;

  return [...rows.values()].sort((a, b) => {
    const at = a.updatedAt ?? -1;
    const bt = b.updatedAt ?? -1;
    if (at !== bt) return bt - at;
    return a.id.localeCompare(b.id);
  });
}

/** 删除某会话的全部摘要，返回删除条数 */
export async function deleteConversationAnnotations(conversationId: string): Promise<number> {
  const keys = await idbGetAllKeysByIndex('annotations', 'conversationId', conversationId);
  await idbDeleteMany('annotations', keys);
  return keys.length;
}

/** 删除某会话的消息缓存，返回删除条数 */
export async function deleteConversationMessages(conversationId: string): Promise<number> {
  const keys = await idbGetAllKeysByIndex('messages', 'conversationId', conversationId);
  await idbDeleteMany('messages', keys);
  return keys.length;
}

/** 级联删除：摘要 + 消息缓存 + 会话记录（三个 store 各自原子，整体靠幂等兜底） */
export async function deleteConversationCascade(
  conversationId: string,
): Promise<{ annotations: number; messages: number }> {
  const annotations = await deleteConversationAnnotations(conversationId);
  const messages = await deleteConversationMessages(conversationId);
  await idbDelete('conversations', conversationId);
  return { annotations, messages };
}

/** 只更新会话的最后活动时间；记录不存在时跳过（仅缓存会话没有记录） */
export async function touchConversationUpdatedAt(
  conversationId: string,
  now = Date.now(),
): Promise<void> {
  const record = await idbGet<Conversation>('conversations', conversationId);
  if (!record) return;
  await idbPut('conversations', { ...record, updatedAt: now });
}

/**
 * 采集到消息时补写会话记录：让「只浏览过、从未标注」的会话也有标题，
 * 否则数据管理列表只能显示「未命名会话」。
 * 保留已有记录的 createdAt，不重复覆盖。
 */
export async function ensureConversationRecord(input: {
  id: string;
  platform: string;
  title: string;
  url: string;
  now?: number;
}): Promise<void> {
  if (!input.id) return;
  const existing = await idbGet<Conversation>('conversations', input.id);
  const now = input.now ?? Date.now();
  if (existing && existing.title === input.title && existing.url === input.url) {
    // 标题没变就不重复写，减少每次打开会话时的写入
    return;
  }
  await idbPut('conversations', {
    id: input.id,
    platform: input.platform,
    title: input.title,
    url: input.url,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  });
}

export async function deleteConversation(conversationId: string): Promise<void> {
  await deleteConversationCascade(conversationId);
}

export async function clearAllData(): Promise<void> {
  await idbClear('annotations');
  await idbClear('messages');
  await idbClear('conversations');
}

/**
 * 新会话尚未拿到 URL 中的会话 ID 时使用临时 ID；拿到真实 ID 后迁移数据，
 * 保证切换会话后标注不会丢失或串台。
 */
export async function migrateConversationId(oldId: string, newId: string): Promise<void> {
  if (!oldId || oldId === newId) return;

  const annotations = await loadAnnotations(oldId);
  if (annotations.length) {
    // 标注以 id 为主键，直接覆盖写入即可，不能按 id 删除（会误删新记录）
    const migrated = annotations.map((a) => ({ ...a, conversationId: newId }));
    await idbPutAll('annotations', migrated);
  }

  const messages = await loadMessages(oldId);
  if (messages.length) {
    const migrated = messages.map((m) => ({
      ...m,
      conversationId: newId,
      key: `${newId}|${m.id}`,
    }));
    await idbPutAll('messages', migrated);
    await idbDeleteMany(
      'messages',
      messages.map((m) => m.key),
    );
  }

  const conversation = await idbGet<Conversation>('conversations', oldId);
  if (conversation) {
    await idbDelete('conversations', oldId);
    await idbPut('conversations', { ...conversation, id: newId });
  }
}

export async function storageUsage(): Promise<{ usage: number; quota: number }> {
  if (navigator.storage?.estimate) {
    const { usage = 0, quota = 0 } = await navigator.storage.estimate();
    return { usage, quota };
  }
  return { usage: 0, quota: 0 };
}
