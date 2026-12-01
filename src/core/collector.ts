import type { MessageUnit, PlatformAdapter } from '../adapters/types';
import type { ChatMessage, CompletenessReport, HarvestedMessage, Role } from '../shared/types';
import { domToMarkdown, finalizeMarkdown } from './dom-to-markdown';
import { collectMedia, mediaAppendixLine, mediaFingerprint, type MediaInfo } from './media';
import { elementToPlainText } from './text';

interface CacheEntry {
  signature: string;
  markdown: string;
}

/** 会话级 Markdown 缓存，避免重复转换长对话（流式输出时签名变化会自动失效） */
const markdownCache = new Map<string, CacheEntry>();

export function resetHarvestCache(): void {
  markdownCache.clear();
}

function signature(el: Element, media: MediaInfo[]): string {
  const text = el.textContent ?? '';
  return `${text.length}:${text.slice(-32)}:${mediaFingerprint(media)}`;
}

const MEDIA_ORDER: Record<MediaInfo['kind'], number> = {
  image: 0,
  video: 1,
  audio: 2,
  file: 3,
  widget: 4,
  canvas: 5,
};

/** 正文之外的媒体统一收进附录，避免图片卡/组件/附件条静默消失 */
export function appendMediaAppendix(body: string, media: MediaInfo[]): string {
  if (!media.length) return body;
  const lines = [...media]
    .sort((a, b) => MEDIA_ORDER[a.kind] - MEDIA_ORDER[b.kind])
    .map(mediaAppendixLine);
  if (!lines.length) return body;
  return finalizeMarkdown(`${body}\n\n**媒体与附件**\n\n${lines.join('\n')}`);
}

export function unitMarkdown(
  adapter: PlatformAdapter,
  unit: ReturnType<PlatformAdapter['getMessageUnits']>[number],
  media: MediaInfo[] = collectMedia(unit.element),
): string {
  const sig = signature(unit.contentElement, media);
  const key = `${adapter.id}:${unit.id}`;
  const cached = markdownCache.get(key);
  if (cached && cached.signature === sig) return cached.markdown;

  const body =
    unit.role === 'assistant' ? domToMarkdown(unit.contentElement) : elementToPlainText(unit.contentElement);

  // assistant 的正文根内媒体已由 converter 输出；user 走纯文本，正文内媒体也必须进附录
  const outside = media.filter((item) => {
    if (unit.role === 'assistant' && unit.contentElement.contains(item.node)) return false;
    if (item.url && body.includes(item.url)) return false;
    return true;
  });

  const markdown = appendMediaAppendix(body, outside);
  markdownCache.set(key, { signature: sig, markdown });
  return markdown;
}

export interface HarvestResult {
  messages: HarvestedMessage[];
  /** 同一次快照的消息单元，供高亮复用，避免重复查询 DOM */
  units: MessageUnit[];
  streaming: boolean;
}

export function harvest(adapter: PlatformAdapter, units: MessageUnit[] = adapter.getMessageUnits()): HarvestResult {
  const messages = units.map((unit) => {
    const media = collectMedia(unit.element);
    return {
      id: unit.id,
      role: unit.role,
      index: unit.index,
      order: unit.order,
      markdown: unitMarkdown(adapter, unit, media),
      streaming: unit.streaming,
      attachments: media.length,
      mediaSignature: mediaFingerprint(media),
      element: unit.element,
    };
  });
  // 逐条状态之外，再用适配层的整体判断兜住"最后一条正在生成"的情况
  return { messages, units, streaming: adapter.isBusy() || messages.some((m) => m.streaming) };
}

/**
 * 只返回需要落库的消息：流式期间 markdown 会不断变长，
 * 全量 put（200 条 × 每 900ms）才是真正拖慢页面的地方。
 */
export function diffForPersist(prev: Map<string, string>, fresh: ChatMessage[]): ChatMessage[] {
  const changed: ChatMessage[] = [];
  for (const message of fresh) {
    const signature = `${message.markdown.length}|${message.streaming ? 1 : 0}|${message.attachments}|${message.mediaSignature ?? ''}`;
    if (prev.get(message.key) === signature) continue;
    prev.set(message.key, signature);
    changed.push(message);
  }
  return changed;
}

export function harvestedToChatMessage(
  harvested: HarvestedMessage,
  conversationId: string,
  platform: string,
): ChatMessage {
  return {
    key: `${conversationId}|${harvested.id}`,
    id: harvested.id,
    conversationId,
    platform,
    role: harvested.role,
    index: harvested.index,
    order: harvested.order,
    markdown: harvested.markdown,
    streaming: harvested.streaming,
    attachments: harvested.attachments,
    mediaSignature: harvested.mediaSignature,
    updatedAt: Date.now(),
  };
}

export function sortMessages(messages: ChatMessage[]): ChatMessage[] {
  return [...messages].sort((a, b) => {
    if (a.index >= 0 && b.index >= 0 && a.index !== b.index) return a.index - b.index;
    if (a.index >= 0 && b.index < 0) return -1;
    if (a.index < 0 && b.index >= 0) return 1;
    return a.order - b.order;
  });
}

