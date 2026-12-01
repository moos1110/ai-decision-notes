import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { SortMode } from '../../shared/types';

const OPTIONS: { key: SortMode; label: string }[] = [
  { key: 'message', label: '按消息顺序' },
  { key: 'time-desc', label: '按时间（新→旧）' },
  { key: 'time-asc', label: '按时间（旧→新）' },
  { key: 'attitude', label: '按态度' },
];

interface Props {
  value: SortMode;
  onChange: (value: SortMode) => void;
}

/** 与面板风格一致的下拉：原生 select 无法跟随 Shadow DOM 的主题，这里自绘 */
export function SortMenu({ value, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(() => Math.max(0, OPTIONS.findIndex((option) => option.key === value)));
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (open) setActive(Math.max(0, OPTIONS.findIndex((option) => option.key === value)));
  }, [open, value]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      // Shadow DOM 会把 event.target 重定向到宿主，必须用 composedPath 判断
      if (rootRef.current && event.composedPath().includes(rootRef.current)) return;
      setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [open]);

  const current = OPTIONS.find((option) => option.key === value) ?? OPTIONS[0];

  const commit = (index: number) => {
    const option = OPTIONS[index];
    if (option) onChange(option.key);
    setOpen(false);
    buttonRef.current?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!open) {
      if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        setOpen(true);
      }
      return;
    }
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        setActive((index) => Math.min(OPTIONS.length - 1, index + 1));
        break;
      case 'ArrowUp':
        event.preventDefault();
        setActive((index) => Math.max(0, index - 1));
        break;
      case 'Home':
        event.preventDefault();
        setActive(0);
        break;
      case 'End':
        event.preventDefault();
        setActive(OPTIONS.length - 1);
        break;
      case 'Enter':
      case ' ':
        event.preventDefault();
        commit(active);
        break;
      case 'Escape':
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        buttonRef.current?.focus();
        break;
      case 'Tab':
        setOpen(false);
        break;
      default:
        break;
    }
  };

  return (
    <div className="aidn-menu" ref={rootRef} onKeyDown={onKeyDown}>
      <button
        ref={buttonRef}
        type="button"
        className="aidn-menu__trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`排序方式：${current.label}`}
        title="排序方式"
        onClick={() => setOpen((v) => !v)}
      >
        <span className="aidn-menu__label">{current.label}</span>
        <span className="aidn-menu__chev" aria-hidden="true">
          ⌄
        </span>
      </button>

      {open ? (
        <ul className="aidn-menu__list" role="listbox" aria-label="排序方式">
          {OPTIONS.map((option, index) => (
            <li
              key={option.key}
              role="option"
              aria-selected={option.key === value}
              className="aidn-menu__item"
              data-active={index === active}
              data-selected={option.key === value}
              onMouseEnter={() => setActive(index)}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => commit(index)}
            >
              <span className="aidn-menu__check" aria-hidden="true">
                {option.key === value ? '✓' : ''}
              </span>
              {option.label}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
