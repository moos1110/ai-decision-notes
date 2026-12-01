import { describe, expect, it } from 'vitest';
import { firstUserMarkdown, hopFromConversation, hopLabel } from '../src/core/continuation';
import type { Annotation, ChatMessage, Conversation } from '../src/shared/types';

const conversation: Conversation = {
  id: 'conv-1',
  platform: 'chatgpt',
  title: '空中战斗视角',
  url: 'https://chatgpt.com/c/conv-1',
  createdAt: 1,
  updatedAt: 2,
};

function msg(id: string, role: 'user' | 'assistant', markdown: string): ChatMessage {
  return {
    key: `${conversation.id}|${id}`,
    id,
    conversationId: conversation.id,
    platform: 'chatgpt',
    role,
    index: 0,
    order: 0,
    markdown,
    streaming: false,
    attachments: 0,
    updatedAt: 1,
  };
}

const annotation: Annotation = {
  id: 'a1',
  conversationId: conversation.id,
  platform: 'chatgpt',
  messageId: 'm2',
  messageIndex: 1,
  quote: '引用',
  attitude: 'accept',
  note: '',
  refined: '',
  sourceUrl: conversation.url,
  createdAt: 3,
  updatedAt: 3,
  active: true,
  history: [],
};

describe('接续链纯逻辑', () => {
  it('快照只保存本段消息与批注，且与源数组解耦', () => {
    const messages = [msg('m1', 'user', '问题'), msg('m2', 'assistant', '回答')];
    const annotations = [annotation];
    const hop = hopFromConversation(conversation, messages, annotations, 100);

    expect(hop.messages).toHaveLength(2);
    expect(hop.annotations).toHaveLength(1);
    expect(hop.capturedAt).toBe(100);
    expect(hop.messages[0]).not.toBe(messages[0]);
    expect(hop.annotations[0]).not.toBe(annotation);
    expect(hop.omitted).toBeUndefined();
  });

  it('段标签统一为「对话 N」，当前段追加标注', () => {
    expect(hopLabel(0, 3)).toBe('对话 1');
    expect(hopLabel(1, 3)).toBe('对话 2');
    expect(hopLabel(2, 3)).toBe('对话 3（当前）');
    expect(hopLabel(2, 3, true)).toBe('对话 3（当前）');
    expect(hopLabel(0, 1, true)).toBe('对话 1（当前）');
  });

  it('取第一条用户消息用于文件名兜底匹配', () => {
    const messages = [
      msg('m0', 'assistant', '开场白'),
      msg('m1', 'user', '[文件：上一段_完整上下文_2026-11-20.md](https://x/y)'),
      msg('m2', 'user', '第二条用户消息'),
    ];
    expect(firstUserMarkdown(messages)).toContain('上一段_完整上下文_2026-11-20.md');
    expect(firstUserMarkdown([msg('m1', 'assistant', '只有 AI')])).toBe('');
    expect(firstUserMarkdown([])).toBe('');
  });
});
