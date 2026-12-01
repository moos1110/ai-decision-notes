import { ATTITUDES, ATTITUDE_ORDER } from '../shared/constants';
import { DEFAULT_PROMPT_TEMPLATE } from '../shared/prompt';
import type {
  Annotation,
  Attitude,
  ChatMessage,
  ContinuationHop,
  Conversation,
  ExportMode,
  ExportOptions,
} from '../shared/types';
import { countByAttitude, formatDateOnly, formatDateTime, sanitizeFilename } from '../shared/utils';
import { hopCounts, hopLabel } from './continuation';

export interface ExportInput {
  conversation: Conversation;
  /** 已按时间顺序排好序的全部消息 */
  messages: ChatMessage[];
  annotations: Annotation[];
  options: ExportOptions;
  promptTemplate: string;
  /**
   * 接续链：更早的对话快照，按时间从早到晚。
   * 为空时输出与单对话完全一致（向后兼容）。
   */
  chain?: ContinuationHop[];
  now?: number;
}

/** 渲染期视图：一段对话。最后一段永远是当前对话。 */
interface ExportSegment {
  label: string;
  conversation: Conversation;
  messages: ChatMessage[];
  annotations: Annotation[];
  omitted?: boolean;
  current: boolean;
}

interface SegmentOrigin {
  index: number;
  label: string;
  /** 该批注所属 AI 回复在本段内的序号（1 基） */
  ordinal: number | null;
}

const CN_NUM = ['一', '二', '三', '四', '五', '六', '七', '八'];

function blockquote(text: string): string {
  return text
    .split('\n')
    .map((line) => (line.trim() ? `> ${line}` : '>'))
    .join('\n');
}

function attitudeCountsLine(counts: Record<Attitude, number>): string {
  return ATTITUDE_ORDER.map((key) => `${ATTITUDES[key].icon} ${ATTITUDES[key].label}：${counts[key]}`).join(' · ');
}

/** 第 N 条 AI 回复（1 基），找不到时返回 null */
export function assistantOrdinal(messages: ChatMessage[], messageId: string): number | null {
  const assistants = messages.filter((m) => m.role === 'assistant');
  const idx = assistants.findIndex((m) => m.id === messageId);
  return idx >= 0 ? idx + 1 : null;
}

function messageOrderMap(messages: ChatMessage[]): Map<string, number> {
  const map = new Map<string, number>();
  messages.forEach((message, i) => map.set(message.id, i));
  return map;
}

export function sortAnnotationsForExport(annotations: Annotation[], messages: ChatMessage[]): Annotation[] {
  const order = messageOrderMap(messages);
  return [...annotations].sort((a, b) => {
    const ao = order.get(a.messageId) ?? Number.MAX_SAFE_INTEGER;
    const bo = order.get(b.messageId) ?? Number.MAX_SAFE_INTEGER;
    if (ao !== bo) return ao - bo;
    if (a.messageIndex !== b.messageIndex) return a.messageIndex - b.messageIndex;
    return a.createdAt - b.createdAt;
  });
}

function buildSegments(input: ExportInput): ExportSegment[] {
  const hops = input.chain ?? [];
  const total = hops.length + 1;
  const segments: ExportSegment[] = hops.map((hop, index) => ({
    label: hopLabel(index, total),
    conversation: hop.conversation,
    messages: hop.messages,
    annotations: hop.annotations,
    omitted: hop.omitted,
    current: false,
  }));
  segments.push({
    label: hops.length ? hopLabel(hops.length, total, true) : '',
    conversation: input.conversation,
    messages: input.messages,
    annotations: input.annotations,
    current: true,
  });
  return segments;
}

/** 段序优先，段内沿用原有排序；同时记下每条批注的归属与段内 AI 序号 */
function orderAcrossSegments(segments: ExportSegment[]): {
  annotations: Annotation[];
  origin: Map<string, SegmentOrigin>;
} {
  const annotations: Annotation[] = [];
  const origin = new Map<string, SegmentOrigin>();
  segments.forEach((segment, index) => {
    const assistants = segment.messages.filter((message) => message.role === 'assistant');
    const ordinalOf = new Map(assistants.map((message, i) => [message.id, i + 1]));
    // 来源行只要段号，「（当前）」留给章节标题和接续链列表
    const label = (segment.label || hopLabel(index, segments.length)).replace(/（当前）$/, '');
    for (const annotation of sortAnnotationsForExport(segment.annotations, segment.messages)) {
      annotations.push(annotation);
      origin.set(annotation.id, {
        index,
        label,
        ordinal: ordinalOf.get(annotation.messageId) ?? null,
      });
    }
  });
  return { annotations, origin };
}

