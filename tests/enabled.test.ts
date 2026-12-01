import { beforeEach, describe, expect, it } from 'vitest';
import { loadEnabled, saveEnabled } from '../src/storage/enabled';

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
  };
}

beforeEach(() => {
  store.clear();
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: { storage: { local: fakeLocal() } },
  });
});

describe('全局启用开关', () => {
  it('首次使用缺省为启用', async () => {
    expect(await loadEnabled()).toBe(true);
  });

  it('保存关闭后可读回 false，再次开启恢复 true', async () => {
    expect(await saveEnabled(false)).toBe(true);
    expect(await loadEnabled()).toBe(false);

    expect(await saveEnabled(true)).toBe(true);
    expect(await loadEnabled()).toBe(true);
  });

  it('扩展上下文不可用时按启用处理', async () => {
    Object.defineProperty(globalThis, 'chrome', { configurable: true, value: undefined });
    expect(await loadEnabled()).toBe(true);
    expect(await saveEnabled(false)).toBe(false);
  });
});
