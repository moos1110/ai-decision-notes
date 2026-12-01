import type { Attitude, ShortcutPreset } from '../shared/types';

/** 焦点是否在可编辑元素内：输入框、下拉、textarea 或 contenteditable */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  return target.closest('[contenteditable="true"]') !== null;
}

/** 数字键 → 态度：1 认可、2 还行、3 待讨论、4 不认可 */
function attitudeByDigit(code: string): Attitude | null {
  switch (code) {
    case 'Digit1':
    case 'Numpad1':
      return 'accept';
    case 'Digit2':
    case 'Numpad2':
      return 'ok';
    case 'Digit3':
    case 'Numpad3':
      return 'discuss';
    case 'Digit4':
    case 'Numpad4':
      return 'reject';
    default:
      return null;
  }
}

/**
 * 匹配态度快捷键：alt 预设为 Alt+1~4；ctrl-alt 预设为 Ctrl+Alt+1~4。
 * 只认 event.code，避免输入法 / 布局导致 event.key 不稳定。
 */
export function matchAttitudeShortcut(event: KeyboardEvent, preset: ShortcutPreset): Attitude | null {
  if (event.repeat) return null;
  const modifierOk =
    preset === 'ctrl-alt'
      ? event.ctrlKey && event.altKey && !event.metaKey && !event.shiftKey
      : event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
  if (!modifierOk) return null;
  return attitudeByDigit(event.code);
}

/** `/` 聚焦面板搜索 */
export function isFindShortcut(event: KeyboardEvent): boolean {
  return event.key === '/' && !event.altKey && !event.ctrlKey && !event.metaKey;
}
