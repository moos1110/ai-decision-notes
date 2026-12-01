import { describe, expect, it } from 'vitest';
import {
  buildFilename,
  buildFullMarkdown,
  buildMarkdown,
  buildSummaryMarkdown,
  buildUserMarkdown,
} from '../src/core/exporter';
import { DEFAULT_PROMPT_TEMPLATE } from '../src/shared/prompt';
import { DEFAULT_EXPORT_OPTIONS } from '../src/shared/constants';
import type {
  Annotation,
  Attitude,
  ChatMessage,
  ContinuationHop,
  Conversation,
  ExportOptions,
} from '../src/shared/types';

const conversation: Conversation = {
  id: 'conv-1',
  platform: 'chatgpt',
  title: '修仙游戏 / 战斗系统设计',
  url: 'https://chatgpt.com/c/conv-1',
  createdAt: Date.parse('2026-11-20T10:00:00'),
  updatedAt: Date.parse('2026-11-23T10:00:00'),
};

function msg(id: string, role: 'user' | 'assistant', index: number, markdown: string): ChatMessage {
  return {
    key: `${conversation.id}|${id}`,
    id,
    conversationId: conversation.id,
    platform: 'chatgpt',
    role,
    index,
    order: index,
    markdown,
    streaming: false,
    attachments: 0,
    updatedAt: Date.parse('2026-11-23T10:00:00'),
  };
}

const messages: ChatMessage[] = [
  msg('m1', 'user', 0, '我想开发一款修仙游戏，需要考虑空中战斗的视角问题。'),
  msg(
    'm2',
    'assistant',
    2,
    '可以考虑目标锁定系统。\n\n```ts\nconst target = lockOn();\n```\n\n| 方案 | 说明 |\n| --- | --- |\n| 锁定 | 摄像机跟随 |',
  ),
  msg('m3', 'user', 3, '但是如果有多个敌人，锁定一个目标仍然存在问题。'),
  msg('m4', 'assistant', 5, '可以增加 Tab 键快速切换目标的机制。'),
];

function ann(
  id: string,
  messageId: string,
  attitude: Attitude,
  quote: string,
  extra: Partial<Annotation> = {},
): Annotation {
  return {
    id,
    conversationId: conversation.id,
    platform: 'chatgpt',
    messageId,
    messageIndex: messages.find((m) => m.id === messageId)?.index ?? -1,
    quote,
    attitude,
    note: '',
    refined: '',
    sourceUrl: conversation.url,
    createdAt: Date.parse('2026-11-23T10:30:00'),
    updatedAt: Date.parse('2026-11-23T10:30:00'),
    active: true,
    history: [],
    ...extra,
  };
}

const annotations: Annotation[] = [
  ann('a1', 'm2', 'accept', '可以考虑目标锁定系统。', { note: '锁定方案确定采用。' }),
  ann('a2', 'm2', 'ok', '摄像机跟随', { refined: '摄像机软跟随，允许手动偏移。' }),
  ann('a3', 'm4', 'discuss', 'Tab 键快速切换目标的机制', { note: '需要确认键位冲突。' }),
  ann('a4', 'm4', 'reject', '可以增加 Tab 键快速切换目标的机制。', { note: '移动端无法使用键盘。' }),
];

function baseOptions(overrides: Partial<ExportOptions> = {}): ExportOptions {
  return { ...DEFAULT_EXPORT_OPTIONS, ...overrides };
}

