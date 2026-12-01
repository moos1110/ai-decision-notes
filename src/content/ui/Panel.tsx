import { useEffect, useMemo, useRef } from 'react';
import { ATTITUDE_ORDER, ATTITUDES } from '../../shared/constants';
import type { Annotation, Attitude } from '../../shared/types';
import { countByAttitude } from '../../shared/utils';
import type { AppState, AppStore } from '../store';
import { AnnotationCard } from './Card';
import { AttachNoticeBar } from './AttachNotice';
import { ChainBar } from './ChainBar';
import { SortMenu } from './SortMenu';

interface Props {
  state: AppState;
  store: AppStore;
}

function matches(annotation: Annotation, query: string): boolean {
  if (!query) return true;
  const q = query.toLowerCase();
  return (
    annotation.quote.toLowerCase().includes(q) ||
    annotation.note.toLowerCase().includes(q) ||
    annotation.refined.toLowerCase().includes(q)
  );
}

/** 收起条与面板外挂把手共用同一份内容，避免两处文案、字号、计数漂移 */
function RailFace({ count }: { count: number }) {
  return (
    <>
      <span aria-hidden="true">◧</span>
      <span className="aidn-rail__count">{count}</span>
      <span className="aidn-rail__text">决策摘要</span>
    </>
  );
}

