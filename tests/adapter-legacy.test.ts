import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { ChatGptAdapter } from '../src/adapters/chatgpt';
import { assessCompleteness, harvest } from '../src/core/collector';
import { domToMarkdown } from '../src/core/dom-to-markdown';
import type { ChatMessage } from '../src/shared/types';

const legacyHtml = fs.readFileSync(path.resolve(process.cwd(), 'tests/fixtures/legacy-chatgpt.html'), 'utf8');

function loadLegacy(): void {
  const start = legacyHtml.indexOf('<body>');
  const end = legacyHtml.indexOf('</body>');
  document.body.innerHTML = legacyHtml.slice(start + '<body>'.length, end);
  document.documentElement.className = 'chatgpt-theme';
}

/** 构造一个只带轮次容器、没有角色属性的极老版本 DOM */
function loadTurnOnly(): void {
  document.body.innerHTML = `
    <div class="thread-scroll-container" style="overflow-y:auto;height:400px">
      <article data-testid="conversation-turn-alpha">
        <h5>You said:</h5>
        <div class="markdown"><p>老结构里的用户消息</p></div>
      </article>
      <article data-testid="conversation-turn-beta">
        <h5>ChatGPT said:</h5>
        <div class="markdown"><p>老结构里的 AI 回复</p></div>
      </article>
    </div>
  `;
}

beforeEach(() => {
  loadLegacy();
});

describe('经典 DOM（data-message-author-role + .markdown）', () => {
  it('不依赖新版 data-chatgpt-search-* 也能采集全部消息', () => {
    const adapter = new ChatGptAdapter();
    const units = adapter.getMessageUnits();
    expect(units).toHaveLength(4);
    expect(units.map((u) => u.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(units.map((u) => u.id)).toEqual(['legacy-u1', 'legacy-a1', 'legacy-u2', 'legacy-a2']);
    // 该结构不提供序号
    expect(units.every((u) => u.index === -1)).toBe(true);
    expect(adapter.supportsMessageIndex()).toBe(false);
  });

  it('Markdown 正文结构化还原（粗体/列表/代码块/表格）', () => {
    const adapter = new ChatGptAdapter();
    const units = adapter.getMessageUnits();
    const first = domToMarkdown(units[1].contentElement);
    expect(first).toContain('**固定格子 + 同类堆叠**');
    expect(first).toContain('- 格子数量固定');
    expect(first).toContain('```ts');

    const second = domToMarkdown(units[3].contentElement);
    expect(second).toContain('| 方案 | 容量 |');
    expect(second).toContain('| 分页 | 120 |');
  });

  it('识别流式输出（.result-streaming）', () => {
    const adapter = new ChatGptAdapter();
    const result = harvest(adapter);
    expect(result.streaming).toBe(true);
    expect(adapter.isStreaming()).toBe(true);
  });

  it('选区能定位到所属消息，且只认 AI 回复', () => {
    const adapter = new ChatGptAdapter();
    const units = adapter.getMessageUnits();
    const paragraph = units[1].contentElement.querySelector('p')?.firstChild ?? null;
    expect(adapter.getUnitForNode(paragraph)?.id).toBe('legacy-a1');

    const userText = units[0].contentElement.firstChild ?? null;
    expect(adapter.getUnitForNode(userText)?.role).toBe('user');
  });
});

describe('轮次容器 DOM（无角色属性，靠标题推断）', () => {
  beforeEach(() => {
    loadTurnOnly();
  });

  it('从 "You said / ChatGPT said" 标题推断角色', () => {
    const adapter = new ChatGptAdapter();
    const units = adapter.getMessageUnits();
    expect(units).toHaveLength(2);
    expect(units[0].role).toBe('user');
    expect(units[1].role).toBe('assistant');
    expect(units[0].id).toBe('alpha');
    expect(units[1].id).toBe('beta');
  });
});

describe('无序号结构的完整性判定', () => {
  const adapter = new ChatGptAdapter();

  function mergedFromDom(): ChatMessage[] {
    return harvest(adapter).messages.map((message, index) => ({
      key: `c|${message.id}`,
      id: message.id,
      conversationId: 'c',
      platform: 'chatgpt',
      role: message.role,
      index: message.index,
      order: index,
      markdown: message.markdown,
      streaming: message.streaming,
      attachments: 0,
      updatedAt: 0,
    }));
  }

  it('已到开头且首条是用户提问时，判定为完整（但标记为推断）', () => {
    // 移除流式标记，模拟生成完成
    document.querySelector('.result-streaming')?.classList.remove('result-streaming');
    const merged = mergedFromDom();
    const scrollEl = document.querySelector<HTMLElement>('.thread-scroll-container');
    const report = assessCompleteness({
      domMessages: harvest(adapter).messages,
      merged,
      fromCache: 0,
      scrollEl,
      streaming: false,
      indexed: false,
      firstRole: merged[0]?.role,
    });
    expect(report.complete).toBe(true);
    expect(report.indexed).toBe(false);
    expect(report.reasons.some((r) => r.includes('未提供消息序号'))).toBe(true);
  });

  it('没有滚动到开头时不会宣称完整', () => {
    document.querySelector('.result-streaming')?.classList.remove('result-streaming');
    const scrollEl = document.querySelector<HTMLElement>('.thread-scroll-container');
    if (scrollEl) scrollEl.scrollTop = 600;
    const merged = mergedFromDom();
    const report = assessCompleteness({
      domMessages: harvest(adapter).messages,
      merged,
      fromCache: 0,
      scrollEl,
      streaming: false,
      indexed: false,
      firstRole: 'user',
    });
    expect(report.complete).toBe(false);
    expect(report.reasons.some((r) => r.includes('滚动到对话开头'))).toBe(true);
  });

  it('首条不是用户提问时视为可能缺少更早上下文', () => {
    document.querySelector('.result-streaming')?.classList.remove('result-streaming');
    const scrollEl = document.querySelector<HTMLElement>('.thread-scroll-container');
    const merged = mergedFromDom();
    const report = assessCompleteness({
      domMessages: harvest(adapter).messages,
      merged,
      fromCache: 0,
      scrollEl,
      streaming: false,
      indexed: false,
      firstRole: 'assistant',
    });
    expect(report.complete).toBe(false);
    expect(report.reasons.some((r) => r.includes('不是用户提问'))).toBe(true);
  });
});
