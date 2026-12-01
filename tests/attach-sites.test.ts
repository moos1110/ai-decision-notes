import { describe, expect, it } from 'vitest';
import { evaluateReady, type AttachScene } from '../src/content/attach';
import type { ComposerRef } from '../src/adapters/types';

function composer(overrides: Partial<ComposerRef> = {}): ComposerRef {
  const form = document.createElement('div');
  const editor = document.createElement('div');
  form.appendChild(editor);
  return {
    form,
    editor,
    placement: 'unknown',
    conversationId: null,
    draft: true,
    visible: true,
    ...overrides,
  };
}

function scene(form: HTMLElement, overrides: Partial<AttachScene> = {}): AttachScene {
  return {
    fromConversationId: 'conv-old',
    wasNewChat: false,
    freshPage: false,
    turnKeys: new Set(['old-1', 'old-2']),
    form,
    ...overrides,
  };
}

describe('新站点就绪判定（composer 被复用）', () => {
  it('draft + 旧轮次消失 + 0 条消息时放行', () => {
    const ref = composer({ draft: true });
    expect(evaluateReady(scene(ref.form), { ref, currentKeys: [], unitCount: 0 })).toBe(true);
  });

  it('没有 draft 且 composer 未变化时拒绝', () => {
    const ref = composer({ draft: false });
    expect(evaluateReady(scene(ref.form), { ref, currentKeys: [], unitCount: 0 })).toBe(false);
  });

  it('旧轮次仍在时不放行', () => {
    const ref = composer({ draft: true });
    expect(
      evaluateReady(scene(ref.form), { ref, currentKeys: ['old-1'], unitCount: 1 }),
    ).toBe(false);
  });

  it('跨标签页 fresh page：空场景直接放行', () => {
    const ref = composer({ draft: true });
    expect(
      evaluateReady(scene(ref.form, { wasNewChat: true, turnKeys: new Set() }), {
        ref,
        currentKeys: [],
        unitCount: 0,
      }),
    ).toBe(true);
  });
});
