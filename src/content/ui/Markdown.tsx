import { useEffect, useMemo, useRef, type MouseEvent } from 'react';
import { renderMarkdown } from '../../core/markdown';

interface Props {
  text: string;
  className?: string;
  onClick?: (event: MouseEvent<HTMLDivElement>) => void;
  title?: string;
}

/** 面板内的 Markdown 视图：HTML 已消毒，表格自动包横向滚动容器 */
export function MarkdownView({ text, className, onClick, title }: Props) {
  const html = useMemo(() => renderMarkdown(text), [text]);
  const ref = useRef<HTMLDivElement>(null);

  // 表格是否溢出：溢出的才显示常驻滚动条，避免每张表都挂着一条空槽
  useEffect(() => {
    const container = ref.current;
    if (!container) return;

    const update = () => {
      container.querySelectorAll<HTMLElement>('.aidn-md__table').forEach((wrapper) => {
        wrapper.dataset.scrollable = String(wrapper.scrollWidth > wrapper.clientWidth + 1);
      });
    };

    update();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(update);
    observer.observe(container);
    return () => observer.disconnect();
  }, [html]);

  if (!html) return null;

  return (
    <div
      ref={ref}
      className={className ? `aidn-md ${className}` : 'aidn-md'}
      onClick={onClick}
      title={title}
      // eslint-disable-next-line react/no-danger
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
