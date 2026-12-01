import type { ConversationSummary } from '../storage/repository';

export type DataFilter = 'all' | 'summary' | 'cache';

export type DataSort = 'updated-desc' | 'updated-asc' | 'annotations-desc' | 'messages-desc';

/** updatedAt 为 null 的行（只有缓冲、从未标注）一律排在最后 */
function compareUpdatedDesc(a: ConversationSummary, b: ConversationSummary): number {
  if (a.updatedAt === null && b.updatedAt === null) return 0;
  if (a.updatedAt === null) return 1;
  if (b.updatedAt === null) return -1;
  return b.updatedAt - a.updatedAt;
}

function compareUpdatedAsc(a: ConversationSummary, b: ConversationSummary): number {
  if (a.updatedAt === null && b.updatedAt === null) return 0;
  if (a.updatedAt === null) return 1;
  if (b.updatedAt === null) return -1;
  return a.updatedAt - b.updatedAt;
}

function matchesFilter(row: ConversationSummary, filter: DataFilter): boolean {
  if (filter === 'summary') return row.annotationCount > 0;
  if (filter === 'cache') return row.annotationCount === 0 && row.messageCount > 0;
  return true;
}

/**
 * 数据管理的检索 / 筛选 / 排序（纯函数，便于单测）。
 * 搜索对 title 与 id 做大小写不敏感的片段匹配。
 */
export function filterAndSortConversations(
  rows: ConversationSummary[],
  query: string,
  filter: DataFilter,
  sort: DataSort,
): ConversationSummary[] {
  const keyword = query.trim().toLowerCase();
  const result = rows.filter((row) => {
    if (!matchesFilter(row, filter)) return false;
    if (!keyword) return true;
    return row.title.toLowerCase().includes(keyword) || row.id.toLowerCase().includes(keyword);
  });

  result.sort((a, b) => {
    if (sort === 'updated-asc') return compareUpdatedAsc(a, b);
    if (sort === 'annotations-desc') {
      if (a.annotationCount !== b.annotationCount) return b.annotationCount - a.annotationCount;
      return compareUpdatedDesc(a, b);
    }
    if (sort === 'messages-desc') {
      if (a.messageCount !== b.messageCount) return b.messageCount - a.messageCount;
      return compareUpdatedDesc(a, b);
    }
    return compareUpdatedDesc(a, b);
  });

  return result;
}
