import { useEffect, useMemo, useRef, useState } from 'react';
import { ATTITUDES } from '../../shared/constants';
import type { Annotation } from '../../shared/types';
import type { ConversationSummary } from '../../storage/repository';
import { loadAnnotations } from '../../storage/repository';
import { filterAndSortConversations } from '../data-view';
import type { DataFilter, DataSort } from '../data-view';
import type { AppState, AppStore } from '../store';
import { useDialogFocus } from './useDialogFocus';

interface Props {
  state: AppState;
  store: AppStore;
}

type ConfirmScope =
  | { kind: 'annotation'; conversationId: string; annotationId: string }
  | { kind: 'annotations'; conversationId: string }
  | { kind: 'messages'; conversationId: string }
  | { kind: 'conversation'; conversationId: string }
  | { kind: 'all' };

const PAGE_SIZE = 20;

const FILTER_OPTIONS: { value: DataFilter; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'summary', label: '有摘要' },
  { value: 'cache', label: '仅缓存' },
];

const SORT_OPTIONS: { value: DataSort; label: string }[] = [
  { value: 'updated-desc', label: '最近更新' },
  { value: 'updated-asc', label: '最早更新' },
  { value: 'annotations-desc', label: '摘要最多' },
  { value: 'messages-desc', label: '消息最多' },
];

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