/** 合并「本地缓存」与「当前 DOM」：DOM 版本更新，优先保留 */
export function mergeMessages(cached: ChatMessage[], fresh: ChatMessage[]): { merged: ChatMessage[]; fromCache: number } {
  const map = new Map(cached.map((m) => [m.id, m]));
  const freshIds = new Set(fresh.map((m) => m.id));
  for (const message of fresh) map.set(message.id, message);
  let fromCache = 0;
  for (const id of map.keys()) {
    if (!freshIds.has(id)) fromCache += 1;
  }
  return { merged: sortMessages([...map.values()]), fromCache };
}

/** 推断相邻消息序号的步长（ChatGPT 的 turn 序号并非严格 +1） */
export function inferStep(indices: number[]): number {
  if (indices.length < 2) return 1;
  const diffs = new Map<number, number>();
  for (let i = 1; i < indices.length; i += 1) {
    const diff = indices[i] - indices[i - 1];
    if (diff > 0) diffs.set(diff, (diffs.get(diff) ?? 0) + 1);
  }
  let step = 1;
  let best = 0;
  for (const [diff, count] of diffs) {
    // 并列时取较大的步长：宁可少报缺口，也不要误伤正常运行的长对话
    if (count > best || (count === best && diff > step)) {
      best = count;
      step = diff;
    }
  }
  return step || 1;
}

export interface CompletenessInput {
  domMessages: HarvestedMessage[];
  merged: ChatMessage[];
  fromCache: number;
  scrollEl: HTMLElement | null;
  streaming: boolean;
  /** 平台是否提供可靠的消息序号；false 时改用「是否到顶 + 首条角色」推断 */
  indexed?: boolean;
  /** 最早一条消息的角色，缺省取 merged[0] */
  firstRole?: Role | null;
}

export function assessCompleteness(input: CompletenessInput): CompletenessReport {
  const indexed = input.indexed !== false;
  const domIndices = input.domMessages
    .map((m) => m.index)
    .filter((i) => Number.isFinite(i) && i >= 0)
    .sort((a, b) => a - b);
  const mergedIndices = indexed
    ? input.merged
        .map((m) => m.index)
        .filter((i) => Number.isFinite(i) && i >= 0)
        .sort((a, b) => a - b)
    : [];

  const domMinIndex = domIndices.length ? domIndices[0] : null;
  const minIndex = mergedIndices.length ? mergedIndices[0] : null;
  const maxIndex = mergedIndices.length ? mergedIndices[mergedIndices.length - 1] : null;

  const step = inferStep(mergedIndices);
  let missing = 0;
  let indexGap = false;
  if (indexed) {
    for (let i = 1; i < mergedIndices.length; i += 1) {
      const diff = mergedIndices[i] - mergedIndices[i - 1];
      // 超过一个步长说明中间有消息没有进入 DOM / 缓存；超大跳跃一律视为缺口
      if (diff > step || diff > 4) {
        indexGap = true;
        missing += Math.max(1, Math.ceil((diff - step) / step));
      }
    }
    if (minIndex !== null && minIndex > 0) {
      missing += Math.round(minIndex / step);
    }
  }

  const scrollEl = input.scrollEl;
  const atTop = scrollEl ? scrollEl.scrollTop <= 8 : true;
  const firstRole = input.firstRole ?? input.merged[0]?.role ?? null;
  const firstIsUser = firstRole === 'user';

  const reasons: string[] = [];
  if (!input.merged.length) {
    reasons.push('尚未采集到任何聊天消息，请确认当前页面是已开始的对话。');
  }
  if (indexed) {
    if (minIndex !== null && minIndex > 0) {
      reasons.push(`对话开头还有更早的消息未加载（当前最早的消息序号为 #${minIndex}）。`);
    }
  } else if (input.merged.length) {
    if (!atTop) reasons.push('未能确认已滚动到对话开头，请先向上滚动到最顶部，或点击「补全」自动加载。');
    if (!firstIsUser) reasons.push('最早的一条消息不是用户提问，可能还有更早的上下文未加载。');
  }
  if (indexGap) {
    reasons.push('检测到消息序号不连续，中间可能有消息未被加载。');
  }
  if (input.streaming) {
    reasons.push('最后一条 AI 回复仍在生成中，导出内容可能不完整。');
  }
  if (input.fromCache > 0) {
    reasons.push(`其中 ${input.fromCache} 条消息来自本地缓存（当前页面已不可见）。`);
  }
  if (!indexed && input.merged.length) {
    reasons.push('当前页面结构未提供消息序号，完整性依据「是否已到对话开头」与首条消息角色判断。');
  }

  const startReached = indexed ? minIndex === 0 : atTop && firstIsUser;
  const complete = input.merged.length > 0 && startReached && !indexGap && !input.streaming;

  const userCount = input.merged.filter((m) => m.role === 'user').length;
  const assistantCount = input.merged.filter((m) => m.role === 'assistant').length;

  return {
    complete,
    reasons,
    messageCount: input.merged.length,
    userCount,
    assistantCount,
    minIndex,
    maxIndex,
    domMinIndex,
    atTop,
    indexGap,
    indexed,
    streaming: input.streaming,
    fromCache: input.fromCache,
    missing,
  };
}
