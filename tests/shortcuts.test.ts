import { describe, expect, it } from 'vitest';
import { isEditableTarget, isFindShortcut, matchAttitudeShortcut } from '../src/core/shortcuts';

function keyEvent(init: KeyboardEventInit): KeyboardEvent {
  return new KeyboardEvent('keydown', init);
}

describe('态度快捷键', () => {
  it('Alt+1~4 分别映射四种态度', () => {
    expect(matchAttitudeShortcut(keyEvent({ code: 'Digit1', key: '1', altKey: true }), 'alt')).toBe('accept');
    expect(matchAttitudeShortcut(keyEvent({ code: 'Digit2', key: '2', altKey: true }), 'alt')).toBe('ok');
    expect(matchAttitudeShortcut(keyEvent({ code: 'Digit3', key: '3', altKey: true }), 'alt')).toBe('discuss');
    expect(matchAttitudeShortcut(keyEvent({ code: 'Digit4', key: '4', altKey: true }), 'alt')).toBe('reject');
    // 小键盘同样生效：只认 code
    expect(matchAttitudeShortcut(keyEvent({ code: 'Numpad1', key: '1', altKey: true }), 'alt')).toBe('accept');
    expect(matchAttitudeShortcut(keyEvent({ code: 'Numpad4', key: '4', altKey: true }), 'alt')).toBe('reject');
  });

  it('缺少或带多余修饰键不触发', () => {
    expect(matchAttitudeShortcut(keyEvent({ code: 'Digit1', key: '1' }), 'alt')).toBeNull();
    expect(
      matchAttitudeShortcut(keyEvent({ code: 'Digit1', key: '1', altKey: true, ctrlKey: true }), 'alt'),
    ).toBeNull();
    expect(
      matchAttitudeShortcut(keyEvent({ code: 'Digit1', key: '1', altKey: true, shiftKey: true }), 'alt'),
    ).toBeNull();
    expect(
      matchAttitudeShortcut(keyEvent({ code: 'Digit1', key: '1', altKey: true, metaKey: true }), 'alt'),
    ).toBeNull();
    expect(matchAttitudeShortcut(keyEvent({ code: 'Digit5', key: '5', altKey: true }), 'alt')).toBeNull();
  });

  it('repeat 事件被忽略', () => {
    expect(
      matchAttitudeShortcut(keyEvent({ code: 'Digit1', key: '1', altKey: true, repeat: true }), 'alt'),
    ).toBeNull();
  });

  it('ctrl-alt 预设不复用 Alt 单键，反之亦然', () => {
    const altOnly = keyEvent({ code: 'Digit2', key: '2', altKey: true });
    const withCtrl = keyEvent({ code: 'Digit2', key: '2', altKey: true, ctrlKey: true });

    expect(matchAttitudeShortcut(altOnly, 'ctrl-alt')).toBeNull();
    expect(matchAttitudeShortcut(withCtrl, 'ctrl-alt')).toBe('ok');
    expect(matchAttitudeShortcut(withCtrl, 'alt')).toBeNull();
  });
});

describe('搜索快捷键', () => {
  it('裸 / 触发，带修饰键不触发', () => {
    expect(isFindShortcut(keyEvent({ key: '/' }))).toBe(true);
    expect(isFindShortcut(keyEvent({ key: '/', ctrlKey: true }))).toBe(false);
    expect(isFindShortcut(keyEvent({ key: '/', altKey: true }))).toBe(false);
    expect(isFindShortcut(keyEvent({ key: '/', metaKey: true }))).toBe(false);
    expect(isFindShortcut(keyEvent({ key: '?', shiftKey: true }))).toBe(false);
  });
});

describe('可编辑元素保护', () => {
  it('input / textarea / select 视为可编辑', () => {
    for (const tag of ['input', 'textarea', 'select'] as const) {
      expect(isEditableTarget(document.createElement(tag))).toBe(true);
    }
  });

  it('contenteditable 及其子元素视为可编辑', () => {
    const box = document.createElement('div');
    box.setAttribute('contenteditable', 'true');
    const child = document.createElement('span');
    box.appendChild(child);
    document.body.append(box);

    expect(isEditableTarget(box)).toBe(true);
    expect(isEditableTarget(child)).toBe(true);
    box.remove();
  });

  it('普通元素、document 与 null 不视为可编辑', () => {
    const div = document.createElement('div');
    document.body.append(div);

    expect(isEditableTarget(div)).toBe(false);
    expect(isEditableTarget(null)).toBe(false);
    expect(isEditableTarget(document)).toBe(false);
    div.remove();
  });
});
