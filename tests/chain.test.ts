import { beforeEach, describe, expect, it } from 'vitest';
import {
  bind,
  bindKey,
  clearChainState,
  findNodeByFilename,
  loadChainState,
  MAX_DEPTH,
  recordExport,
  renameBind,
  resolveChain,
  resolveFromNode,
  setBindEnabled,
  unbind,
} from '../src/storage/chain';
import type { ChatMessage, ContinuationHop, Conversation } from '../src/shared/types';

const store = new Map<string, unknown>();

function fakeLocal() {
  return {
    async get(keys: string | string[] | null) {
      if (keys === null) return Object.fromEntries(store);
      const list = Array.isArray(keys) ? keys : [keys];
      return Object.fromEntries(list.filter((key) => store.has(key)).map((key) => [key, store.get(key)]));
    },
    async set(items: Record<string, unknown>) {
      Object.entries(items).forEach(([key, value]) => store.set(key, value));
    },
    async remove(keys: string | string[]) {
      (Array.isArray(keys) ? keys : [keys]).forEach((key) => store.delete(key));
    },
  };
}

beforeEach(() => {
  store.clear();
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: { storage: { local: fakeLocal() } },
  });
});

function conv(id: string, title = `对话 ${id}`): Conversation {
  return {
    id,
    platform: 'chatgpt',
    title,
    url: `https://chatgpt.com/c/${id}`,
    createdAt: 1,
    updatedAt: 2,
  };
}