export function Panel({ state, store }: Props) {
  const counts = useMemo(() => countByAttitude(state.annotations), [state.annotations]);
  const resizing = useRef(false);
  const lastWidth = useRef(state.width);
  const pendingWidth = useRef<number | null>(null);
  const widthRaf = useRef(0);

  const messageOrder = useMemo(() => {
    const map = new Map<string, number>();
    state.messages.forEach((message, index) => map.set(message.id, index));
    return map;
  }, [state.messages]);

  const ordinals = useMemo(() => {
    const map = new Map<string, number>();
    let n = 0;
    for (const message of state.messages) {
      if (message.role !== 'assistant') continue;
      n += 1;
      map.set(message.id, n);
    }
    return map;
  }, [state.messages]);

  const tabsRef = useRef<HTMLElement | null>(null);

  /**
   * 窄面板下标签条会溢出：这里只做"可用性"处理，不改布局——
   * 1) 纵向滚轮转成横向滚动（没有可见滚动条时，否则用户根本滚不动）；
   * 2) 用 data-scroll 让两端出现渐隐，提示还有没露出的标签。
   */
  useEffect(() => {
    const el = tabsRef.current;
    if (!el) return;

    const sync = () => {
      const max = el.scrollWidth - el.clientWidth;
      const next =
        max <= 1 ? 'none' : el.scrollLeft <= 1 ? 'start' : el.scrollLeft >= max - 1 ? 'end' : 'middle';
      if (el.dataset.scroll !== next) el.dataset.scroll = next;
    };

    const onWheel = (event: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth + 1) return;
      // 横向手势交给浏览器，只接管以纵向为主的滚轮
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
      event.preventDefault();
      el.scrollLeft += event.deltaY;
    };

    sync();
    el.addEventListener('scroll', sync, { passive: true });
    el.addEventListener('wheel', onWheel, { passive: false });
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    return () => {
      el.removeEventListener('scroll', sync);
      el.removeEventListener('wheel', onWheel);
      observer.disconnect();
    };
  }, []);

  // 切换筛选时把当前标签滚进可视区，避免选中项停在边缘只露一半
  useEffect(() => {
    const el = tabsRef.current;
    if (!el) return;
    el.querySelector<HTMLElement>('[data-active="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [state.filter]);

  const list = useMemo(() => {
    const filtered = state.annotations.filter(
      (annotation) => (state.filter === 'all' || annotation.attitude === state.filter) && matches(annotation, state.search.trim()),
    );
    return filtered.sort((a, b) => {
      if (state.sort === 'time-desc') return b.createdAt - a.createdAt;
      if (state.sort === 'time-asc') return a.createdAt - b.createdAt;
      if (state.sort === 'attitude') {
        const diff = ATTITUDE_ORDER.indexOf(a.attitude) - ATTITUDE_ORDER.indexOf(b.attitude);
        if (diff !== 0) return diff;
      }
      const ao = messageOrder.get(a.messageId) ?? Number.MAX_SAFE_INTEGER;
      const bo = messageOrder.get(b.messageId) ?? Number.MAX_SAFE_INTEGER;
      if (ao !== bo) return ao - bo;
      return a.createdAt - b.createdAt;
    });
  }, [state.annotations, state.filter, state.search, state.sort, messageOrder]);

  useEffect(() => {
    const commit = () => {
      if (!resizing.current) return;
      if (widthRaf.current) {
        cancelAnimationFrame(widthRaf.current);
        widthRaf.current = 0;
      }
      const width = pendingWidth.current ?? lastWidth.current;
      pendingWidth.current = null;
      resizing.current = false;
      // 松手才提交：正文宽度一次性跟随，避免拖动中每帧重排
      store.setWidth(width, true);
    };
    const onMove = (event: PointerEvent) => {
      if (!resizing.current) return;
      lastWidth.current = window.innerWidth - event.clientX;
      // 高刷鼠标一帧内会触发多次 pointermove，只保留最新宽度
      pendingWidth.current = lastWidth.current;
      if (widthRaf.current) return;
      widthRaf.current = requestAnimationFrame(() => {
        widthRaf.current = 0;
        if (pendingWidth.current !== null) store.setWidth(pendingWidth.current);
      });
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', commit);
    // 拖出窗口 / 触摸被系统接管时也要提交，否则面板与正文宽度会永久错位
    window.addEventListener('pointercancel', commit);
    window.addEventListener('blur', commit);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', commit);
      window.removeEventListener('pointercancel', commit);
      window.removeEventListener('blur', commit);
      cancelAnimationFrame(widthRaf.current);
      widthRaf.current = 0;
    };
  }, [store]);

  const startResize = (event: React.PointerEvent) => {
    event.preventDefault();
    lastWidth.current = state.width;
    pendingWidth.current = null;
    resizing.current = true;
  };

  const report = state.completeness;
  const statusState = report.complete ? 'ok' : report.messageCount ? 'warn' : 'bad';
  const statusText = report.complete
    ? report.indexed
      ? `消息记录完整 · ${report.messageCount} 条`
      : `已到对话开头 · ${report.messageCount} 条（按页面结构推断）`
    : report.reasons[0] ?? '尚未采集到聊天消息';

  return (
    <aside
      className="aidn-panel"
      data-ready={state.contentReady}
      style={{ width: state.width }}
      aria-label="决策摘要面板"
    >
      <div className="aidn-resizer" onPointerDown={startResize} title="拖动调整面板宽度" />

      <button
        type="button"
        className="aidn-rail aidn-rail--inline"
        data-action="collapse"
        title="收起决策摘要面板"
        aria-label="收起决策摘要面板"
        onClick={() => store.toggleOpen()}
      >
        <RailFace count={state.annotations.length} />
      </button>

      <header className="aidn-header">
        <div className="aidn-header__meta">
          <div className="aidn-header__label">
            决策摘要
            <span className="aidn-header__count">{state.annotations.length}</span>
          </div>
          <div className="aidn-header__title" title={state.title}>
            {state.title}
          </div>
        </div>
        <div className="aidn-header__actions">
          <button
            type="button"
            className="aidn-icon-btn"
            title="导出并在新对话中挂载文件（不会自动发送）"
            onClick={() => store.openNewChat()}
          >
            新对话
          </button>
          <button type="button" className="aidn-icon-btn aidn-icon-btn--primary" onClick={() => store.openExport()}>
            导出
          </button>
          <button
            type="button"
            className="aidn-icon-btn"
            title="数据管理（查看与清理本机记录）"
            aria-label="数据管理"
            onClick={() => store.openData()}
          >
            <span aria-hidden="true">▤</span>
          </button>
          <button
            type="button"
            className="aidn-icon-btn"
            data-theme-toggle="true"
            data-theme-mode={state.settings.theme}
            title={state.resolvedTheme === 'dark' ? '切换到浅色主题' : '切换到深色主题'}
            aria-label={state.resolvedTheme === 'dark' ? '切换到浅色主题' : '切换到深色主题'}
            onClick={() => store.toggleTheme()}
          >
            <span aria-hidden="true">{state.resolvedTheme === 'dark' ? '☀' : '🌙'}</span>
          </button>
          <button type="button" className="aidn-icon-btn" title="设置" onClick={() => store.toggleSettings()}>
            ⚙
          </button>
        </div>
      </header>

      {!state.contentReady ? (
        <div className="aidn-loading" role="status">
          <span className="aidn-spinner" aria-hidden="true" />
          正在等待内容加载…
        </div>
      ) : null}

      {state.attachNotice ? <AttachNoticeBar notice={state.attachNotice} store={store} /> : null}
      <ChainBar state={state} store={store} />

      <nav className="aidn-tabs" aria-label="按态度筛选" ref={tabsRef}>
        <button
          type="button"
          className="aidn-tab"
          data-active={state.filter === 'all'}
          onClick={() => store.setFilter('all')}
        >
          全部<span className="aidn-tab__num">{state.annotations.length}</span>
        </button>
        {ATTITUDE_ORDER.map((key: Attitude) => (
          <button
            key={key}
            type="button"
            className="aidn-tab"
            data-active={state.filter === key}
            onClick={() => store.setFilter(key)}
            title={ATTITUDES[key].desc}
          >
            <span aria-hidden="true" style={{ color: `var(--aidn-${key})` }}>
              {ATTITUDES[key].icon}
            </span>
            {ATTITUDES[key].label}
            <span className="aidn-tab__num">{counts[key]}</span>
          </button>
        ))}
      </nav>

      <div className="aidn-toolbar-row">
        <div className="aidn-search">
          <input
            value={state.search}
            placeholder="搜索原文、备注、整理…"
            onChange={(event) => store.setSearch(event.target.value)}
            aria-label="搜索标注"
          />
          {state.search ? (
            <button type="button" className="aidn-search__clear" onClick={() => store.setSearch('')} aria-label="清空搜索">
              ×
            </button>
          ) : null}
        </div>
        <SortMenu value={state.sort} onChange={(value) => store.setSort(value)} />
      </div>

      {list.length ? (
        <div className="aidn-list">
          {list.map((annotation) => (
            <AnnotationCard
              key={annotation.id}
              annotation={annotation}
              ordinal={ordinals.get(annotation.messageId) ?? null}
              store={store}
              quoteHeight={state.settings.quoteHeight}
            />
          ))}
        </div>
      ) : (
        <div className="aidn-empty">
          <div className="aidn-empty__ico" aria-hidden="true">
            {state.annotations.length ? '🔍' : '✍️'}
          </div>
          <div className="aidn-empty__title">{state.annotations.length ? '当前条件下没有记录' : '还没有标注'}</div>
          <div className="aidn-empty__desc">
            {state.annotations.length
              ? '换一个分类或清空搜索词试试。'
              : '在 AI 回复中拖动选中一段文字，松开鼠标后会出现四个态度按钮，点击即可记录。'}
          </div>
        </div>
      )}

      <footer className="aidn-footer">
        <span className="aidn-footer__dot" data-state={statusState === 'ok' ? 'ok' : statusState} />
        <span className="aidn-footer__text" title={report.reasons.join(' / ')}>
          {statusText}
        </span>
        {!report.complete && report.messageCount > 0 ? (
          <button type="button" className="aidn-action aidn-footer__action" onClick={() => void store.completeHistory()}>
            补全
          </button>
        ) : null}
      </footer>
    </aside>
  );
}

export function CollapsedRail({ state, store }: Props) {
  return (
    <button
      type="button"
      className="aidn-rail"
      data-action="expand"
      onClick={() => store.toggleOpen()}
      title="展开决策摘要面板"
      aria-label="展开决策摘要面板"
    >
      <RailFace count={state.annotations.length} />
    </button>
  );
}
