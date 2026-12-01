import { useEffect, useRef } from 'react';

const FOCUSABLE = [
  'button:not([disabled])',
  '[href]',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

/**
 * 弹窗焦点管理：进入时聚焦弹窗容器，Tab 在弹窗内循环，关闭后把焦点还给触发元素。
 * 口径与 WAI-ARIA Dialog 一致；Esc 关闭由 App.tsx 统一处理。
 */
export function useDialogFocus<T extends HTMLElement>() {
  const ref = useRef<T | null>(null);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;

    /**
     * 面板整体在 Shadow DOM 里：`document.activeElement` 只会返回宿主元素，
     * 判断"焦点是否还在弹窗内"必须用 ShadowRoot.activeElement，否则 Tab 会跑出弹窗。
     */
    const activeInside = (): Element | null => {
      const root = node.getRootNode();
      return root instanceof ShadowRoot ? root.activeElement : document.activeElement;
    };

    const previousElement = activeInside();
    const previous = previousElement instanceof HTMLElement ? previousElement : null;
    const items = () =>
      Array.from(node.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.getClientRects().length > 0);

    node.focus({ preventScroll: true });

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      const list = items();
      if (!list.length) {
        event.preventDefault();
        return;
      }
      const first = list[0];
      const last = list[list.length - 1];
      const active = activeInside();
      if (event.shiftKey) {
        if (active === first || active === node) {
          event.preventDefault();
          last.focus();
        }
        return;
      }
      if (active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    node.addEventListener('keydown', onKeyDown);
    return () => {
      node.removeEventListener('keydown', onKeyDown);
      previous?.focus({ preventScroll: true });
    };
  }, []);

  return ref;
}
