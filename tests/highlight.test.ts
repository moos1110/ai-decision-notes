import { beforeEach, describe, expect, it } from 'vitest';
import type { PlatformAdapter } from '../src/adapters/types';
import { HighlightPainter } from '../src/content/highlight/painter';
import { anchorFromQuote } from '../src/core/anchor';
import type { Annotation } from '../src/shared/types';

class FakeHighlight {
  ranges: Range[];

  constructor(...ranges: Range[]) {
    this.ranges = ranges;
  }
}

function installStubs() {
  const registry = new Map<string, FakeHighlight>();
  (globalThis as unknown as { Highlight: unknown }).Highlight = FakeHighlight;
  const css = ((globalThis as unknown as { CSS?: Record<string, unknown> }).CSS ?? {}) as Record<string, unknown>;
  css.highlights = registry;
  (globalThis as unknown as { CSS: unknown }).CSS = css;
  return registry;
}

function buildAdapter(): { adapter: PlatformAdapter; root: HTMLElement } {
  document.body.innerHTML = `
    <div class="thread-scroll-container">
      <div data-markdown-text-style="assistant-message" id="body">
        <p>第一段：建议采用 PostgreSQL 作为主数据库。</p>
        <p>第二段：Redis 作为缓存。</p>
      </div>
    </div>
  `;
  const root = document.getElementById('body') as HTMLElement;
  const adapter = {
    getMessageUnits: () => [
      {
        id: 'm1',
        role: 'assistant',
        index: 0,
        order: 0,
        element: root,
        contentElement: root,
        streaming: false,
      },
    ],
    getScrollContainer: () => null,
    findMessageElement: (id: string) => (id === 'm1' ? root : null),
  } as unknown as PlatformAdapter;
  return { adapter, root };
}

function makeAnnotation(quote: string, attitude: Annotation['attitude'], root: HTMLElement): Annotation {
  const anchor = anchorFromQuote(root, 'm1', quote);
  return {
    id: `a-${attitude}`,
    conversationId: 'c',
    platform: 'chatgpt',
    messageId: 'm1',
    messageIndex: 0,
    quote,
    anchor: anchor ?? undefined,
    attitude,
    note: '',
    refined: '',
    sourceUrl: '',
    createdAt: 0,
    updatedAt: 0,
    active: true,
    history: [],
  };
}

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('网页高亮绘制', () => {
  it('按态度分别注册 Highlight，范围数量正确', () => {
    const registry = installStubs();
    const { adapter, root } = buildAdapter();
    const painter = new HighlightPainter(adapter);

    painter.setAnnotations([
      makeAnnotation('PostgreSQL 作为主数据库', 'accept', root),
      makeAnnotation('Redis 作为缓存', 'ok', root),
    ]);
    painter.refresh(true);

    expect((registry.get('aidn-hl-accept') as FakeHighlight).ranges).toHaveLength(1);
    expect((registry.get('aidn-hl-ok') as FakeHighlight).ranges).toHaveLength(1);
    expect(registry.has('aidn-hl-reject')).toBe(false);
  });

  it('关闭标记后清空全部注册', () => {
    const registry = installStubs();
    const { adapter, root } = buildAdapter();
    const painter = new HighlightPainter(adapter);
    painter.setAnnotations([makeAnnotation('PostgreSQL 作为主数据库', 'accept', root)]);
    painter.refresh(true);
    expect(registry.size).toBe(1);

    painter.setMode('off');
    expect(registry.size).toBe(0);
  });

  it('缺少锚点的旧标注不报错也不绘制', () => {
    const registry = installStubs();
    const { adapter, root } = buildAdapter();
    const painter = new HighlightPainter(adapter);
    const legacy = { ...makeAnnotation('PostgreSQL 作为主数据库', 'accept', root), anchor: undefined };
    painter.setAnnotations([legacy]);
    expect(() => painter.refresh(true)).not.toThrow();
    expect(registry.size).toBe(0);
  });

  it('消息不在 DOM 中时跳过该条', () => {
    const registry = installStubs();
    const { adapter, root } = buildAdapter();
    const painter = new HighlightPainter(adapter);
    const annotation = makeAnnotation('PostgreSQL 作为主数据库', 'accept', root);
    painter.setAnnotations([{ ...annotation, messageId: 'missing' }]);
    painter.refresh(true);
    expect(registry.size).toBe(0);
  });

  it('suspend 会清空注册，切换对话时不残留标记', () => {
    const registry = installStubs();
    const { adapter, root } = buildAdapter();
    const painter = new HighlightPainter(adapter);
    painter.setAnnotations([makeAnnotation('PostgreSQL 作为主数据库', 'accept', root)]);
    painter.refresh(true);
    expect(registry.size).toBe(1);

    painter.suspend();
    expect(registry.size).toBe(0);
  });

  it('相同标注重复刷新不会重复注册', () => {
    const registry = installStubs();
    const { adapter, root } = buildAdapter();
    const painter = new HighlightPainter(adapter);
    painter.setAnnotations([makeAnnotation('Redis 作为缓存', 'discuss', root)]);
    painter.refresh(true);
    const first = registry.get('aidn-hl-discuss') as FakeHighlight;
    painter.refresh();
    expect((registry.get('aidn-hl-discuss') as FakeHighlight).ranges).toHaveLength(first.ranges.length);
  });
});
