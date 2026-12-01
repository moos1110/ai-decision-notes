import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ChatGptAdapter } from '../src/adapters/chatgpt';
import { DeepSeekAdapter } from '../src/adapters/deepseek';
import { DoubaoAdapter } from '../src/adapters/doubao';
import { GeminiAdapter } from '../src/adapters/gemini';
import { GlmAdapter } from '../src/adapters/glm';
import type { PlatformAdapter } from '../src/adapters/types';
import { harvest, harvestedToChatMessage, resetHarvestCache } from '../src/core/collector';
import { buildUserMarkdown } from '../src/core/exporter';
import { DEFAULT_EXPORT_OPTIONS } from '../src/shared/constants';
import type { ChatMessage, Conversation } from '../src/shared/types';
import { loadChatGptFixture, loadFixture } from './helpers/fixture';

/**
 * 「摘要 + 用户消息」模式只依赖统一的 ChatMessage.role。
 * 这里用各站点夹具走一遍「采集 → 导出」，确认用户消息能进入文件、AI 回复正文不会混入。
 */

const originalRect = Element.prototype.getBoundingClientRect;

function stubLayout(): void {
  Element.prototype.getBoundingClientRect = function getRect() {
    return {
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 400,
      bottom: 40,
      width: 400,
      height: 40,
      toJSON: () => ({}),
    } as DOMRect;
  } as typeof Element.prototype.getBoundingClientRect;
}

function exportUserMarkdown(adapter: PlatformAdapter): { markdown: string; messages: ChatMessage[] } {
  const conversationId = adapter.getConversationId();
  const messages = harvest(adapter, adapter.getMessageUnits()).messages.map((message) =>
    harvestedToChatMessage(message, conversationId, adapter.id),
  );
  const conversation: Conversation = {
    id: conversationId,
    platform: adapter.id,
    title: adapter.getConversationTitle(),
    url: location.href,
    createdAt: 0,
    updatedAt: 0,
  };
  const markdown = buildUserMarkdown({
    conversation,
    messages,
    annotations: [],
    options: { ...DEFAULT_EXPORT_OPTIONS, mode: 'user' },
    promptTemplate: '',
    now: Date.parse('2026-11-23T11:00:00'),
  });
  return { markdown, messages };
}

function expectUserOnlyExport(adapter: PlatformAdapter): void {
  const { markdown, messages } = exportUserMarkdown(adapter);
  const firstUser = messages.find((message) => message.role === 'user');
  expect(firstUser).toBeTruthy();

  const snippet = firstUser!.markdown.trim().split('\n')[0].slice(0, 20);
  expect(snippet.length).toBeGreaterThan(0);
  expect(markdown).toContain('# AI 对话摘要与用户消息');
  expect(markdown).toContain('## 二、用户消息记录');
  expect(markdown).toContain('**用户：**');
  expect(markdown).toContain(snippet);

  // AI 正文不会以聊天记录形式进入文件
  expect(markdown).not.toContain('**AI：**');
  const firstAssistant = messages.find((message) => message.role === 'assistant');
  if (firstAssistant && firstAssistant.markdown.trim().length > 20) {
    expect(markdown).not.toContain(firstAssistant.markdown.trim());
  }
}

beforeEach(() => {
  resetHarvestCache();
});

afterEach(() => {
  Element.prototype.getBoundingClientRect = originalRect;
});

describe('摘要 + 用户消息：跨站点用户消息导出', () => {
  it('ChatGPT 用户消息进入文件，AI 回复不进入', () => {
    loadChatGptFixture();
    expectUserOnlyExport(new ChatGptAdapter());
  });

  it('DeepSeek 用户消息进入文件，AI 回复不进入', () => {
    loadFixture('deepseek-sample.html', '/a/chat/s/11111111-2222-3333-4444-555555555555');
    expectUserOnlyExport(new DeepSeekAdapter());
  });

  it('Gemini 用户消息进入文件，AI 回复不进入', () => {
    loadFixture('gemini-sample.html', '/app/8f6f861e7a50cd46');
    expectUserOnlyExport(new GeminiAdapter());
  });

  it('豆包用户消息进入文件，AI 回复不进入', () => {
    stubLayout();
    loadFixture('doubao-chat-sample.html', '/chat/63311711316681986');
    expectUserOnlyExport(new DoubaoAdapter());
  });

  it('智谱清言用户消息进入文件，AI 回复不进入', () => {
    loadFixture('glm-chat-sample.html', '/chat/agent/8f6f861e7a50cd46');
    expectUserOnlyExport(new GlmAdapter());
  });
});
