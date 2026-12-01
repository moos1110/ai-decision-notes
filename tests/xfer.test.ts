import { beforeEach, describe, expect, it } from 'vitest';
import { ATTACH_TARGETS } from '../src/adapters/targets';
import { claim, put, sweep, validateTarget } from '../src/background/xfer';

const target = ATTACH_TARGETS.find((item) => item.id === 'deepseek')!;
const store = new Map<string, unknown>();

function fakeSession() {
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
    value: { storage: { session: fakeSession() } },
  });
});

describe('跨 AI 载荷中转', () => {
  it('按 tabId 存取、一次性认领', async () => {
    expect((await put(7, { filename: '上下文.md', content: '# 上下文', target })).ok).toBe(true);
    const first = await claim(7, 'https://chat.deepseek.com/');
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.payload.filename).toBe('上下文.md');
    expect(first.payload.content).toBe('# 上下文');

    const second = await claim(7, 'https://chat.deepseek.com/');
    expect(second).toMatchObject({ ok: false, reason: 'missing' });
  });

  it('TTL 过期与来源 host 校验', async () => {
    await put(8, { filename: 'a.md', content: 'a', target, createdAt: Date.now() - 6 * 60 * 1000 });
    expect(await claim(8, 'https://chat.deepseek.com/')).toMatchObject({ ok: false, reason: 'expired' });

    await put(9, { filename: 'b.md', content: 'b', target });
    expect(await claim(9, 'https://gemini.google.com/')).toMatchObject({
      ok: false,
      reason: 'origin-mismatch',
    });
  });

  it('超过 4MB 拒绝', async () => {
    const big = 'x'.repeat(4 * 1024 * 1024 + 1);
    expect(await put(10, { filename: 'big.md', content: big, target })).toMatchObject({
      ok: false,
      reason: 'too-large',
    });
  });

  it('sweep 清理过期条目', async () => {
    await put(11, { filename: 'old.md', content: 'old', target, createdAt: Date.now() - 6 * 60 * 1000 });
    await put(12, { filename: 'new.md', content: 'new', target });
    await sweep();
    expect(store.has('aidn:xfer:tab:11')).toBe(false);
    expect(store.has('aidn:xfer:tab:12')).toBe(true);
  });

  it('接续链 ID 跨标签页透传，非法值直接忽略', async () => {
    await put(13, { filename: 'a.md', content: 'a', target, lineageId: 'chain_1' });
    const claimed = await claim(13, 'https://chat.deepseek.com/');
    expect(claimed.ok).toBe(true);
    if (!claimed.ok) return;
    expect(claimed.payload.lineageId).toBe('chain_1');

    await put(14, { filename: 'b.md', content: 'b', target, lineageId: 123 as unknown as string });
    const second = await claim(14, 'https://chat.deepseek.com/');
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.payload.lineageId).toBeUndefined();
  });

  it('目标与来源白名单校验', () => {
    expect(validateTarget('deepseek', 'https://chatgpt.com/c/x')).toMatchObject({ ok: true });
    expect(validateTarget('unknown', 'https://chatgpt.com/c/x')).toMatchObject({
      ok: false,
      reason: 'unsupported-target',
    });
    expect(validateTarget('deepseek', 'https://evil.example/')).toMatchObject({
      ok: false,
      reason: 'forbidden-source',
    });
  });
});
