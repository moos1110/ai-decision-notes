import { beforeEach, describe, expect, it } from 'vitest';
import { DeepSeekAdapter } from '../src/adapters/deepseek';
import { harvest, resetHarvestCache } from '../src/core/collector';
import { loadFixture } from './helpers/fixture';

const URL = 'https://chat.deepseek.com/a/chat/s/11111111-2222-3333-4444-555555555555';

describe('DeepSeek 适配层', () => {
  let adapter: DeepSeekAdapter;

  beforeEach(() => {
    loadFixture('deepseek-sample.html', '/a/chat/s/11111111-2222-3333-4444-555555555555');
    resetHarvestCache();
    adapter = new DeepSeekAdapter();
  });

  it('只匹配 DeepSeek 域名', () => {
    expect(adapter.matches(URL)).toBe(true);
    expect(adapter.matches('https://chatgpt.com/c/x')).toBe(false);
  });

  it('只采集活跃列表，排除右侧大纲栏的空虚拟列表', () => {
    const units = adapter.getMessageUnits();
    expect(units.map((unit) => [unit.id, unit.role])).toEqual([
      ['-8', 'user'],
      ['6', 'assistant'],
    ]);
    expect(units[1].index).toBe(-1);
    expect(adapter.supportsMessageIndex()).toBe(false);
    expect(adapter.getScrollContainer()).toBe(
      document.querySelector('.ds-virtual-list.ds-virtual-list--printable') as HTMLElement,
    );
  });

  it('正文根排除思考、免责声明、操作栏与代码 banner', () => {
    const units = adapter.getMessageUnits();
    const ai = units.find((unit) => unit.role === 'assistant')!;
    const message = harvest(adapter, units).messages.find((item) => item.id === ai.id)!;

    expect(message.markdown).toContain('### 一、世界模型');
    expect(message.markdown).toContain('| 模块 | 说明 |');
    expect(message.markdown).toContain('$x^2$');
    expect(message.markdown).toContain('```text\nconst world = createWorld();\nworld.tick();\n```');
    expect(message.markdown).not.toContain('思考：应该先讲世界模型');
    expect(message.markdown).not.toContain('本回答由 AI 生成');
    expect(message.markdown).not.toContain('朗读');
    expect(message.markdown).not.toContain('复制');
  });

  it('会话 ID、标题与新对话判定', () => {
    expect(adapter.getConversationId()).toBe('11111111-2222-3333-4444-555555555555');
    expect(adapter.isNewChatPage()).toBe(false);
    expect(adapter.getConversationTitle()).toBe('修仙游戏制作能力');

    history.pushState({}, '', '/');
    expect(adapter.isNewChatPage()).toBe(true);
    expect(adapter.getConversationId()).toMatch(/^pending-/);
  });

  it('composer 用包含 file input 的容器作为身份，并能拿到上传入口', () => {
    const ref = adapter.getActiveComposer();
    expect(ref).toBeTruthy();
    expect(ref!.editor.tagName).toBe('TEXTAREA');
    expect(ref!.form.querySelector('textarea._27c9245')).toBe(ref!.editor);
    expect(ref!.conversationId).toBeNull();
    expect(ref!.draft).toBe(false);

    const input = adapter.getUploadInput(ref!);
    expect(input?.getAttribute('accept')).toContain('.md');
    expect(adapter.countAttachmentChips(ref!)).toBe(0);
  });

  it('新对话控件与挤压目标存在', () => {
    expect(adapter.getNewChatControl()?.textContent).toContain('开启新对话');
    expect(adapter.getSqueezeTarget()).toBe(document.querySelector('._7780f2e'));
  });

  it('节点能定位回所属消息', () => {
    const paragraph = document.querySelector('.ds-assistant-message-main-content p')!;
    const unit = adapter.getUnitForNode(paragraph.firstChild);
    expect(unit?.id).toBe('6');
    expect(unit?.role).toBe('assistant');
  });
});