function timeLabel(ts: number | null): string {
  if (!ts) return '时间未知';
  const date = new Date(ts);
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value >= 10 || index === 0 ? Math.round(value) : value.toFixed(1)} ${units[index]}`;
}

function isPending(row: ConversationSummary): boolean {
  return row.id.startsWith('pending-');
}

function displayTitle(row: ConversationSummary): string {
  const title = row.title.trim();
  if (title) return title;
  return isPending(row) ? '临时会话' : '未命名会话';
}

function badgeOf(row: ConversationSummary): { kind: string; text: string } | null {
  if (row.annotationCount > 0) return { kind: 'summary', text: `${row.annotationCount} 摘要` };
  if (row.messageCount > 0) return { kind: 'cache', text: '仅缓存' };
  return { kind: 'plain', text: '空会话' };
}

/**
 * 数据管理：只列出会话与条数，展开时才读取该会话的摘要。
 * 任何路径都不读取 messages 正文（markdown 体积占整体 95%+）。
 */
export function DataDialog({ state, store }: Props) {
  const dialogRef = useDialogFocus<HTMLDivElement>();
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ id: string; items: Annotation[] } | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [visible, setVisible] = useState(PAGE_SIZE);
  const [confirm, setConfirm] = useState<{ key: string; scope: ConfirmScope } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<DataFilter>('all');
  const [sort, setSort] = useState<DataSort>('updated-desc');
  const previewSeq = useRef(0);

  const rows = state.data.rows;
  const filtered = useMemo(
    () => filterAndSortConversations(rows, query, filter, sort),
    [rows, query, filter, sort],
  );
  const totalAnnotations = rows.reduce((sum, row) => sum + row.annotationCount, 0);
  const totalMessages = rows.reduce((sum, row) => sum + row.messageCount, 0);
  const usage = state.data.usage;

  const loadPreview = async (conversationId: string) => {
    const seq = previewSeq.current + 1;
    previewSeq.current = seq;
    setPreviewLoading(true);
    setPreviewError(null);
    try {
      const items = await loadAnnotations(conversationId);
      if (previewSeq.current !== seq) return;
      setPreview({ id: conversationId, items });
    } catch (error) {
      if (previewSeq.current !== seq) return;
      setPreviewError((error as Error).message || '读取摘要失败');
    } finally {
      if (previewSeq.current === seq) setPreviewLoading(false);
    }
  };

  const toggleRow = (conversationId: string) => {
    setConfirm(null);
    if (expandedId === conversationId) {
      setExpandedId(null);
      setPreview(null);
      previewSeq.current += 1;
      return;
    }
    setExpandedId(conversationId);
    setVisible(PAGE_SIZE);
    setPreview(null);
    void loadPreview(conversationId);
  };

  // 列表刷新或被筛选掉后展开项可能不存在：自动收起，避免停在空壳上
  useEffect(() => {
    if (!expandedId) return;
    if (filtered.some((row) => row.id === expandedId)) return;
    setExpandedId(null);
    setPreview(null);
  }, [filtered, expandedId]);

  const runAction = async (scope: ConfirmScope, key: string) => {
    setBusy(key);
    try {
      let ok = true;
      if (scope.kind === 'all') await store.clearAll();
      else if (scope.kind === 'annotation') ok = await store.deleteSummary(scope.conversationId, scope.annotationId);
      else if (scope.kind === 'annotations') ok = await store.deleteConversationSummaries(scope.conversationId);
      else if (scope.kind === 'messages') ok = await store.deleteConversationMessages(scope.conversationId);
      else ok = await store.deleteConversationData(scope.conversationId);

      if (ok && expandedId) {
        if (scope.kind === 'all' || (scope.kind === 'conversation' && scope.conversationId === expandedId)) {
          setExpandedId(null);
          setPreview(null);
        } else if (scope.kind !== 'conversation') {
          await loadPreview(expandedId);
        }
      }
    } finally {
      setBusy(null);
      setConfirm(null);
    }
  };

  const isConfirming = (key: string): boolean => confirm?.key === key;

  /** 行内二次确认：项目里没有 window.confirm，删除一律按钮原地替换 */
  const actionButton = (options: {
    actionKey: string;
    scope: ConfirmScope;
    label: string;
    confirmLabel: string;
    title?: string;
    danger?: boolean;
    small?: boolean;
    /** 删除保护开启时：第一次点击直接执行，不再二次确认 */
    immediate?: boolean;
  }) => {
    const cls = options.small
      ? `aidn-action${options.danger ? ' aidn-action--danger' : ''}`
      : `aidn-btn${options.danger ? ' aidn-btn--danger' : ''}`;
    if (!isConfirming(options.actionKey)) {
      return (
        <button
          type="button"
          className={cls}
          title={options.title}
          disabled={busy !== null}
          onClick={() =>
            options.immediate
              ? void runAction(options.scope, options.actionKey)
              : setConfirm({ key: options.actionKey, scope: options.scope })
          }
        >
          {options.label}
        </button>
      );
    }
    const running = busy === options.actionKey;
    return (
      <>
        <button
          type="button"
          className={cls}
          disabled={running}
          onClick={() => void runAction(options.scope, options.actionKey)}
        >
          {running ? '删除中…' : options.confirmLabel}
        </button>
        <button type="button" className={cls} disabled={running} onClick={() => setConfirm(null)}>
          取消
        </button>
      </>
    );
  };

  return (
    <div
      className="aidn-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) store.closeData();
      }}
    >
      <div
        className="aidn-dialog aidn-dialog--wide"
        role="dialog"
        aria-modal="true"
        aria-label="数据管理"
        ref={dialogRef}
        tabIndex={-1}
      >
        <div className="aidn-dialog__head">
          <div>
            <div className="aidn-dialog__title">数据管理</div>
            <div className="aidn-hint">
              当前站点：{state.platformName} · 仅本机保存
            </div>
          </div>
          <button type="button" className="aidn-icon-btn aidn-dialog__close" onClick={() => store.closeData()} aria-label="关闭">
            ×
          </button>
        </div>

        <div className="aidn-dialog__body">
          <div className="aidn-data-stats aidn-data-summary">
            <div className="aidn-data-stat" data-kind="conversations">
              <strong>{rows.length}</strong>
              <span>本地会话</span>
            </div>
            <div className="aidn-data-stat" data-kind="annotations">
              <strong>{totalAnnotations}</strong>
              <span>摘要</span>
            </div>
            <div className="aidn-data-stat" data-kind="messages">
              <strong>{totalMessages}</strong>
              <span>缓存消息</span>
            </div>
            {usage && usage.usage > 0 ? (
              <div className="aidn-data-stat" data-kind="usage">
                <strong>{formatBytes(usage.usage)}</strong>
                <span>站点占用</span>
              </div>
            ) : null}
          </div>
          <div className="aidn-hint">
            {state.data.loading && rows.length ? '刷新中… · ' : ''}
            {usage && usage.usage > 0 ? '站点占用含网页自身缓存 · ' : ''}
            列表只读取摘要与条数。
          </div>

          <div className="aidn-data-toolbar">
            <div className="aidn-data-search">
              <input
                type="text"
                value={query}
                placeholder="搜索标题或会话 ID"
                aria-label="搜索标题或会话 ID"
                onChange={(event) => setQuery(event.target.value)}
              />
              {query ? (
                <button
                  type="button"
                  className="aidn-data-search__clear"
                  aria-label="清除搜索"
                  onClick={() => setQuery('')}
                >
                  ×
                </button>
              ) : null}
            </div>
            <div className="aidn-data-filter" role="group" aria-label="按摘要筛选">
              {FILTER_OPTIONS.map((item) => (
                <button
                  key={item.value}
                  type="button"
                  data-active={filter === item.value ? 'true' : 'false'}
                  onClick={() => setFilter(item.value)}
                >
                  {item.label}
                </button>
              ))}
            </div>
            <select
              className="aidn-data-sort"
              value={sort}
              aria-label="排序方式"
              onChange={(event) => setSort(event.target.value as DataSort)}
            >
              {SORT_OPTIONS.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </select>
            <span className="aidn-hint aidn-data-count">
              匹配 {filtered.length} / 共 {rows.length} 个会话
            </span>
          </div>

          {state.data.error ? (
            <div className="aidn-data-errorbox">
              <div className="aidn-data-error">{state.data.error}</div>
              <div className="aidn-row">
                <button type="button" className="aidn-btn" onClick={() => void store.refreshDataList()}>
                  重试
                </button>
              </div>
            </div>
          ) : null}

          {state.data.loading && !rows.length ? <div className="aidn-hint">正在读取本地数据…</div> : null}

          {!state.data.loading && !state.data.error && !rows.length ? (
            <div className="aidn-data-empty">
              当前站点还没有本地数据。
              <br />
              标注或浏览对话后会出现在这里。
            </div>
          ) : null}

          {rows.length && !filtered.length ? (
            <div className="aidn-data-empty">没有匹配的会话</div>
          ) : null}

          {filtered.length ? (
            <div className="aidn-data-list">
              {filtered.map((row) => {
                const expanded = expandedId === row.id;
                const badge = badgeOf(row);
                const current = row.id === state.conversationId;
                const items = preview?.id === row.id ? preview.items : [];
                return (
                  <section className="aidn-data-row" data-open={expanded} key={row.id}>
                    <div className="aidn-data-row__head">
                      <button
                        type="button"
                        className="aidn-data-row__toggle"
                        onClick={() => toggleRow(row.id)}
                        aria-expanded={expanded}
                      >
                        <span className="aidn-data-row__chevron" aria-hidden="true">
                          {expanded ? '▾' : '▸'}
                        </span>
                        {badge ? (
                          <span className="aidn-data-badge" data-kind={badge.kind}>
                            {badge.text}
                          </span>
                        ) : null}
                        {isPending(row) ? (
                          <span className="aidn-data-badge" data-kind="pending">
                            临时
                          </span>
                        ) : null}
                        <span className="aidn-data-row__title" title={row.title || row.id}>
                          {displayTitle(row)}
                          {row.title.trim() ? null : <span className="aidn-data-row__id"> #{row.id.slice(0, 8)}</span>}
                        </span>
                        <span className="aidn-data-row__meta">
                          {row.messageCount} 消息 · {timeLabel(row.updatedAt)}
                        </span>
                      </button>
                      {current ? (
                        <span className="aidn-data-badge" data-kind="current">
                          当前
                        </span>
                      ) : null}
                    </div>

                    {expanded ? (
                      <div className="aidn-data-row__body">
                        {previewLoading && !items.length ? <div className="aidn-hint">正在读取摘要…</div> : null}
                        {previewError ? <div className="aidn-data-error">{previewError}</div> : null}
                        {!previewLoading && !previewError && preview?.id === row.id && !items.length ? (
                          <div className="aidn-hint">这个会话还没有摘要。</div>
                        ) : null}

                        {items.slice(0, visible).map((item) => (
                          <div className="aidn-data-ann" key={item.id}>
                            <span className="aidn-data-ann__att" data-attitude={item.attitude}>
                              {ATTITUDES[item.attitude].icon} {ATTITUDES[item.attitude].label}
                            </span>
                            <div className="aidn-data-ann__main">
                              <div className="aidn-data-ann__quote">{item.quote}</div>
                              {item.note.trim() ? (
                                <div className="aidn-data-ann__note">备注：{item.note.trim()}</div>
                              ) : null}
                              {item.refined.trim() ? (
                                <div className="aidn-data-ann__note">整理：{item.refined.trim()}</div>
                              ) : null}
                            </div>
                            <div className="aidn-data-ann__side">
                              <span className="aidn-data-ann__time">{timeLabel(item.createdAt)}</span>
                              {current && item.messageId ? (
                                <button
                                  type="button"
                                  className="aidn-action"
                                  title="关闭数据管理并定位到这条回复"
                                  onClick={() => store.locateFromData(item.messageId)}
                                >
                                  定位
                                </button>
                              ) : null}
                              {actionButton({
                                actionKey: `ann:${item.id}`,
                                scope: { kind: 'annotation', conversationId: row.id, annotationId: item.id },
                                label: '删除',
                                confirmLabel: '确认删除',
                                title: '删除这条摘要',
                                danger: true,
                                small: true,
                                immediate: state.settings.undoDelete,
                              })}
                            </div>
                          </div>
                        ))}

                        {items.length > visible ? (
                          <button
                            type="button"
                            className="aidn-action aidn-data-more"
                            onClick={() => setVisible((value) => value + PAGE_SIZE)}
                          >
                            显示更多（已显示 {visible}/{items.length}）
                          </button>
                        ) : null}

                        <div className="aidn-data-actions">
                          {!current && row.url ? (
                            <button
                              type="button"
                              className="aidn-btn"
                              title="在当前标签页打开这个对话"
                              onClick={() => window.location.assign(row.url as string)}
                            >
                              打开对话
                            </button>
                          ) : null}
                          {actionButton({
                            actionKey: `anns:${row.id}`,
                            scope: { kind: 'annotations', conversationId: row.id },
                            label: '删除全部摘要',
                            confirmLabel: `确认删除 ${row.annotationCount} 条摘要`,
                            title: '只删摘要，保留消息缓存',
                          })}
                          {actionButton({
                            actionKey: `msgs:${row.id}`,
                            scope: { kind: 'messages', conversationId: row.id },
                            label: '删除消息缓存',
                            confirmLabel: `确认删除 ${row.messageCount} 条缓存`,
                            title: '只删消息缓存，保留摘要',
                          })}
                          {actionButton({
                            actionKey: `conv:${row.id}`,
                            scope: { kind: 'conversation', conversationId: row.id },
                            label: '删除整条会话',
                            confirmLabel: `确认删除整条会话（${row.annotationCount} 摘要 · ${row.messageCount} 消息）`,
                            title: '摘要、消息缓存、会话记录与接续链快照都会删除',
                            danger: true,
                          })}
                        </div>

                        {current ? (
                          <div className="aidn-data-warn">
                            当前对话：删除缓存后可能被重新采集，摘要不会恢复。
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </section>
                );
              })}
            </div>
          ) : null}

          <div className="aidn-danger-zone">
            <div className="aidn-section" style={{ marginTop: 0 }}>
              全部数据
            </div>
            <div className="aidn-hint">
              清除本站点的全部摘要、缓存与接续链，不可撤销。
            </div>
            <div className="aidn-row">
              {actionButton({
                actionKey: 'all',
                scope: { kind: 'all' },
                label: '清除全部本地数据',
                confirmLabel: '确认清除全部本地数据',
                danger: true,
              })}
            </div>
          </div>
        </div>

        <div className="aidn-dialog__foot">
          <span className="aidn-hint">删除仅影响本机缓存，不会改动网页上的对话内容。</span>
          <span className="aidn-dialog__spacer" />
          <button type="button" className="aidn-btn" onClick={() => store.openBackup()}>
            备份 / 恢复
          </button>
          <button type="button" className="aidn-btn" onClick={() => void store.refreshDataList()}>
            刷新
          </button>
          <button type="button" className="aidn-btn" onClick={() => store.closeData()}>
            关闭
          </button>
        </div>
      </div>
    </div>
  );
}
