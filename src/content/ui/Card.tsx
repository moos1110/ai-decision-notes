import { memo, useState, type CSSProperties } from 'react';
import { plainToMarkdown } from '../../core/markdown';
import { ATTITUDE_ORDER, ATTITUDES } from '../../shared/constants';
import type { Annotation, Attitude } from '../../shared/types';
import { formatDateTime, pad2 } from '../../shared/utils';
import type { AppStore } from '../store';
import { MarkdownView } from './Markdown';

interface Props {
  annotation: Annotation;
  ordinal: number | null;
  store: AppStore;
  /** null = 动态高度；数字 = 固定像素高度 */
  quoteHeight: number | null;
}

type EditorKind = 'attitude' | 'note' | 'refined' | null;

function timeLabel(ts: number): string {
  const date = new Date(ts);
  return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export const AnnotationCard = memo(function AnnotationCard({
  annotation,
  ordinal,
  store,
  quoteHeight,
}: Props) {
  const meta = ATTITUDES[annotation.attitude];
  const [editor, setEditor] = useState<EditorKind>(null);
  const [draft, setDraft] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const openEditor = (kind: Exclude<EditorKind, null>) => {
    if (editor === kind) {
      setEditor(null);
      return;
    }
    setDraft(kind === 'note' ? annotation.note : kind === 'refined' ? annotation.refined : '');
    setEditor(kind);
    setConfirmDelete(false);
  };

  const save = () => {
    if (editor === 'note') void store.updateAnnotation(annotation.id, { note: draft });
    if (editor === 'refined') void store.updateAnnotation(annotation.id, { refined: draft });
    setEditor(null);
  };

  const changeAttitude = (attitude: Attitude) => {
    void store.updateAnnotation(annotation.id, { attitude });
    setEditor(null);
  };

  const edited = annotation.updatedAt - annotation.createdAt > 60_000;

  return (
    <article className="aidn-card">
      <div className="aidn-card__head">
        <span className="aidn-pill" style={{ color: 'var(--aidn-text)' }} title={meta.desc}>
          <span aria-hidden="true" style={{ color: `var(--aidn-${annotation.attitude})` }}>
            {meta.icon}
          </span>
          {meta.label}
        </span>
        <span className="aidn-card__time" title={formatDateTime(annotation.createdAt)}>
          {timeLabel(annotation.createdAt)}
          {edited ? ' · 已修改' : ''}
        </span>
      </div>

      <blockquote
        className="aidn-quote"
        data-attitude={annotation.attitude}
        data-fixed={quoteHeight !== null}
        data-expanded={expanded}
        style={
          quoteHeight !== null
            ? ({ '--aidn-quote-h': `${quoteHeight}px` } as CSSProperties)
            : undefined
        }
        title={quoteHeight !== null ? (expanded ? '点击收起' : '点击展开全文') : undefined}
        onClick={
          quoteHeight !== null
            ? (event) => {
                // 点引用里的链接不应该顺带折叠/展开
                if ((event.target as HTMLElement).closest('a')) return;
                setExpanded((v) => !v);
              }
            : undefined
        }
      >
        <MarkdownView text={annotation.quoteMarkdown ?? plainToMarkdown(annotation.quote)} />
      </blockquote>

      {annotation.note.trim() && editor !== 'note' ? (
        <div
          className="aidn-note aidn-note--editable"
          role="button"
          tabIndex={0}
          title="点击编辑备注"
          onClick={(event) => {
            if ((event.target as HTMLElement).closest('a')) return;
            openEditor('note');
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') openEditor('note');
          }}
        >
          <span className="aidn-note__label">用户备注</span>
          <MarkdownView text={annotation.note} />
        </div>
      ) : null}

      {annotation.refined.trim() && editor !== 'refined' ? (
        <div
          className="aidn-note aidn-note--editable"
          role="button"
          tabIndex={0}
          title="点击编辑整理后表述"
          onClick={(event) => {
            if ((event.target as HTMLElement).closest('a')) return;
            openEditor('refined');
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') openEditor('refined');
          }}
        >
          <span className="aidn-note__label">整理后表述</span>
          <MarkdownView text={annotation.refined} />
        </div>
      ) : null}

      {editor === 'attitude' && (
        <div className="aidn-editor">
          <div className="aidn-attitude-picker">
            {ATTITUDE_ORDER.map((key) => (
              <button
                key={key}
                type="button"
                data-selected={annotation.attitude === key}
                style={{ color: annotation.attitude === key ? `var(--aidn-${key})` : undefined }}
                onClick={() => changeAttitude(key)}
                title={ATTITUDES[key].desc}
              >
                <span aria-hidden="true">{ATTITUDES[key].icon}</span>
                {ATTITUDES[key].label}
              </button>
            ))}
          </div>
          <span className="aidn-editor__hint">修改态度不会改动原始引文，只保留最新态度作为当前决策。</span>
        </div>
      )}

      {(editor === 'note' || editor === 'refined') && (
        <div className="aidn-editor">
          <textarea
            autoFocus
            value={draft}
            placeholder={editor === 'note' ? '补充说明（支持 Markdown），例如：确定采用该方案，不再讨论其他选项。' : '用自己的话整理这条内容，原始引文保持不变。'}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') save();
              if (event.key === 'Escape') setEditor(null);
            }}
          />
          <div className="aidn-editor__row">
            <button type="button" className="aidn-btn" onClick={() => setEditor(null)}>
              取消
            </button>
            <button type="button" className="aidn-btn aidn-btn--solid" onClick={save}>
              保存
            </button>
          </div>
        </div>
      )}

      <div className="aidn-card__meta">
        <span>
          来源：
          {ordinal ? `第 ${ordinal} 条 AI 回复` : `消息 #${annotation.messageIndex}`}
        </span>
        {annotation.messageIndex >= 0 && ordinal ? <span>序号 #{annotation.messageIndex}</span> : null}
      </div>

      <div className="aidn-card__actions">
        <button
          type="button"
          className="aidn-action"
          onClick={() => store.locateMessage(annotation.messageId)}
          title="滚动到原始 AI 回复"
        >
          <span className="aidn-action__ico" aria-hidden="true">↗</span>
          定位
        </button>
        <button
          type="button"
          className="aidn-action"
          onClick={() => openEditor('attitude')}
          title="修改态度"
        >
          <span className="aidn-action__ico" aria-hidden="true">◉</span>
          态度
        </button>
        <button
          type="button"
          className="aidn-action"
          onClick={() => openEditor('note')}
          title="添加或修改备注"
        >
          <span className="aidn-action__ico" aria-hidden="true">✎</span>
          {annotation.note.trim() ? '改备注' : '备注'}
        </button>
        <button
          type="button"
          className="aidn-action"
          onClick={() => openEditor('refined')}
          title="编辑整理后表述"
        >
          <span className="aidn-action__ico" aria-hidden="true">≡</span>
          整理
        </button>
        <span style={{ flex: 1 }} />
        {confirmDelete ? (
          <>
            <button
              type="button"
              className="aidn-action aidn-action--danger"
              onClick={() => void store.removeAnnotation(annotation.id)}
            >
              确认删除
            </button>
            <button type="button" className="aidn-action" onClick={() => setConfirmDelete(false)}>
              取消
            </button>
          </>
        ) : (
          <button
            type="button"
            className="aidn-action aidn-action--danger"
            onClick={() =>
              store.getSnapshot().settings.undoDelete
                ? void store.removeAnnotation(annotation.id)
                : setConfirmDelete(true)
            }
            title="删除这条标注"
          >
            <span className="aidn-action__ico" aria-hidden="true">×</span>
            删除
          </button>
        )}
      </div>
    </article>
  );
});
