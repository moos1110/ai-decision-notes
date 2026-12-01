import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ComposerRef } from '../src/adapters/types';
import { ChatGptAdapter } from '../src/adapters/chatgpt';
import { evaluateReady, type AttachScene } from '../src/content/attach';

const fixture = fs.readFileSync(path.resolve(process.cwd(), 'tests/fixtures/spa-new-chat.html'), 'utf8');
const originalRect = Element.prototype.getBoundingClientRect;

function loadFixture(): void {
  const body = fixture.slice(fixture.indexOf('<body>') + '<body>'.length, fixture.indexOf('</body>'));
  document.body.innerHTML = body.replace(/<script[\s\S]*?<\/script>/g, '');
}

function sceneFrom(adapter: ChatGptAdapter, overrides: Partial<AttachScene> = {}): AttachScene {
  return {
    fromConversationId: 'conv-old-0001',
    wasNewChat: false,
    freshPage: false,
    turnKeys: new Set(adapter.getTurnKeys()),
    form: adapter.getActiveComposer()?.form ?? null,
    ...overrides,
  };
}

function hideThreadAndShowHome(): void {
  document.getElementById('thread')?.remove();
  const home = document.getElementById('home-composer');
  if (home) home.style.display = '';
}

beforeEach(() => {
  history.pushState({}, '', '/');
  loadFixture();
  // jsdom 没有布局：给元素造一个稳定尺寸，display:none 的仍视为不可见
  Element.prototype.getBoundingClientRect = function getRect(this: Element) {
    const inert = Boolean(this.closest && this.closest('[style*="display: none"]'));
    const width = inert ? 0 : 400;
    const height = inert ? 0 : 40;
    return {
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: width,
      bottom: height,
      width,
      height,
      toJSON: () => ({}),
    } as DOMRect;
  } as typeof Element.prototype.getBoundingClientRect;
});

afterEach(() => {
  Element.prototype.getBoundingClientRect = originalRect;
  document.body.innerHTML = '';
});

describe('composer 解析（form 级身份）', () => {
  it('同时存在 thread 与 home 两个 composer 时都能识别', () => {
    const refs = new ChatGptAdapter().getComposerRefs();
    expect(refs).toHaveLength(2);

    const thread = refs.find((ref) => ref.placement === 'thread') as ComposerRef;
    const home = refs.find((ref) => ref.placement === 'home') as ComposerRef;
    expect(thread.conversationId).toBe('conv-old-0001');
    expect(thread.draft).toBe(false);
    expect(thread.visible).toBe(true);
    expect(home.conversationId).toContain('local-chatgpt');
    expect(home.draft).toBe(true);
    expect(home.visible).toBe(false); // 初始 display:none
  });

  it('上传 input 必须取自同一个 form，且排除图片输入', () => {
    const adapter = new ChatGptAdapter();
    const refs = adapter.getComposerRefs();
    const thread = refs.find((ref) => ref.placement === 'thread') as ComposerRef;
    const input = adapter.getUploadInput(thread);
    expect(input?.getAttribute('aria-label')).toBe('附加文件');
    expect(input?.closest('form')).toBe(thread.form);
  });

  it('附件数量只统计目标 form 内的容器', () => {
    const adapter = new ChatGptAdapter();
    const thread = adapter.getComposerRefs().find((ref) => ref.placement === 'thread') as ComposerRef;
    const box = thread.form.querySelector('[data-composer-attachments]') as HTMLElement;
    box.append(document.createElement('div'), document.createElement('div'));
    expect(adapter.countAttachmentChips(thread)).toBe(2);

    const home = adapter.getComposerRefs().find((ref) => ref.placement === 'home') as ComposerRef;
    expect(adapter.countAttachmentChips(home)).toBe(0);
  });

  it('能读出旧线程的轮次 key', () => {
    expect(new ChatGptAdapter().getTurnKeys().sort()).toEqual(['turn-a1', 'turn-u1']);
  });
});

describe('就绪判定', () => {
  it('旧会话仍在页面上时，即使 URL 已是 / 也不放行', () => {
    const adapter = new ChatGptAdapter();
    const scene = sceneFrom(adapter);
    const ref = adapter.getActiveComposer();

    expect(evaluateReady(scene, { ref, currentKeys: adapter.getTurnKeys(), unitCount: adapter.getMessageUnits().length })).toBe(false);
  });

  it('旧线程卸载、home 草稿位出现后才放行', () => {
    const adapter = new ChatGptAdapter();
    const scene = sceneFrom(adapter);

    hideThreadAndShowHome();

    const ref = adapter.getActiveComposer();
    expect(ref?.placement).toBe('home');
    expect(evaluateReady(scene, { ref, currentKeys: adapter.getTurnKeys(), unitCount: adapter.getMessageUnits().length })).toBe(true);
  });

  it('composer 仍绑定源会话时拒绝放行', () => {
    const adapter = new ChatGptAdapter();
    const thread = adapter.getComposerRefs().find((ref) => ref.placement === 'thread') as ComposerRef;
    const scene = sceneFrom(adapter, { fromConversationId: 'conv-old-0001' });

    expect(evaluateReady(scene, { ref: thread, currentKeys: [], unitCount: 0 })).toBe(false);
  });

  it('不可见的 composer 不放行', () => {
    const adapter = new ChatGptAdapter();
    const home = adapter.getComposerRefs().find((ref) => ref.placement === 'home') as ComposerRef;
    const scene = sceneFrom(adapter, { fromConversationId: 'other', wasNewChat: true });

    expect(evaluateReady(scene, { ref: home, currentKeys: [], unitCount: 0 })).toBe(false);
  });

  it('无会话绑定信息时，必须是新的 form 或本来就在新对话页', () => {
    const adapter = new ChatGptAdapter();
    const thread = adapter.getComposerRefs().find((ref) => ref.placement === 'thread') as ComposerRef;
    const anonymous: ComposerRef = { ...thread, conversationId: null, draft: false, placement: 'unknown' };

    const startScene = sceneFrom(adapter, { fromConversationId: 'conv-old-0001', turnKeys: new Set(), wasNewChat: false });
    expect(evaluateReady(startScene, { ref: anonymous, currentKeys: [], unitCount: 0 })).toBe(false);

    const bootScene = sceneFrom(adapter, { fromConversationId: 'other', turnKeys: new Set(), wasNewChat: true });
    expect(evaluateReady(bootScene, { ref: anonymous, currentKeys: [], unitCount: 0 })).toBe(true);
  });
});