interface RenderContext {
  input: ExportInput;
  segments: ExportSegment[];
  annotations: Annotation[];
  origin: Map<string, SegmentOrigin>;
  counts: Record<Attitude, number>;
  chained: boolean;
  now: number;
}

function createContext(input: ExportInput): RenderContext {
  const segments = buildSegments(input);
  const { annotations, origin } = orderAcrossSegments(segments);
  return {
    input,
    segments,
    annotations,
    origin,
    counts: countByAttitude(annotations),
    chained: segments.length > 1,
    now: input.now ?? Date.now(),
  };
}

function renderRecord(
  ctx: RenderContext,
  annotation: Annotation,
  seq: number,
  headingLevel: number,
): string {
  const { options } = ctx.input;
  const meta = ATTITUDES[annotation.attitude];
  const lines: string[] = [];

  lines.push(`${'#'.repeat(headingLevel)} 记录 ${seq}`);
  lines.push('');
  lines.push(`**态度：** ${meta.icon} ${meta.label}`);
  lines.push('');
  lines.push('**原文：**');
  lines.push('');
  // 有 Markdown 版本时优先用它：表格/代码/图片/粗体不再退化成纯文本
  lines.push(blockquote(annotation.quoteMarkdown?.trim() || annotation.quote));

  if (options.includeNotes && annotation.note.trim()) {
    lines.push('');
    lines.push('**用户备注：**');
    lines.push('');
    lines.push(annotation.note.trim());
  }

  if (options.includeRefined && annotation.refined.trim()) {
    lines.push('');
    lines.push('**整理后表述：**');
    lines.push('');
    lines.push(annotation.refined.trim());
  }

  const trailing: string[] = [];
  if (options.includeMessageIndex) {
    const origin = ctx.origin.get(annotation.id);
    const ordinal =
      origin?.ordinal ??
      (origin ? assistantOrdinal(ctx.segments[origin.index]?.messages ?? [], annotation.messageId) : null);
    const ordinalText = ordinal ? `第 ${ordinal} 条 AI 回复` : 'AI 回复';
    const indexText = annotation.messageIndex >= 0 ? `（消息序号 #${annotation.messageIndex}）` : '';
    // 接续模式下补段标签，否则同一条记录说不清来自哪段对话
    const prefix = ctx.chained && origin ? `${origin.label} · ` : '';
    trailing.push(`**来源：** ${prefix}${ordinalText}${indexText}`);
  }
  if (options.includeTime) {
    trailing.push(`**记录时间：** ${formatDateTime(annotation.createdAt)}`);
  }

  if (trailing.length) {
    lines.push('');
    lines.push(trailing.join('  \n'));
  }

  lines.push('');
  return lines.join('\n');
}

function renderSummarySections(ctx: RenderContext, headingLevel: number): string {
  const heading = (text: string) => `${'#'.repeat(headingLevel)} ${text}`;
  const out: string[] = [];

  ATTITUDE_ORDER.forEach((attitude, i) => {
    const meta = ATTITUDES[attitude];
    const list = ctx.annotations.filter((a) => a.attitude === attitude);
    out.push(heading(`${CN_NUM[i]}、${meta.icon} ${meta.sectionTitle}`));
    out.push('');
    if (!list.length) {
      out.push('（无）');
      out.push('');
      return;
    }
    list.forEach((annotation, index) => {
      out.push(renderRecord(ctx, annotation, index + 1, headingLevel + 1));
    });
  });

  return out.join('\n').trimEnd();
}