function msg(conversationId: string, id: string, role: 'user' | 'assistant', markdown: string): ChatMessage {
  return {
    key: `${conversationId}|${id}`,
    id,
    conversationId,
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

function hop(id: string, messages: ChatMessage[] = []): ContinuationHop {
  return { conversation: conv(id), messages, annotations: [], capturedAt: 1 };
}

describe('接续链存储', () => {
  it('记录节点并绑定后可按会话回溯', async () => {
    const a = await recordExport({ parentNodeId: null, hop: hop('A'), filename: 'A_完整上下文_2026-11-20.md' });
    await bind('chatgpt', 'B', a);

    const resolved = await resolveChain('chatgpt', 'B');
    expect(resolved?.nodeId).toBe(a);
    expect(resolved?.enabled).toBe(true);
    expect(resolved?.hops.map((item) => item.conversation.id)).toEqual(['A']);
    expect(resolved?.truncated).toBe(false);
  });

  it('多段接续按时间从早到晚返回，且不含当前会话', async () => {
    const a = await recordExport({ parentNodeId: null, hop: hop('A'), filename: 'A.md' });
    const b = await recordExport({ parentNodeId: a, hop: hop('B'), filename: 'B.md' });
    await bind('chatgpt', 'C', b);

    const resolved = await resolveChain('chatgpt', 'C');
    expect(resolved?.hops.map((item) => item.conversation.id)).toEqual(['A', 'B']);
    expect(resolved?.nodeId).toBe(b);
  });

  it('没有绑定时返回 null，不误判', async () => {
    await recordExport({ parentNodeId: null, hop: hop('A'), filename: 'A.md' });
    expect(await resolveChain('chatgpt', 'X')).toBeNull();
    expect(await resolveChain('deepseek', 'A')).toBeNull();
  });

  it('临时会话 ID 的绑定可迁移到真实 ID', async () => {
    const a = await recordExport({ parentNodeId: null, hop: hop('A'), filename: 'A.md' });
    await bind('chatgpt', 'pending-1', a);
    await renameBind('chatgpt', 'pending-1', 'real-1');

    expect(await resolveChain('chatgpt', 'pending-1')).toBeNull();
    expect((await resolveChain('chatgpt', 'real-1'))?.hops.map((item) => item.conversation.id)).toEqual(['A']);
  });

  it('断开接续只改开关，可恢复', async () => {
    const a = await recordExport({ parentNodeId: null, hop: hop('A'), filename: 'A.md' });
    await bind('chatgpt', 'B', a);
    await setBindEnabled('chatgpt', 'B', false);
    expect((await resolveChain('chatgpt', 'B'))?.enabled).toBe(false);

    await setBindEnabled('chatgpt', 'B', true);
    expect((await resolveChain('chatgpt', 'B'))?.enabled).toBe(true);
  });

  it('unbind 之后不再回溯', async () => {
    const a = await recordExport({ parentNodeId: null, hop: hop('A'), filename: 'A.md' });
    await bind('chatgpt', 'B', a);
    await unbind('chatgpt', 'B');
    expect(await resolveChain('chatgpt', 'B')).toBeNull();
  });

  it('按文件名兜底识别，并排除当前会话自己', async () => {
    const a = await recordExport({ parentNodeId: null, hop: hop('A'), filename: 'A_完整上下文_2026-11-20.md' });
    const text = '请参考附件\n\n[文件：A_完整上下文_2026-11-20.md](https://x/y)';

    const matched = await findNodeByFilename(text);
    expect(matched?.nodeId).toBe(a);
    expect(await findNodeByFilename(text, { excludeConversationId: 'A' })).toBeNull();
    expect(await findNodeByFilename('没有附件')).toBeNull();
    // 反方向不匹配：短消息恰好是文件名的一部分时不能误判
    expect(await findNodeByFilename('A_完整上下文')).toBeNull();
    // 过短的文本不参与匹配
    expect(await findNodeByFilename('A.md')).toBeNull();
  });

  it('按文件名识别后可从命中节点回溯完整链路', async () => {
    const a = await recordExport({
      parentNodeId: null,
      hop: hop('A'),
      filename: 'A对话_完整上下文_2026-11-19.md',
    });
    const b = await recordExport({
      parentNodeId: a,
      hop: hop('B'),
      filename: 'B对话_完整上下文_2026-11-20.md',
    });

    const matched = await findNodeByFilename('附件：[文件：B对话_完整上下文_2026-11-20.md]');
    const resolved = matched ? await resolveFromNode(matched.nodeId) : null;
    expect(resolved?.nodeId).toBe(b);
    expect(resolved?.hops.map((item) => item.conversation.id)).toEqual(['A', 'B']);
  });

  it('超过深度上限时截断并标记', async () => {
    let parent: string | null = null;
    let last = '';
    for (let i = 0; i < MAX_DEPTH + 3; i += 1) {
      last = await recordExport({ parentNodeId: parent, hop: hop(`H${i}`), filename: `H${i}.md` });
      parent = last;
    }
    await bind('chatgpt', 'NOW', last);
    const resolved = await resolveChain('chatgpt', 'NOW');
    expect(resolved?.hops.length).toBe(MAX_DEPTH);
    expect(resolved?.truncated).toBe(true);
    // 保留的是最近的一段
    expect(resolved?.hops[resolved.hops.length - 1].conversation.id).toBe(`H${MAX_DEPTH + 2}`);
  });

  it('新节点保留本轮 Markdown 原文、模式与计数，不保存消息数组', async () => {
    const exportedMarkdown = '# PREVIOUS ROUND\n\n原始内容';
    const snapshot: ContinuationHop = {
      conversation: conv('A'),
      messages: [],
      annotations: [],
      capturedAt: 1,
      exportedMarkdown,
      mode: 'summary',
      stats: { messages: 3, annotations: 2, user: 2, assistant: 1 },
    };
    const nodeId = await recordExport({
      parentNodeId: null,
      hop: snapshot,
      filename: 'A_完整上下文_2026-11-30.md',
    });

    const resolved = await resolveFromNode(nodeId);
    expect(resolved).not.toBeNull();
    const restored = resolved!.hops[0];
    expect(restored.exportedMarkdown).toBe(exportedMarkdown);
    expect(restored.mode).toBe('summary');
    expect(restored.stats).toEqual({ messages: 3, annotations: 2, user: 2, assistant: 1 });
    expect(Array.isArray(restored.messages)).toBe(true);
    expect(Array.isArray(restored.annotations)).toBe(true);
  });

  it('超长段落只保留批注，标记 omitted', async () => {
    const huge = 'x'.repeat(3 * 1024 * 1024 + 16);
    const nodeId = await recordExport({
      parentNodeId: null,
      hop: { ...hop('A'), messages: [msg('A', 'm1', 'assistant', huge)] },
      filename: 'A.md',
    });
    const state = await loadChainState();
    expect(state.nodes[nodeId].hop.omitted).toBe(true);
    expect(state.nodes[nodeId].hop.messages).toHaveLength(0);
  });

  it('清空后不再有任何节点与绑定', async () => {
    const a = await recordExport({ parentNodeId: null, hop: hop('A'), filename: 'A.md' });
    await bind('chatgpt', 'B', a);
    await clearChainState();
    expect(store.has('aidn:chain')).toBe(false);
    expect(await resolveChain('chatgpt', 'B')).toBeNull();
    expect(bindKey('chatgpt', 'B')).toBe('chatgpt:B');
  });

  it('存储不可用时静默降级，不抛错', async () => {
    Object.defineProperty(globalThis, 'chrome', { configurable: true, value: undefined });
    const nodeId = await recordExport({ parentNodeId: null, hop: hop('A'), filename: 'A.md' });
    expect(nodeId).toBeTruthy();
    expect(await resolveChain('chatgpt', 'B')).toBeNull();
    expect(await loadChainState()).toMatchObject({ version: 1, nodes: {}, binds: {} });
  });
});
