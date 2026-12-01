import { describe, expect, it } from 'vitest';
import { assessCompleteness, diffForPersist, inferStep, mergeMessages, sortMessages } from '../src/core/collector';
import type { ChatMessage, HarvestedMessage, Role } from '../src/shared/types';

function chat(id: string, index: number, role: Role = 'assistant'): ChatMessage {
  return {
    key: `c|${id}`,
    id,
    conversationId: 'c',
    platform: 'chatgpt',
    role,
    index,
    order: index,
    markdown: `内容 ${id}`,
    streaming: false,
    attachments: 0,
    updatedAt: 0,
  };
}

function harvested(id: string, index: number, role: Role = 'assistant'): HarvestedMessage {
  return {
    id,
    role,
    index,
    order: index,
    markdown: `内容 ${id}`,
    streaming: false,
    attachments: 0,
    element: document.createElement('div'),
  };
}

describe('消息合并与排序', () => {
  it('DOM 新版本覆盖缓存，缓存中独有的消息保留', () => {
    const cached = [chat('m1', 0), chat('m2', 2)];
    const fresh = [{ ...chat('m2', 2), markdown: '更新后的内容' }, chat('m3', 3, 'user')];
    const { merged, fromCache } = mergeMessages(cached, fresh);
    expect(merged.map((m) => m.id)).toEqual(['m1', 'm2', 'm3']);
    expect(merged[1].markdown).toBe('更新后的内容');
    expect(fromCache).toBe(1);
  });

  it('序号缺失时回退到 DOM 顺序', () => {
    const list = sortMessages([chat('b', -1), chat('a', 2), chat('c', 0)]);
    expect(list.map((m) => m.id)).toEqual(['c', 'a', 'b']);
  });
});

describe('聊天记录完整性判定', () => {
  const emptyScroll = null;

  it('从 0 开始且序号连续时视为完整', () => {
    const dom = [harvested('m1', 0, 'user'), harvested('m2', 2)];
    const report = assessCompleteness({
      domMessages: dom,
      merged: dom.map((m) => chat(m.id, m.index, m.role)),
      fromCache: 0,
      scrollEl: emptyScroll,
      streaming: false,
    });
    expect(report.complete).toBe(true);
    expect(report.reasons).toHaveLength(0);
    expect(report.minIndex).toBe(0);
    expect(report.assistantCount).toBe(1);
  });

  it('最早消息序号不为 0 时判定不完整并说明原因', () => {
    const dom = [harvested('m5', 5, 'user'), harvested('m6', 7)];
    const report = assessCompleteness({
      domMessages: dom,
      merged: dom.map((m) => chat(m.id, m.index, m.role)),
      fromCache: 0,
      scrollEl: emptyScroll,
      streaming: false,
    });
    expect(report.complete).toBe(false);
    expect(report.reasons[0]).toContain('更早的消息未加载');
    expect(report.missing).toBeGreaterThan(0);
  });

  it('检测中间序号缺口', () => {
    const dom = [harvested('m1', 0, 'user'), harvested('m2', 2), harvested('m3', 9)];
    const report = assessCompleteness({
      domMessages: dom,
      merged: dom.map((m) => chat(m.id, m.index, m.role)),
      fromCache: 0,
      scrollEl: emptyScroll,
      streaming: false,
    });
    expect(report.indexGap).toBe(true);
    expect(report.complete).toBe(false);
    expect(report.reasons.some((r) => r.includes('序号不连续'))).toBe(true);
  });

  it('生成中的回复会阻止「完整」判定', () => {
    const dom = [harvested('m1', 0, 'user'), harvested('m2', 2)];
    const report = assessCompleteness({
      domMessages: dom,
      merged: dom.map((m) => chat(m.id, m.index, m.role)),
      fromCache: 0,
      scrollEl: emptyScroll,
      streaming: true,
    });
    expect(report.complete).toBe(false);
    expect(report.reasons.some((r) => r.includes('仍在生成中'))).toBe(true);
  });

  it('缓存补齐了更早消息时仍可判定完整，并提示来源', () => {
    const dom = [harvested('m3', 3, 'user'), harvested('m4', 5)];
    const merged = [chat('m1', 0, 'user'), chat('m2', 2), chat('m3', 3, 'user'), chat('m4', 5)];
    const report = assessCompleteness({
      domMessages: dom,
      merged,
      fromCache: 2,
      scrollEl: emptyScroll,
      streaming: false,
    });
    expect(report.complete).toBe(true);
    expect(report.reasons.some((r) => r.includes('本地缓存'))).toBe(true);
  });

  it('空会话不宣称完整', () => {
    const report = assessCompleteness({
      domMessages: [],
      merged: [],
      fromCache: 0,
      scrollEl: emptyScroll,
      streaming: false,
    });
    expect(report.complete).toBe(false);
    expect(report.reasons[0]).toContain('尚未采集到任何聊天消息');
  });
});

describe('差异落库', () => {
  it('内容未变化时不重复写入', () => {
    const previous = new Map<string, string>();
    const first = [chat('m1', 0), chat('m2', 2)];
    expect(diffForPersist(previous, first)).toHaveLength(2);
    expect(diffForPersist(previous, first)).toHaveLength(0);
  });

  it('正文变化 / 流式状态 / 附件数都会触发写入', () => {
    const previous = new Map<string, string>();
    const base = [chat('m1', 0)];
    diffForPersist(previous, base);

    expect(diffForPersist(previous, [{ ...base[0], markdown: '更长的正文内容' }])).toHaveLength(1);
    expect(diffForPersist(previous, [{ ...base[0], markdown: '更长的正文内容', streaming: true }])).toHaveLength(1);
    expect(
      diffForPersist(previous, [{ ...base[0], markdown: '更长的正文内容', streaming: true, attachments: 2 }]),
    ).toHaveLength(1);
  });
});

describe('序号步长推断', () => {
  it('识别 ChatGPT 的间隔序号', () => {
    expect(inferStep([0, 2, 3, 5])).toBe(2);
    expect(inferStep([0, 1, 2, 3])).toBe(1);
  });
});