/** 「对话 1「A」 → 对话 2「B」（当前）」：仅摘要模式只写这一行，不展开明细 */
function chainInline(ctx: RenderContext): string {
  return ctx.segments
    .map((segment) => {
      const title = segment.conversation.title.trim() || '未命名对话';
      return `${segment.label.replace(/（当前）$/, '')}「${title}」${segment.current ? '（当前）' : ''}`;
    })
    .join(' → ');
}

function metaLines(ctx: RenderContext, includeCounts = true): string[] {
  const { conversation, options } = ctx.input;
  const counts = ctx.counts;
  const lines: string[] = [];
  lines.push(`- 原始对话标题：${conversation.title}`);
  if (ctx.chained) lines.push(`- 接续链：${chainInline(ctx)}（共 ${ctx.segments.length} 段）`);
  if (options.includeUrl) lines.push(`- 原始对话链接：${conversation.url}`);
  lines.push(`- 导出时间：${formatDateTime(ctx.now)}`);
  lines.push(`- 标注总数：${ctx.annotations.length}`);
  if (includeCounts) {
    for (const key of ATTITUDE_ORDER) {
      lines.push(`- ${ATTITUDES[key].icon} ${ATTITUDES[key].label}：${counts[key]}`);
    }
  }
  return lines;
}

