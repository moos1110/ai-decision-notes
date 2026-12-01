import { beforeEach, describe, expect, it } from 'vitest';
import { ChatGptAdapter } from '../src/adapters/chatgpt';
import { domToMarkdown } from '../src/core/dom-to-markdown';
import { harvest } from '../src/core/collector';
import { loadChatGptFixture } from './helpers/fixture';

describe('ChatGPT 适配层（基于真实页面快照）', () => {
  let adapter: ChatGptAdapter;

  beforeEach(() => {
    loadChatGptFixture();
    adapter = new ChatGptAdapter();
  });

  it('识别出用户与 AI 两条消息，并按顺序号排序', () => {
    const units = adapter.getMessageUnits();
    expect(units).toHaveLength(2);
    expect(units[0].role).toBe('user');
    expect(units[0].index).toBe(0);
    expect(units[1].role).toBe('assistant');
    expect(units[1].index).toBe(2);
    expect(units[1].id).toBe('20e7cd1b-3f9e-47be-933a-14a9a50cd88f');
  });

  it('用户消息取纯文本，AI 消息转换为 Markdown', () => {
    const units = adapter.getMessageUnits();
    const userText = units[0].contentElement.textContent ?? '';
    expect(userText).toContain('重点是和玩家有直接关系的一些NPC');

    const markdown = domToMarkdown(units[1].contentElement);
    expect(markdown).toContain('你说的才是真正的“活着的修仙世界”最难实现的部分。');
    // 标题、列表、表格结构都应保留
    expect(markdown).toMatch(/^#{2,4} /m);
    expect(markdown).toContain('- ');
    expect(markdown).toMatch(/\|\s*NPC人格\s*\|/);
    expect(markdown).toMatch(/\|\s*---\s*\|/);
  });

  it('采集结果包含序号、角色与 Markdown 正文', () => {
    const result = harvest(adapter);
    expect(result.messages).toHaveLength(2);
    expect(result.streaming).toBe(false);
    expect(result.messages[1].markdown.length).toBeGreaterThan(200);
    expect(result.messages[1].index).toBe(2);
  });

  it('能根据选区节点定位所属消息', () => {
    const units = adapter.getMessageUnits();
    const node = units[1].contentElement.querySelector('p')?.firstChild ?? null;
    const hit = adapter.getUnitForNode(node);
    expect(hit?.id).toBe(units[1].id);
  });

  it('新版结构提供可靠的消息序号', () => {
    expect(adapter.supportsMessageIndex()).toBe(true);
  });

  it('新版结构提供可靠的消息序号', () => {
    expect(adapter.supportsMessageIndex()).toBe(true);
  });

  it('滚动容器与输入框可被识别', () => {
    expect(adapter.getScrollContainer()?.className).toContain('thread-scroll-container');
    expect(adapter.getComposer()).not.toBeNull();
  });

  it('重复渲染的隐藏副本不会产生重复消息', () => {
    // 复制一份相同 unit key 的节点，模拟 SPA 切换时残留的旧 DOM
    const container = document.querySelector('[class*="thread-scroll-container"]');
    const assistant = container?.querySelector('[data-chatgpt-search-unit-key$=":2:assistant"]');
    if (container && assistant) container.appendChild(assistant.cloneNode(true));
    const units = adapter.getMessageUnits();
    expect(units).toHaveLength(2);
  });
});