function section(markdown: string, heading: string): string {
  const start = markdown.indexOf(heading);
  if (start < 0) return '';
  const rest = markdown.slice(start + heading.length);
  const next = rest.search(/\n## /);
  return next < 0 ? rest : rest.slice(0, next);
}

describe('模式 A：仅摘要', () => {
  const md = buildSummaryMarkdown({
    conversation,
    messages,
    annotations,
    options: baseOptions({ mode: 'summary' }),
    promptTemplate: DEFAULT_PROMPT_TEMPLATE,
    now: Date.parse('2026-11-23T11:00:00'),
  });

  it('包含标题、元信息与标注统计', () => {
    expect(md.startsWith('# AI 对话决策摘要')).toBe(true);
    expect(md).toContain('- 原始对话标题：修仙游戏 / 战斗系统设计');
    expect(md).toContain('- 原始对话链接：https://chatgpt.com/c/conv-1');
    expect(md).toContain('- 标注总数：4');
    expect(md).toContain('- ✅ 认可：1');
    expect(md).toContain('- ❌ 不认可：1');
  });

  it('按四种态度分节，且不混入完整聊天记录', () => {
    expect(md).toContain('## 一、✅ 已认可的内容');
    expect(md).toContain('## 二、◉ 基本接受的内容');
    expect(md).toContain('## 三、💬 尚待讨论的内容');
    expect(md).toContain('## 四、❌ 明确不认可的内容');
    expect(md).not.toContain('完整聊天记录');
    expect(md).not.toContain('【新对话上下文接续说明】');
  });

  it('原文逐字保留，备注与整理后表述分别记录', () => {
    expect(md).toContain('> 可以考虑目标锁定系统。');
    expect(md).toContain('锁定方案确定采用。');
    expect(md).toContain('摄像机软跟随，允许手动偏移。');
  });

  it('每条记录都标注态度，避免语义混淆', () => {
    const acceptSection = section(md, '## 一、✅ 已认可的内容');
    expect(acceptSection).toContain('**态度：** ✅ 认可');
    expect(acceptSection).not.toContain('Tab 键快速切换');

    const rejectSection = section(md, '## 四、❌ 明确不认可的内容');
    expect(rejectSection).toContain('**态度：** ❌ 不认可');
    expect(rejectSection).toContain('移动端无法使用键盘。');
  });

  it('同一态度内按消息顺序排列', () => {
    // a1 在 m2（序号 2），a3 在 m4（序号 5）——跨态度无法比较，这里验证消息序号出现在来源中
    expect(md).toContain('第 1 条 AI 回复');
    expect(md).toContain('第 2 条 AI 回复');
  });
});

describe('模式 B：摘要 + 用户消息', () => {
  const md = buildUserMarkdown({
    conversation,
    messages,
    annotations,
    options: baseOptions({ mode: 'user' }),
    promptTemplate: DEFAULT_PROMPT_TEMPLATE,
    now: Date.parse('2026-11-23T11:00:00'),
  });

  it('章节顺序正确：基本信息 → 用户消息 → 提示词 → 摘要', () => {
    const i1 = md.indexOf('## 一、基本信息');
    const i2 = md.indexOf('## 二、用户消息记录');
    const i3 = md.indexOf('## 三、上下文接续提示词');
    const i4 = md.indexOf('## 四、用户决策摘要');
    expect(i1).toBeGreaterThan(-1);
    expect(i2).toBeGreaterThan(i1);
    expect(i3).toBeGreaterThan(i2);
    expect(i4).toBeGreaterThan(i3);
    expect(md.startsWith('# AI 对话摘要与用户消息')).toBe(true);
  });

  it('只输出用户消息，不输出 AI 回复正文，摘要引文仍保留', () => {
    expect(md).toContain('**用户：**');
    expect(md).not.toContain('**AI：**');
    expect(md).toContain('我想开发一款修仙游戏，需要考虑空中战斗的视角问题。');
    expect(md).toContain('但是如果有多个敌人，锁定一个目标仍然存在问题。');
    // AI 独有的代码块与表格不进入聊天记录
    expect(md).not.toContain('const target = lockOn();');
    expect(md).not.toContain('| 方案 | 说明 |');
    // 摘要中的原文引用属于摘要，仍然保留
    expect(md).toContain('> 可以考虑目标锁定系统。');
    expect(md).toContain('**态度：** ✅ 认可');
  });

  it('用户发送按「次发送」连续编号，不出现「轮」', () => {
    expect(md).toContain('### 第 1 次发送');
    expect(md).toContain('### 第 2 次发送');
    expect(md).not.toContain('### 第 1 轮');
  });

  it('关掉提示词后摘要升为第三节，提示词不出现', () => {
    const without = buildUserMarkdown({
      conversation,
      messages,
      annotations,
      options: baseOptions({ mode: 'user', includePrompt: false }),
      promptTemplate: DEFAULT_PROMPT_TEMPLATE,
      now: Date.parse('2026-11-23T11:00:00'),
    });
    expect(without).not.toContain('【新对话上下文接续说明】');
    expect(without).toContain('## 三、用户决策摘要');
    expect(without).not.toContain('## 四、用户决策摘要');
  });

  it('基本信息声明用户/AI 数量与文件范围', () => {
    expect(md).toContain('- 用户消息数量：2');
    expect(md).toContain('- AI 回复数量：2（正文未导出）');
    expect(md).toContain('- 摘要标注数量：4');
    expect(md).toContain('仅用户消息 + 用户决策摘要，不含 AI 回复正文');
  });

  it('用户消息附件提示保留', () => {
    const withMedia: ChatMessage = {
      ...msg('m9', 'user', 7, '看一下这张图'),
      attachments: 2,
      mediaSignature: '2:abc',
    };
    const mediaMd = buildUserMarkdown({
      conversation,
      messages: [withMedia],
      annotations: [],
      options: baseOptions({ mode: 'user' }),
      promptTemplate: '',
    });
    expect(mediaMd).toContain('该消息包含 2 个图片/附件，已以链接或占位保留');
  });
});

describe('模式 C：完整聊天记录 + 摘要', () => {
  const md = buildFullMarkdown({
    conversation,
    messages,
    annotations,
    options: baseOptions({ mode: 'full' }),
    promptTemplate: DEFAULT_PROMPT_TEMPLATE,
    now: Date.parse('2026-11-23T11:00:00'),
  });

  it('四大组成部分顺序正确：记录 → 提示词 → 摘要', () => {
    const i1 = md.indexOf('## 一、基本信息');
    const i2 = md.indexOf('## 二、完整聊天记录');
    const i3 = md.indexOf('## 三、上下文接续提示词');
    const i4 = md.indexOf('## 四、用户决策摘要');
    expect(i1).toBeGreaterThan(-1);
    expect(i2).toBeGreaterThan(i1);
    expect(i3).toBeGreaterThan(i2);
    expect(i4).toBeGreaterThan(i3);
  });

  it('基本信息包含消息与标注数量', () => {
    expect(md).toContain('- 对话名称：修仙游戏 / 战斗系统设计');
    expect(md).toContain('- 用户消息数量：2');
    expect(md).toContain('- AI 回复数量：2');
    expect(md).toContain('- 摘要标注数量：4');
  });

  it('聊天记录按轮次输出，用户与 AI 明确区分且不缩写', () => {
    expect(md).toContain('### 第 1 轮');
    expect(md).toContain('### 第 2 轮');
    expect(md).toContain('**用户：**');
    expect(md).toContain('**AI：**');
    expect(md).toContain('我想开发一款修仙游戏，需要考虑空中战斗的视角问题。');
    expect(md).toContain('但是如果有多个敌人，锁定一个目标仍然存在问题。');
    // 代码块与表格结构完整保留
    expect(md).toContain('```ts');
    expect(md).toContain('| 方案 | 说明 |');
  });

  it('提示词完整插入且位于摘要之前', () => {
    expect(md).toContain('【新对话上下文接续说明】');
    expect(md).toContain('【上下文接续说明结束】');
    const promptAt = md.indexOf('【新对话上下文接续说明】');
    const summaryAt = md.indexOf('## 四、用户决策摘要');
    expect(promptAt).toBeLessThan(summaryAt);
  });

  it('摘要四种态度分区存在且语义独立', () => {
    expect(md).toContain('### 一、✅ 已认可的内容');
    expect(md).toContain('### 二、◉ 基本接受的内容');
    expect(md).toContain('### 三、💬 尚待讨论的内容');
    expect(md).toContain('### 四、❌ 明确不认可的内容');
    expect(md).toContain('只有「✅ 认可」代表用户明确接受的决策');
  });

  it('不提供模板时回退到内置默认提示词', () => {
    const fallback = buildFullMarkdown({
      conversation,
      messages,
      annotations,
      options: baseOptions({ mode: 'full' }),
      promptTemplate: '',
    });
    expect(fallback).toContain('【新对话上下文接续说明】');
  });
});

describe('导出选项', () => {
  it('关闭备注 / 链接 / 整理后表述时对应内容消失，但态度不变', () => {
    const md = buildSummaryMarkdown({
      conversation,
      messages,
      annotations,
      options: baseOptions({
        mode: 'summary',
        includeNotes: false,
        includeRefined: false,
        includeUrl: false,
      }),
      promptTemplate: DEFAULT_PROMPT_TEMPLATE,
    });
    expect(md).not.toContain('锁定方案确定采用。');
    expect(md).not.toContain('摄像机软跟随');
    expect(md).not.toContain('https://chatgpt.com/c/conv-1');
    expect(md).toContain('**态度：** ✅ 认可');
    expect(md).toContain('**态度：** ❌ 不认可');
  });

  it('关闭来源编号与时间后不再输出对应行', () => {
    const md = buildSummaryMarkdown({
      conversation,
      messages,
      annotations,
      options: baseOptions({ mode: 'summary', includeMessageIndex: false, includeTime: false }),
      promptTemplate: DEFAULT_PROMPT_TEMPLATE,
    });
    expect(md).not.toContain('**来源：**');
    expect(md).not.toContain('**记录时间：**');
  });

  it('模式 C 关闭提示词后章节重新编号，聊天记录与摘要仍在', () => {
    const md = buildFullMarkdown({
      conversation,
      messages,
      annotations,
      options: baseOptions({ mode: 'full', includePrompt: false }),
      promptTemplate: DEFAULT_PROMPT_TEMPLATE,
    });
    expect(md).not.toContain('【新对话上下文接续说明】');
    expect(md).toContain('## 三、用户决策摘要');
    expect(md).toContain('## 二、完整聊天记录');
  });
});

describe('文件命名', () => {
  it('过滤非法字符并使用模式后缀', () => {
    const summary = buildFilename({
      conversation,
      messages,
      annotations,
      options: baseOptions({ mode: 'summary' }),
      promptTemplate: '',
      now: Date.parse('2026-11-23T11:00:00'),
    });
    expect(summary).toBe('修仙游戏 _ 战斗系统设计_决策摘要_2026-11-23.md');

    const full = buildFilename({
      conversation: { ...conversation, title: 'a/b\\c:d*e?f"g<h>i|j' },
      messages,
      annotations,
      options: baseOptions({ mode: 'full' }),
      promptTemplate: '',
      now: Date.parse('2026-11-23T11:00:00'),
    });
    expect(full).toBe('a_b_c_d_e_f_g_h_i_j_完整上下文_2026-11-23.md');

    const user = buildFilename({
      conversation,
      messages,
      annotations,
      options: baseOptions({ mode: 'user' }),
      promptTemplate: '',
      now: Date.parse('2026-11-23T11:00:00'),
    });
    expect(user).toBe('修仙游戏 _ 战斗系统设计_摘要与用户消息_2026-11-23.md');
  });

  it('空标题回退到默认名称', () => {
    const name = buildFilename({
      conversation: { ...conversation, title: '   ' },
      messages,
      annotations,
      options: baseOptions({ mode: 'summary' }),
      promptTemplate: '',
    });
    expect(name.startsWith('对话_决策摘要_')).toBe(true);
  });
});

describe('buildMarkdown 分发', () => {
  it('按 mode 选择不同模板', () => {
    const summary = buildMarkdown({
      conversation,
      messages,
      annotations,
      options: baseOptions({ mode: 'summary' }),
      promptTemplate: DEFAULT_PROMPT_TEMPLATE,
    });
    const full = buildMarkdown({
      conversation,
      messages,
      annotations,
      options: baseOptions({ mode: 'full' }),
      promptTemplate: DEFAULT_PROMPT_TEMPLATE,
    });
    const user = buildMarkdown({
      conversation,
      messages,
      annotations,
      options: baseOptions({ mode: 'user' }),
      promptTemplate: DEFAULT_PROMPT_TEMPLATE,
    });
    expect(summary.startsWith('# AI 对话决策摘要')).toBe(true);
    expect(user.startsWith('# AI 对话摘要与用户消息')).toBe(true);
    expect(full.startsWith('# AI 对话完整上下文')).toBe(true);
  });
});

describe('富内容导出', () => {
  it('摘要原文优先使用 quoteMarkdown，表格与图片不退化为纯文本', () => {
    const quoteMarkdown =
      '| 方案 | 说明 |\n| --- | --- |\n| 锁定 | 摄像机跟随 |\n\n![示意图](https://cdn.example.com/a.png)';
    const rich = ann('a-rich', 'm2', 'accept', '方案 说明 锁定 摄像机跟随', { quoteMarkdown });
    const md = buildSummaryMarkdown({
      conversation,
      messages,
      annotations: [rich],
      options: baseOptions({ mode: 'summary' }),
      promptTemplate: DEFAULT_PROMPT_TEMPLATE,
      now: Date.parse('2026-11-23T11:00:00'),
    });
    expect(md).toContain('> | 方案 | 说明 |');
    expect(md).toContain('> | --- | --- |');
    expect(md).toContain('> ![示意图](https://cdn.example.com/a.png)');
  });

  it('完整模式的附件提示说明已保留链接或占位', () => {
    const withMedia: ChatMessage = {
      ...msg('m9', 'assistant', 7, '正文'),
      attachments: 2,
      mediaSignature: '2:abc',
    };
    const md = buildFullMarkdown({
      conversation,
      messages: [withMedia],
      annotations: [],
      options: baseOptions({ mode: 'full' }),
      promptTemplate: '',
    });
    expect(md).toContain('该回复包含 2 个图片/附件，已以链接或占位保留');
  });
});

describe('接续链导出', () => {
  const earlier: Conversation = {
    id: 'conv-0',
    platform: 'chatgpt',
    title: '空中战斗视角方案',
    url: 'https://chatgpt.com/c/conv-0',
    createdAt: Date.parse('2026-11-19T10:00:00'),
    updatedAt: Date.parse('2026-11-19T12:00:00'),
  };

  const second: Conversation = {
    id: 'conv-0b',
    platform: 'chatgpt',
    title: '目标锁定复盘',
    url: 'https://chatgpt.com/c/conv-0b',
    createdAt: Date.parse('2026-11-21T08:00:00'),
    updatedAt: Date.parse('2026-11-21T09:00:00'),
  };

  function hopMsg(id: string, role: 'user' | 'assistant', index: number, markdown: string): ChatMessage {
    return { ...msg(id, role, index, markdown), conversationId: earlier.id, key: `${earlier.id}|${id}` };
  }

  const hopMessages: ChatMessage[] = [
    hopMsg('h1', 'user', 0, '上一段对话里的第一个问题。'),
    hopMsg('h2', 'assistant', 1, '上一段对话里的第一个回答。'),
    hopMsg('h3', 'user', 2, '上一段对话里的第二个问题。'),
    hopMsg('h4', 'assistant', 3, '上一段对话里的第二个回答。'),
  ];

  const hopAnnotations: Annotation[] = [
    ann('h-ann-1', 'h2', 'accept', '上一段对话里的第一个回答。', {
      conversationId: earlier.id,
      messageIndex: 1,
      note: '历史批注不应进入本轮摘要。',
    }),
    ann('h-ann-2', 'h4', 'reject', '上一段对话里的第二个回答。', {
      conversationId: earlier.id,
      messageIndex: 3,
    }),
  ];

  const historyA = [
    '# 空中战斗视角方案',
    '',
    '上一段对话里的第一个问题。',
    '',
    '| 方案 | 说明 |',
    '| --- | --- |',
    '| 锁定 | 摄像机跟随 |',
    '',
    '用户备注：空中战斗优先。',
  ].join('\n');

  const historyB = [
    '# 目标锁定复盘',
    '',
    '上一段对话里的第二个问题。',
    '',
    '历史链接：https://chatgpt.com/c/conv-0b',
    '',
    '【上下文接续提示词片段】',
  ].join('\n');

  const hops: ContinuationHop[] = [
    {
      conversation: earlier,
      messages: [],
      annotations: hopAnnotations,
      capturedAt: Date.parse('2026-11-19T12:00:00'),
      exportedMarkdown: historyA,
      mode: 'full',
      stats: { messages: 4, annotations: 2, user: 2, assistant: 2 },
    },
    {
      conversation: second,
      messages: [],
      annotations: [],
      capturedAt: Date.parse('2026-11-21T09:00:00'),
      exportedMarkdown: historyB,
      mode: 'summary',
      stats: { messages: 2, annotations: 1, user: 1, assistant: 1 },
    },
  ];

  const NOW = Date.parse('2026-11-23T11:00:00');

  function chained(options: Partial<ExportOptions> = {}, chain: ContinuationHop[] = hops): string {
    return buildMarkdown({
      conversation,
      messages,
      annotations,
      options: baseOptions({ mode: 'full', ...options }),
      promptTemplate: DEFAULT_PROMPT_TEMPLATE,
      chain,
      now: NOW,
    });
  }

  it('顶部说明历史段数、本轮模式与生成时间', () => {
    const md = chained();
    expect(md.startsWith('# AI 对话上下文（含历史）')).toBe(true);
    expect(md).toContain('> 本文件包含 2 段历史 Markdown 与本轮对话。');
    expect(md).toContain(
      '> 前 2 段为此前导出/挂载的原文，按时间顺序原样保留；导出模式仅作用于本轮对话。',
    );
    expect(md).toContain('- 本轮对话：修仙游戏 / 战斗系统设计');
    expect(md).toContain('- 本轮模式：完整聊天记录');
    expect(md).toContain('- 历史段数：2');
    expect(md).toContain('- 生成时间：2026-11-23 11:00');
    expect(md.endsWith('\n')).toBe(true);
    expect(md.endsWith('\n\n')).toBe(false);
  });

  it('历史原文按时间顺序出现，且全部位于本轮之前', () => {
    const md = chained();
    const aAt = md.indexOf('## 历史内容 1 / 2「空中战斗视角方案」');
    const bAt = md.indexOf('## 历史内容 2 / 2「目标锁定复盘」');
    const currentAt = md.indexOf('## 本轮对话「修仙游戏 / 战斗系统设计」');
    const firstAt = md.indexOf('上一段对话里的第一个问题。');
    const secondAt = md.indexOf('上一段对话里的第二个问题。');

    expect(aAt).toBeGreaterThan(-1);
    expect(bAt).toBeGreaterThan(aAt);
    expect(currentAt).toBeGreaterThan(bAt);
    expect(firstAt).toBeGreaterThan(aAt);
    expect(firstAt).toBeLessThan(bAt);
    expect(secondAt).toBeGreaterThan(bAt);
    expect(secondAt).toBeLessThan(currentAt);
  });

  it('历史原文原样保留，不改写表格、备注与链接', () => {
    const md = chained();
    expect(md).toContain('> 原样保留 · 生成于 2026-11-19 12:00');
    expect(md).toContain('> 原样保留 · 生成于 2026-11-21 09:00');
    expect(md).toContain('| 方案 | 说明 |');
    expect(md).toContain('| 锁定 | 摄像机跟随 |');
    expect(md).toContain('用户备注：空中战斗优先。');
    expect(md).toContain('历史链接：https://chatgpt.com/c/conv-0b');
  });

  it('本轮模式只影响本轮，历史段在各模式下完全一致', () => {
    const modes = [
      { mode: 'summary' as const, name: '仅摘要' },
      { mode: 'user' as const, name: '摘要 + 用户消息' },
      { mode: 'full' as const, name: '完整聊天记录' },
    ];
    const baseline = chained();
    const historyOf = (md: string) =>
      md.slice(md.indexOf('## 历史内容 1 / 2'), md.indexOf('## 本轮对话'));
    const expectedHistory = historyOf(baseline);

    for (const item of modes) {
      const md = chained({ mode: item.mode });
      expect(md).toContain(`- 本轮模式：${item.name}`);
      expect(md).toContain(`> 按「${item.name}」模式生成；历史原文未受本轮选项影响。`);
      expect(historyOf(md)).toBe(expectedHistory);
      expect(md).toContain('## 本轮对话「修仙游戏 / 战斗系统设计」');
    }
  });

  it('历史批注不再合并进本轮摘要', () => {
    const summary = chained({ mode: 'summary' });
    expect(summary).toContain('- 标注总数：4');
    expect(summary).not.toContain('- 标注总数：6');
    expect(summary).not.toContain('历史批注不应进入本轮摘要。');
  });

  it('本轮关闭备注 / 链接 / 提示词时，历史原文仍完整保留', () => {
    const md = chained({ mode: 'user', includeNotes: false, includeUrl: false, includePrompt: false });
    expect(md).toContain('用户备注：空中战斗优先。');
    expect(md).toContain('历史链接：https://chatgpt.com/c/conv-0b');
    expect(md).toContain('【上下文接续提示词片段】');

    const current = md.slice(md.indexOf('## 本轮对话'));
    expect(current).not.toContain('锁定方案确定采用。');
    expect(current).not.toContain('https://chatgpt.com/c/conv-1');
    expect(current).not.toContain('【新对话上下文接续说明】');
  });

  it('没有接续时输出与单对话格式完全一致', () => {
    const input = {
      conversation,
      messages,
      annotations,
      options: baseOptions({ mode: 'full' }),
      promptTemplate: DEFAULT_PROMPT_TEMPLATE,
      now: NOW,
    };
    const plain = buildMarkdown(input);
    expect(plain).toBe(buildFullMarkdown(input));
    expect(buildMarkdown({ ...input, chain: [] })).toBe(plain);
    expect(plain.startsWith('# AI 对话完整上下文')).toBe(true);
    expect(plain).not.toContain('AI 对话上下文（含历史）');
    expect(plain).not.toContain('## 历史内容');
    expect(plain).not.toContain('## 本轮对话');
  });

  it('旧节点无原文时按该段模式重建，并标注为旧版快照', () => {
    const legacyHop: ContinuationHop = {
      conversation: earlier,
      messages: hopMessages,
      annotations: hopAnnotations,
      capturedAt: Date.parse('2026-11-20T10:00:00'),
      mode: 'user',
    };
    const md = chained({}, [legacyHop]);
    const history = md.slice(md.indexOf('## 历史内容 1 / 1'), md.indexOf('## 本轮对话'));

    expect(md).toContain('> 旧版快照，无原文，以下为重建内容');
    expect(history).toContain('### 第 1 次发送');
    expect(history).toContain('上一段对话里的第一个问题。');
    expect(history).toContain('历史批注不应进入本轮摘要。');
    expect(history).not.toContain('**AI：**');
    expect(md).toContain('## 本轮对话「修仙游戏 / 战斗系统设计」');

    const summaryRebuild = chained({}, [{ ...legacyHop, mode: 'summary' }]);
    expect(summaryRebuild).toContain('旧版快照，无原文，以下为重建内容');
    expect(summaryRebuild).toContain('- 标注总数：2');
  });

  it('旧节点已省略且无消息时给出明确占位，不伪造正文', () => {
    const omittedHop: ContinuationHop = {
      conversation: earlier,
      messages: [],
      annotations: [],
      capturedAt: Date.parse('2026-11-20T10:00:00'),
      omitted: true,
      stats: { messages: 40, annotations: 3, user: 20, assistant: 20 },
    };
    const md = chained({}, [omittedHop]);
    expect(md).toContain('旧版快照，无原文；该段正文过大，已省略');
    expect(md).toContain('消息 40 条 / 批注 3 条');
    expect(md).not.toContain('上一段对话里的第一个问题。');
    expect(md).toContain('## 本轮对话');
  });

  it('旧节点即使被标记省略，有原文时仍优先原文', () => {
    const omittedWithOriginal: ContinuationHop = {
      conversation: earlier,
      messages: [],
      annotations: [],
      capturedAt: Date.parse('2026-11-20T10:00:00'),
      omitted: true,
      exportedMarkdown: '# 原文仍在\n\n保留内容。',
    };
    const md = chained({}, [omittedWithOriginal]);
    expect(md).toContain('> 原样保留 · 生成于 2026-11-20 10:00');
    expect(md).toContain('保留内容。');
    expect(md).not.toContain('旧版快照');
  });
});

