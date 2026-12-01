import type {
  Annotation,
  ChatMessage,
  ContinuationHop,
  ContinuationStats,
  Conversation,
} from '../shared/types';

/**
 * 接续链的纯逻辑（不依赖存储与 DOM），便于单测。
 */

export function hopFromConversation(
  conversation: Conversation,
  messages: ChatMessage[],
  annotations: Annotation[],
  now = Date.now(),
  extra: Partial<Pick<ContinuationHop, 'exportedMarkdown' | 'mode' | 'stats'>> = {},
): ContinuationHop {
  const hop: ContinuationHop = {
    conversation: { ...conversation },
    messages: messages.map((message) => ({ ...message })),
    annotations: annotations.map((annotation) => ({ ...annotation })),
    capturedAt: now,
  };
  // 只写真正提供的字段，避免在旧调用路径里留下 undefined 键
  if (typeof extra.exportedMarkdown === 'string') hop.exportedMarkdown = extra.exportedMarkdown;
  if (extra.mode) hop.mode = extra.mode;
  if (extra.stats) hop.stats = { ...extra.stats };
  return hop;
}

/**
 * 一段的计数：优先用节点上保存的 stats（新节点不再存完整 messages），
 * 旧节点则从 messages / annotations 现算，保证调用方拿到一致的四个数字。
 */
export function hopCounts(hop: ContinuationHop): ContinuationStats {
  if (hop.stats) return { ...hop.stats };
  const messages = hop.messages ?? [];
  const annotations = hop.annotations ?? [];
  return {
    messages: messages.length,
    annotations: annotations.length,
    user: messages.filter((message) => message.role === 'user').length,
    assistant: messages.filter((message) => message.role === 'assistant').length,
  };
}

/** 「对话 1」「对话 2（当前）」——导出文件与面板共用同一套称呼 */
export function hopLabel(index: number, total?: number, current = false): string {
  const base = `对话 ${index + 1}`;
  if (current) return `${base}（当前）`;
  if (typeof total === 'number' && total > 0 && index === total - 1) return `${base}（当前）`;
  return base;
}

/**
 * 取「第一条用户消息」的正文。
 * 挂载的 .md 会以 `[文件：<name>](url)` 的形式出现在这条消息里，
 * 因此用它做兜底的文件名匹配即可，不需要读附件本体。
 */
export function firstUserMarkdown(messages: ChatMessage[]): string {
  const first = messages.find((message) => message.role === 'user');
  return first?.markdown ?? '';
}