export function buildSummaryMarkdown(input: ExportInput): string {
  // 单轮构建：历史段统一由 buildMarkdown 的合成层拼接，这里不读取 chain
  const ctx = createContext({ ...input, chain: [] });

  const body: string[] = [];
  body.push('# AI 对话决策摘要');
  body.push('');
  body.push(...metaLines(ctx));
  body.push('');
  body.push('---');
  body.push('');
  body.push(renderSummarySections(ctx, 2));
  body.push('');

  return body.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

function renderTurn(
  turn: { user?: ChatMessage; assistants: ChatMessage[]; systems: ChatMessage[] },
  seq: number,
  headingLevel: number,
  turnWord = '轮',
): string {
  const lines: string[] = [];
  lines.push(`${'#'.repeat(headingLevel)} 第 ${seq} ${turnWord}`);
  lines.push('');

  if (turn.user) {
    lines.push('**用户：**');
    lines.push('');
    lines.push(turn.user.markdown.trim() || '（无文本内容）');
    if (turn.user.attachments > 0) {
      lines.push('');
      lines.push(`> （该消息包含 ${turn.user.attachments} 个图片/附件，已以链接或占位保留）`);
    }
    lines.push('');
  }

  for (const message of turn.assistants) {
    lines.push('**AI：**');
    lines.push('');
    lines.push(message.markdown.trim() || '（无文本内容）');
    if (message.attachments > 0) {
      lines.push('');
      lines.push(`> （该回复包含 ${message.attachments} 个图片/附件，已以链接或占位保留）`);
    }
    if (message.streaming) {
      lines.push('');
      lines.push('> （该回复在导出时仍在生成中，内容可能不完整）');
    }
    lines.push('');
  }

  for (const message of turn.systems) {
    lines.push('**系统：**');
    lines.push('');
    lines.push(message.markdown.trim());
    lines.push('');
  }

  return lines.join('\n');
}

interface ChatLogResult {
  text: string;
  /** 下一段继续使用的轮次序号 */
  nextSeq: number;
}

/** 渲染一段聊天记录；startSeq / headingLevel 让接续模式可以跨段连续编号 */
export function renderChatLog(
  messages: ChatMessage[],
  options: { startSeq?: number; headingLevel?: number; turnWord?: string } = {},
): ChatLogResult {
  const startSeq = options.startSeq ?? 1;
  const headingLevel = options.headingLevel ?? 3;
  const turnWord = options.turnWord ?? '轮';
  const turns: { user?: ChatMessage; assistants: ChatMessage[]; systems: ChatMessage[] }[] = [];
  for (const message of messages) {
    if (message.role === 'user') {
      turns.push({ user: message, assistants: [], systems: [] });
      continue;
    }
    if (!turns.length) turns.push({ assistants: [], systems: [] });
    const last = turns[turns.length - 1];
    if (message.role === 'assistant') last.assistants.push(message);
    else last.systems.push(message);
  }

  const text = turns
    .map((turn, i) => renderTurn(turn, startSeq + i, headingLevel, turnWord))
    .join('\n')
    .trimEnd();

  return { text, nextSeq: startSeq + turns.length };
}

export function buildFullMarkdown(input: ExportInput): string {
  // 单轮构建：历史段统一由 buildMarkdown 的合成层拼接，这里不读取 chain
  const ctx = createContext({ ...input, chain: [] });
  const { segments } = ctx;
  const prompt = (input.promptTemplate || DEFAULT_PROMPT_TEMPLATE).trim();

  let n = 0;
  const heading = (title: string) => {
    n += 1;
    return `## ${CN_NUM[n - 1]}、${title}`;
  };

  const out: string[] = [];
  out.push('# AI 对话完整上下文');
  out.push('');

  // 一、基本信息
  out.push(heading('基本信息'));
  out.push('');
  out.push(`- 对话名称：${input.conversation.title}`);
  if (ctx.chained) {
    out.push(`- 接续链（共 ${segments.length} 段）：`);
    segments.forEach((segment, index) => {
      const link = input.options.includeUrl ? ` — ${segment.conversation.url}` : '';
      out.push(
        `  ${index + 1}. ${segment.conversation.title}${segment.current ? '（当前）' : ''}${link} — ` +
          `${segment.messages.length} 条消息 / ${segment.annotations.length} 条标注`,
      );
    });
  }
  if (input.options.includeUrl) out.push(`- 来源 URL：${input.conversation.url}`);
  out.push(`- 导出日期：${formatDateOnly(ctx.now)}`);
  out.push(`- 导出时间：${formatDateTime(ctx.now)}`);
  out.push(`- 用户消息数量：${segments.reduce((sum, s) => sum + s.messages.filter((m) => m.role === 'user').length, 0)}`);
  out.push(`- AI 回复数量：${segments.reduce((sum, s) => sum + s.messages.filter((m) => m.role === 'assistant').length, 0)}`);
  out.push(`- 摘要标注数量：${ctx.annotations.length}`);
  if (ctx.chained) {
    out.push(
      `- 接续说明：本文件由 ${segments.length} 段对话按时间顺序拼接而成，聊天记录连续编号；末尾决策摘要汇总全部批注。`,
    );
  }
  out.push('');

  // 二、完整聊天记录
  out.push(heading('完整聊天记录'));
  out.push('');
  let seq = 1;
  segments.forEach((segment, index) => {
    if (ctx.chained) {
      out.push(`### 第 ${index + 1} 段对话${segment.current ? '（当前）' : ''}：${segment.conversation.title}`);
      out.push('');
    }
    if (segment.omitted) {
      out.push('> （该段聊天记录过大，已省略正文；该段批注仍保留在末尾摘要中）');
      out.push('');
      return;
    }
    if (!segment.messages.length) {
      out.push('> （该段尚未采集到聊天消息）');
      out.push('');
      return;
    }
    const log = renderChatLog(segment.messages, {
      startSeq: seq,
      // 接续模式多一层段标题，轮次降一级，避免和段标题同级
      headingLevel: ctx.chained ? 4 : 3,
    });
    out.push(log.text);
    out.push('');
    seq = log.nextSeq;
  });

  // 三、上下文接续提示词
  if (input.options.includePrompt) {
    out.push(heading('上下文接续提示词'));
    out.push('');
    out.push(prompt);
    out.push('');
  }

  // 四、用户决策摘要
  out.push(heading('用户决策摘要'));
  out.push('');
  out.push(`共 ${ctx.annotations.length} 条标注：${attitudeCountsLine(ctx.counts)}`);
  out.push('');
  out.push(`> 说明：只有「✅ 认可」代表用户明确接受的决策；「◉ 还行」「💬 待讨论」「❌ 不认可」不代表已经确认。`);
  out.push('');
  out.push(renderSummarySections(ctx, 3));
  out.push('');

  return out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

/** 只导出用户消息与决策摘要：AI 回复正文不进入聊天记录，但摘要里的原文引用保留 */
export function buildUserMarkdown(input: ExportInput): string {
  // 单轮构建：历史段统一由 buildMarkdown 的合成层拼接，这里不读取 chain
  const ctx = createContext({ ...input, chain: [] });
  const { segments } = ctx;
  const prompt = (input.promptTemplate || DEFAULT_PROMPT_TEMPLATE).trim();

  let n = 0;
  const heading = (title: string) => {
    n += 1;
    return `## ${CN_NUM[n - 1]}、${title}`;
  };

  const out: string[] = [];
  out.push('# AI 对话摘要与用户消息');
  out.push('');

  // 一、基本信息
  out.push(heading('基本信息'));
  out.push('');
  out.push(`- 对话名称：${input.conversation.title}`);
  if (ctx.chained) {
    out.push(`- 接续链（共 ${segments.length} 段）：`);
    segments.forEach((segment, index) => {
      const link = input.options.includeUrl ? ` — ${segment.conversation.url}` : '';
      out.push(
        `  ${index + 1}. ${segment.conversation.title}${segment.current ? '（当前）' : ''}${link} — ` +
          `${segment.messages.length} 条消息 / ${segment.annotations.length} 条标注`,
      );
    });
  }
  if (input.options.includeUrl) out.push(`- 来源 URL：${input.conversation.url}`);
  out.push(`- 导出日期：${formatDateOnly(ctx.now)}`);
  out.push(`- 导出时间：${formatDateTime(ctx.now)}`);
  out.push(
    `- 用户消息数量：${segments.reduce((sum, s) => sum + s.messages.filter((m) => m.role === 'user').length, 0)}`,
  );
  out.push(
    `- AI 回复数量：${segments.reduce((sum, s) => sum + s.messages.filter((m) => m.role === 'assistant').length, 0)}（正文未导出）`,
  );
  out.push(`- 摘要标注数量：${ctx.annotations.length}`);
  out.push('- 文件范围：仅用户消息 + 用户决策摘要，不含 AI 回复正文；摘要中的「原文」引用来自 AI 回复。');
  if (ctx.chained) {
    out.push(
      `- 接续说明：本文件由 ${segments.length} 段对话按时间顺序拼接而成，用户消息连续编号；末尾决策摘要汇总全部批注。`,
    );
  }
  out.push('');

  // 二、用户消息记录
  out.push(heading('用户消息记录'));
  out.push('');
  let seq = 1;
  segments.forEach((segment, index) => {
    if (ctx.chained) {
      out.push(`### 第 ${index + 1} 段对话${segment.current ? '（当前）' : ''}：${segment.conversation.title}`);
      out.push('');
    }
    if (segment.omitted) {
      out.push('> （该段聊天记录过大，已省略正文；该段批注仍保留在末尾摘要中）');
      out.push('');
      return;
    }
    const users = segment.messages.filter((message) => message.role === 'user');
    if (!users.length) {
      out.push('> （该段没有用户消息）');
      out.push('');
      return;
    }
    const log = renderChatLog(users, {
      startSeq: seq,
      // 接续模式多一层段标题，发送记录降一级
      headingLevel: ctx.chained ? 4 : 3,
      turnWord: '次发送',
    });
    out.push(log.text);
    out.push('');
    seq = log.nextSeq;
  });

  // 三、上下文接续提示词
  if (input.options.includePrompt) {
    out.push(heading('上下文接续提示词'));
    out.push('');
    // 默认提示词按完整聊天记录编写，这里先声明文件范围，避免新 AI 误判缺失内容
    out.push('> 注意：本文件不包含 AI 回复正文，以下提示词中的「聊天记录」仅指用户消息与摘要中的引文。');
    out.push('');
    out.push(prompt);
    out.push('');
  }

  // 四、用户决策摘要
  out.push(heading('用户决策摘要'));
  out.push('');
  out.push(`共 ${ctx.annotations.length} 条标注：${attitudeCountsLine(ctx.counts)}`);
  out.push('');
  out.push(`> 说明：只有「✅ 认可」代表用户明确接受的决策；「◉ 还行」「💬 待讨论」「❌ 不认可」不代表已经确认。`);
  out.push('');
  out.push(renderSummarySections(ctx, 3));
  out.push('');

  return out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

const MODE_NAMES: Record<ExportMode, string> = {
  summary: '仅摘要',
  user: '摘要 + 用户消息',
  full: '完整聊天记录',
};

/** 只按当前模式构建本轮内容（不含历史段） */
function buildSingleMarkdown(input: ExportInput): string {
  if (input.options.mode === 'summary') return buildSummaryMarkdown(input);
  if (input.options.mode === 'user') return buildUserMarkdown(input);
  return buildFullMarkdown(input);
}

/** 旧节点没有原文时按该段模式重建；真正重建不出内容时给出明确占位 */
function rebuildHopMarkdown(hop: ContinuationHop, input: ExportInput): string {
  return buildSingleMarkdown({
    ...input,
    conversation: hop.conversation,
    messages: hop.messages ?? [],
    annotations: hop.annotations ?? [],
    options: { ...input.options, mode: hop.mode ?? 'full' },
    chain: [],
  });
}

function historySection(hop: ContinuationHop, index: number, total: number, input: ExportInput): string {
  const title = hop.conversation.title.trim() || '未命名对话';
  const lines: string[] = [];
  lines.push(`## 历史内容 ${index + 1} / ${total}「${title}」`);
  lines.push('');

  const original = (hop.exportedMarkdown ?? '').trim();
  if (original) {
    // 有原文一律原样保留，即使该段被标记为 omitted
    lines.push(`> 原样保留 · 生成于 ${formatDateTime(hop.capturedAt)}`);
    lines.push('');
    lines.push(original);
    return lines.join('\n');
  }

  const messages = hop.messages ?? [];
  if (hop.omitted && !messages.length) {
    const counts = hopCounts(hop);
    lines.push(
      `> 旧版快照，无原文；该段正文过大，已省略，仅有批注统计/摘要（消息 ${counts.messages} 条 / 批注 ${counts.annotations} 条）。`,
    );
    return lines.join('\n');
  }

  lines.push('> 旧版快照，无原文，以下为重建内容');
  lines.push('');
  lines.push(rebuildHopMarkdown(hop, input).trim());
  return lines.join('\n');
}

/**
 * 合成「历史原文 + 本轮」：
 * 历史段按时间顺序原样拼接，导出模式与附加选项只作用于本轮。
 */
function composeChainedMarkdown(input: ExportInput, current: string): string {
  const chain = input.chain ?? [];
  const total = chain.length;
  const now = input.now ?? Date.now();
  const title = input.conversation.title.trim() || '未命名对话';
  const modeName = MODE_NAMES[input.options.mode];

  const header: string[] = [];
  header.push('# AI 对话上下文（含历史）');
  header.push('');
  header.push(`> 本文件包含 ${total} 段历史 Markdown 与本轮对话。`);
  header.push(`> 前 ${total} 段为此前导出/挂载的原文，按时间顺序原样保留；导出模式仅作用于本轮对话。`);
  header.push('');
  header.push(`- 本轮对话：${title}`);
  header.push(`- 本轮模式：${modeName}`);
  header.push(`- 历史段数：${total}`);
  header.push(`- 生成时间：${formatDateTime(now)}`);

  const sections: string[] = [header.join('\n')];
  chain.forEach((hop, index) => sections.push(historySection(hop, index, total, input)));

  const currentSection: string[] = [];
  currentSection.push(`## 本轮对话「${title}」`);
  currentSection.push('');
  currentSection.push(`> 按「${modeName}」模式生成；历史原文未受本轮选项影响。`);
  currentSection.push('');
  currentSection.push(current.trim());
  sections.push(currentSection.join('\n'));

  return sections.join('\n\n---\n\n').trimEnd() + '\n';
}

export function buildMarkdown(input: ExportInput): string {
  const current = buildSingleMarkdown(input);
  if (!input.chain?.length) return current;
  return composeChainedMarkdown(input, current);
}

export function buildFilename(input: ExportInput): string {
  const now = input.now ?? Date.now();
  const title = sanitizeFilename(input.conversation.title, '对话');
  const date = formatDateOnly(now);
  const suffix =
    input.options.mode === 'summary'
      ? '决策摘要'
      : input.options.mode === 'user'
        ? '摘要与用户消息'
        : '完整上下文';
  return `${title}_${suffix}_${date}.md`;
}
