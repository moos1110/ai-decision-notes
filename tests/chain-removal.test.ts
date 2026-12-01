import { beforeEach, describe, expect, it } from 'vitest';
import {
  bind,
  deleteChainNodesForConversation,
  loadChainState,
  recordExport,
  resolveChain,
  resolveFromNode,
} from '../src/storage/chain';
import type { ChatMessage, ContinuationHop, Conversation } from '../src/shared/types';

const store = new Map<string, unknown>();
let failWrites = false;

function fakeLocal() {
  return {
    async get(keys: string | string[] | null) {
      if (keys === null) return Object.fromEntries(store);
      const list = Array.isArray(keys) ? keys : [keys];
      return Object.fromEntries(list.filter((key) => store.has(key)).map((key) => [key, store.get(key)]));
    },
    async set(items: Record<string, unknown>) {
      if (failWrites) throw new Error('quota exceeded');
      Object.entries(items).forEach(([key, value]) => store.set(key, value));
    },
    async remove(keys: string | string[]) {
      (Array.isArray(keys) ? keys : [keys]).forEach((key) => store.delete(key));
    },
  };
}

beforeEach(() => {
  store.clear();
  failWrites = false;
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: { storage: { local: fakeLocal() } },
  });
});

function conv(id: string): Conversation {
  return {
    id,
    platform: 'chatgpt',
    title: `对话 ${id}`,
    url: `https://chatgpt.com/c/${id}`,
    createdAt: 1,
    updatedAt: 2,
  };
}

function hop(id: string): ContinuationHop {
  const message: ChatMessage = {
    key: `${id}|m1`,
    id: 'm1',
    conversationId: id,
    platform: 'chatgpt',
    role: 'assistant',
    index: 0,
    order: 0,
    markdown: `正文 ${id}`,
    streaming: false,
    attachments: 0,
    updatedAt: 1,
  };
  return { conversation: conv(id), messages: [message], annotations: [], capturedAt: 1 };
}

/** A → B → C 三段，返回各节点 id */
async function buildChain() {
  const a = await recordExport({ parentNodeId: null, hop: hop('A'), filename: 'A_完整上下文_2026-11-19.md' });
  const b = await recordExport({ parentNodeId: a, hop: hop('B'), filename: 'B_完整上下文_2026-11-20.md' });
  const c = await recordExport({ parentNodeId: b, hop: hop('C'), filename: 'C_完整上下文_2026-11-21.md' });
  return { a, b, c };
}

describe('按会话删除接续链节点', () => {
  it('删除中间会话后，下游链跳到更早一段而不是整条消失', async () => {
    const { b, c } = await buildChain();
    // D 接续自 C（绑在 C 的节点上），所以 D 的链是 A → B → C
    await bind('chatgpt', 'D', c);
    expect((await resolveChain('chatgpt', 'D'))?.hops.map((item) => item.conversation.id)).toEqual(['A', 'B', 'C']);

    const removal = await deleteChainNodesForConversation('chatgpt', 'B');
    expect(removal).toMatchObject({ removed: 1, dropped: 0, saved: true });

    const resolved = await resolveChain('chatgpt', 'D');
    expect(resolved?.hops.map((item) => item.conversation.id)).toEqual(['A', 'C']);
    expect(resolved?.truncated).toBe(false);
    expect(resolved?.nodeId).toBe(c);
    // B 的节点确实被删了
    expect((await loadChainState()).nodes[b]).toBeUndefined();
  });

  it('绑定直接指向被删节点时，改接到最近幸存祖先', async () => {
    const { a, b } = await buildChain();
    // E 接续自 B，链是 A → B
    await bind('chatgpt', 'E', b);

    const removal = await deleteChainNodesForConversation('chatgpt', 'B');
    expect(removal).toMatchObject({ removed: 1, rebound: 1, dropped: 0, saved: true });

    const resolved = await resolveChain('chatgpt', 'E');
    expect(resolved?.nodeId).toBe(a);
    expect(resolved?.hops.map((item) => item.conversation.id)).toEqual(['A']);
  });

  it('从被删节点的子节点回溯也会跳过整段', async () => {
    const { c } = await buildChain();
    await deleteChainNodesForConversation('chatgpt', 'B');

    const fromC = await resolveFromNode(c);
    expect(fromC?.hops.map((item) => item.conversation.id)).toEqual(['A', 'C']);
    expect(fromC?.truncated).toBe(false);
  });

  it('首段被删时断开绑定，不残留坏绑定', async () => {
    const { a } = await buildChain();
    await bind('chatgpt', 'B', a);

    const removal = await deleteChainNodesForConversation('chatgpt', 'A');
    expect(removal).toMatchObject({ removed: 1, rebound: 0, dropped: 1, saved: true });
    expect(await resolveChain('chatgpt', 'B')).toBeNull();

    const state = await loadChainState();
    expect(Object.keys(state.binds)).toHaveLength(0);
  });

  it('同一会话多次导出的多个节点一并删除', async () => {
    const a = await recordExport({ parentNodeId: null, hop: hop('A'), filename: 'A.md' });
    const b1 = await recordExport({ parentNodeId: a, hop: hop('B'), filename: 'B1.md' });
    const b2 = await recordExport({ parentNodeId: a, hop: hop('B'), filename: 'B2.md' });
    await bind('chatgpt', 'C', b2);

    const removal = await deleteChainNodesForConversation('chatgpt', 'B');
    expect(removal.removed).toBe(2);

    const state = await loadChainState();
    expect(state.nodes[b1]).toBeUndefined();
    expect(state.nodes[b2]).toBeUndefined();

    const resolved = await resolveChain('chatgpt', 'C');
    expect(resolved?.hops.map((item) => item.conversation.id)).toEqual(['A']);
  });

  it('没有匹配节点时不写库、返回零值', async () => {
    await buildChain();
    const before = store.get('aidn:chain');
    const removal = await deleteChainNodesForConversation('chatgpt', '不存在');
    expect(removal).toEqual({ removed: 0, rebound: 0, dropped: 0, saved: true });
    expect(store.get('aidn:chain')).toBe(before);
  });

  it('写回失败时返回 saved:false 且不抛错', async () => {
    await buildChain();
    failWrites = true;
    const removal = await deleteChainNodesForConversation('chatgpt', 'B');
    expect(removal.saved).toBe(false);
    expect(removal.removed).toBe(1);
  });
});
