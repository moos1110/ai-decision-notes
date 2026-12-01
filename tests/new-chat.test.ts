import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearPendingUpload,
  isExpired,
  peekPendingUpload,
  putPendingUpload,
  setUploadFiles,
  updatePendingUpload,
} from '../src/core/new-chat';
import type { PendingUpload } from '../src/shared/types';

const KEY = 'aidn:pending-upload';

function makePayload(overrides: Partial<PendingUpload> = {}): PendingUpload {
  return {
    filename: '测试_完整上下文_2026-11-23.md',
    content: '# 标题\n\n正文',
    createdAt: Date.now(),
    fromConversationId: 'conv-old',
    attempts: 0,
    ...overrides,
  };
}

beforeEach(() => {
  sessionStorage.clear();
});

describe('写入上传控件', () => {
  it('站点在 change 里清空 value 时仍判定写入成功（读回必须早于派发）', () => {
    const file = new File(['# x'], 'a.md', { type: 'text/markdown' });
    const files = { 0: file, length: 1, item: (index: number) => (index === 0 ? file : null) } as unknown as FileList;
    const original = (globalThis as Record<string, unknown>).DataTransfer;

    class FakeDataTransfer {
      items = { add: () => undefined };
      get files(): FileList {
        return files;
      }
    }

    Object.defineProperty(globalThis, 'DataTransfer', {
      configurable: true,
      writable: true,
      value: FakeDataTransfer,
    });

    try {
      const input = document.createElement('input');
      input.type = 'file';
      let stored: FileList | null = null;
      Object.defineProperty(input, 'files', {
        configurable: true,
        get: () => stored,
        set: (value: FileList | null) => {
          stored = value;
        },
      });
      // 真实站点行为：读到文件后把 value 清空
      input.addEventListener('change', () => {
        stored = null;
      });

      expect(setUploadFiles(input, file)).toBe('ok');
      expect(stored).toBeNull();
    } finally {
      Object.defineProperty(globalThis, 'DataTransfer', {
        configurable: true,
        writable: true,
        value: original,
      });
    }
  });
});

describe('待挂载载荷', () => {
  it('写入后可以 peek 到，且 peek 不删除', () => {
    const payload = makePayload();
    putPendingUpload(payload);

    expect(peekPendingUpload()?.filename).toBe(payload.filename);
    expect(peekPendingUpload()?.content).toBe(payload.content);
    expect(sessionStorage.getItem(KEY)).not.toBeNull();
  });

  it('只有 clear 才真正删除', () => {
    putPendingUpload(makePayload());
    clearPendingUpload();
    expect(peekPendingUpload()).toBeNull();
  });

  it('失败后可以累加重试次数与错误原因', () => {
    putPendingUpload(makePayload());
    updatePendingUpload({ attempts: 1, lastError: '附件未出现' });
    const updated = peekPendingUpload();
    expect(updated?.attempts).toBe(1);
    expect(updated?.lastError).toBe('附件未出现');
    expect(updated?.filename).toBe('测试_完整上下文_2026-11-23.md');
  });

  it('超过 10 分钟判为过期，但内容仍保留供手动下载', () => {
    putPendingUpload(makePayload({ createdAt: Date.now() - 11 * 60 * 1000 }));
    const payload = peekPendingUpload();
    expect(payload).not.toBeNull();
    expect(isExpired(payload as PendingUpload)).toBe(true);
  });

  it('接续链 ID 随载荷一起接力', () => {
    putPendingUpload(makePayload({ lineageId: 'chain_abc' }));
    expect(peekPendingUpload()?.lineageId).toBe('chain_abc');
    updatePendingUpload({ attempts: 1 });
    expect(peekPendingUpload()?.lineageId).toBe('chain_abc');
  });

  it('损坏的数据不会抛错', () => {
    sessionStorage.setItem(KEY, '{not json');
    expect(peekPendingUpload()).toBeNull();
  });

  it('缺少文件名的数据被忽略', () => {
    sessionStorage.setItem(KEY, JSON.stringify({ content: 'x', createdAt: Date.now() }));
    expect(peekPendingUpload()).toBeNull();
  });
});
