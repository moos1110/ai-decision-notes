import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DoubaoAdapter } from '../src/adapters/doubao';
import { harvest, resetHarvestCache } from '../src/core/collector';
import { loadFixture } from './helpers/fixture';

const originalRect = Element.prototype.getBoundingClientRect;

function stubLayout(): void {
  Element.prototype.getBoundingClientRect = function getRect() {
    return {
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 400,
      bottom: 40,
      width: 400,
      height: 40,
      toJSON: () => ({}),
    } as DOMRect;
  } as typeof Element.prototype.getBoundingClientRect;
}

beforeEach(() => {
  stubLayout();
  resetHarvestCache();
});

afterEach(() => {
  Element.prototype.getBoundingClientRect = originalRect;
});

describe('豆包适配层（聊天模式）', () => {
  let adapter: DoubaoAdapter;

  beforeEach(() => {
    loadFixture('doubao-chat-sample.html', '/chat/63311711316681986');
    adapter = new DoubaoAdapter();
  });

  it('只匹配豆包域名，识别会话与标题', () => {
    expect(adapter.matches('https://www.doubao.com/chat/1')).toBe(true);
    expect(adapter.matches('https://doubao.com/chat/1')).toBe(true);
    expect(adapter.matches('https://chat.deepseek.com/')).toBe(false);
    expect(adapter.getConversationId()).toBe('63311711316681986');
    expect(adapter.getConversationTitle()).toBe('功能介绍');
    expect(adapter.isNewChatPage()).toBe(false);
    expect(adapter.supportsMessageIndex()).toBe(false);
  });

  it('采集用户与 AI 两条消息，空行/思考/操作栏不混入正文', () => {
    const units = adapter.getMessageUnits();
    expect(units.map((unit) => [unit.id, unit.role])).toEqual([
      ['63311711316681986', 'user'],
      ['63311711316685826', 'assistant'],
    ]);
    expect(units[1].index).toBe(-1);

    const ai = harvest(adapter, units).messages[1];
    expect(ai.markdown).toContain('### 知识科普与信息查询');
    expect(ai.markdown).toContain('第二段正文。');
    expect(ai.markdown).toContain('```python\nprint("hi")\n```');
    expect(ai.markdown).toContain('![示意图](https://cdn.example.com/doubao.png)');
    expect(ai.markdown).not.toContain('已完成思考');
    expect(ai.markdown).not.toContain('共用时');
    expect(ai.markdown).not.toContain('复制');
    expect(ai.markdown).not.toContain('点赞');
  });

  it('composer 与上传入口：聊天模式本地 input 可用', () => {
    const ref = adapter.getActiveComposer();
    expect(ref?.editor.className).toContain('tiptap');
    expect(ref?.form.getAttribute('data-testid')).toBe('chat_input');
    expect(ref?.draft).toBe(false);
    expect(adapter.getUploadInput(ref!)?.getAttribute('accept')).toContain('.md');
  });

  it('新对话控件与忙闲判断', () => {
    expect(adapter.getNewChatControl()?.textContent).toContain('新对话');
    expect(adapter.isBusy()).toBe(false);
    expect(adapter.getScrollContainer()).toBeTruthy();
  });
});

describe('豆包适配层（云电脑模式）', () => {
  let adapter: DoubaoAdapter;

  beforeEach(() => {
    loadFixture('doubao-cloud-sample.html', '/chat/70000000000000002');
    adapter = new DoubaoAdapter();
  });

  it('一条回复的多个正文块全部保留，应用卡/产物卡/用时/思考被排除', () => {
    const units = adapter.getMessageUnits();
    expect(units).toHaveLength(2);
    const ai = harvest(adapter, units).messages[1];
    expect(ai.markdown).toContain('第一段：文本样式。');
    expect(ai.markdown).toContain('一级标题');
    expect(ai.markdown).toContain('二级标题');
    expect(ai.markdown).toContain('第二段正文。');
    expect(ai.markdown).toContain('![云电脑图片](https://cdn.example.com/cloud.png)');
    expect(ai.markdown).not.toContain('思考内容不应导出');
    expect(ai.markdown).not.toContain('产物文件卡');
    expect(ai.markdown).not.toContain('共用时');
    expect(ai.markdown).not.toContain('Doubao app content');
    expect(ai.attachments).toBe(1);
  });

  it('云电脑模式没有 input，prepareAttach 能切回对话', async () => {
    const ref = adapter.getActiveComposer()!;
    expect(adapter.getUploadInput(ref)).toBeNull();

    const mode = document.querySelector<HTMLElement>('[data-testid="chat_input_action_mode"]')!;
    const item = Array.from(document.querySelectorAll<HTMLElement>('#mode-menu [role="menuitem"]')).find(
      (el) => el.textContent?.trim() === '对话',
    )!;
    item.addEventListener('click', () => {
      mode.textContent = '对话';
      const input = document.createElement('input');
      input.type = 'file';
      input.multiple = true;
      input.setAttribute('accept', '.md,.txt');
      ref.form.appendChild(input);
    });

    const prep = await adapter.prepareAttach(ref, { countChips: () => 0, hasFilename: () => false });
    expect(prep).toBe('switched');
    expect(adapter.getUploadInput(adapter.getActiveComposer()!)).toBeTruthy();
  });
});

describe('豆包新对话页', () => {
  it('草稿路由返回 pending ID，且没有消息', () => {
    loadFixture('doubao-new.html', '/chat');
    const adapter = new DoubaoAdapter();
    expect(adapter.isNewChatPage()).toBe(true);
    expect(adapter.getConversationId()).toMatch(/^pending-/);
    expect(adapter.getMessageUnits()).toHaveLength(0);
    expect(adapter.getActiveComposer()?.draft).toBe(true);
  });
});
