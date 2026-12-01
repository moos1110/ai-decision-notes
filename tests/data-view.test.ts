import { describe, expect, it } from 'vitest';
import { filterAndSortConversations } from '../src/content/data-view';
import type { ConversationSummary } from '../src/storage/repository';

const rows: ConversationSummary[] = [
  {
    id: 'conv-alpha',
    title: '修仙游戏设计',
    url: 'https://chatgpt.com/c/conv-alpha',
    updatedAt: 3000,
    annotationCount: 3,
    messageCount: 10,
    hasRecord: true,
  },
  {
    id: 'conv-beta',
    title: 'React 性能优化',
    url: 'https://chatgpt.com/c/conv-beta',
    updatedAt: 1000,
    annotationCount: 1,
    messageCount: 20,
    hasRecord: true,
  },
  {
    id: 'conv-gamma',
    title: '',
    url: null,
    updatedAt: null,
    annotationCount: 0,
    messageCount: 5,
    hasRecord: false,
  },
  {
    id: 'conv-delta',
    title: '临时会话',
    url: 'https://chatgpt.com/c/conv-delta',
    updatedAt: 2000,
    annotationCount: 0,
    messageCount: 0,
    hasRecord: true,
  },
];

const ids = (list: ConversationSummary[]): string[] => list.map((row) => row.id);

describe('数据管理检索', () => {
  it('按标题片段搜索，大小写不敏感', () => {
    expect(ids(filterAndSortConversations(rows, '修仙', 'all', 'updated-desc'))).toEqual(['conv-alpha']);
    expect(ids(filterAndSortConversations(rows, 'react', 'all', 'updated-desc'))).toEqual(['conv-beta']);
  });

  it('按会话 ID 片段搜索', () => {
    expect(ids(filterAndSortConversations(rows, 'GAMMA', 'all', 'updated-desc'))).toEqual(['conv-gamma']);
  });

  it('空关键词返回全部，未命中的关键词返回空', () => {
    expect(filterAndSortConversations(rows, '   ', 'all', 'updated-desc')).toHaveLength(4);
    expect(filterAndSortConversations(rows, '不存在的会话', 'all', 'updated-desc')).toEqual([]);
  });
});

describe('数据管理筛选', () => {
  it('有摘要只保留 annotationCount > 0', () => {
    expect(ids(filterAndSortConversations(rows, '', 'summary', 'updated-desc'))).toEqual([
      'conv-alpha',
      'conv-beta',
    ]);
  });

  it('仅缓存只保留无摘要但有消息的会话', () => {
    expect(ids(filterAndSortConversations(rows, '', 'cache', 'updated-desc'))).toEqual(['conv-gamma']);
  });

  it('搜索与筛选叠加', () => {
    expect(ids(filterAndSortConversations(rows, 'react', 'summary', 'updated-desc'))).toEqual(['conv-beta']);
    expect(filterAndSortConversations(rows, 'react', 'cache', 'updated-desc')).toEqual([]);
  });
});

describe('数据管理排序', () => {
  it('最近更新 / 最早更新，null 一律排最后', () => {
    expect(ids(filterAndSortConversations(rows, '', 'all', 'updated-desc'))).toEqual([
      'conv-alpha',
      'conv-delta',
      'conv-beta',
      'conv-gamma',
    ]);
    expect(ids(filterAndSortConversations(rows, '', 'all', 'updated-asc'))).toEqual([
      'conv-beta',
      'conv-delta',
      'conv-alpha',
      'conv-gamma',
    ]);
  });

  it('摘要最多优先，相同摘要数按更新时间倒序', () => {
    expect(ids(filterAndSortConversations(rows, '', 'all', 'annotations-desc'))).toEqual([
      'conv-alpha',
      'conv-beta',
      'conv-delta',
      'conv-gamma',
    ]);
  });

  it('消息最多优先，null 时间同样排最后', () => {
    expect(ids(filterAndSortConversations(rows, '', 'all', 'messages-desc'))).toEqual([
      'conv-beta',
      'conv-alpha',
      'conv-gamma',
      'conv-delta',
    ]);
  });
});
