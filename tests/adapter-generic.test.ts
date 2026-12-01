import { afterEach, describe, expect, it } from 'vitest';
import { ChatGptAdapter } from '../src/adapters/chatgpt';
import { harvest } from '../src/core/collector';

/** 通用性：不假定只有一份会话 DOM，也不对未知结构编造数据 */
describe('多容器 / 未知结构', () => {
  afterEach(() => {
    history.pushState({}, '', '/');
  });

  it('分屏或残留 DOM 时，优先选中 URL 指向的会话', () => {
    history.pushState({}, '', '/c/current-conv-id');
    document.body.innerHTML = `
      <div class="thread-scroll-container">
        <div data-chatgpt-search-unit-key="current-conv-id:0:user" data-chatgpt-search-message-ids="cur-u1">
          <div data-user-message-bubble><div class="whitespace-pre-wrap">当前会话的提问</div></div>
        </div>
      </div>
      <div class="thread-scroll-container">
        <div data-chatgpt-search-unit-key="other-conv-id:0:user" data-chatgpt-search-message-ids="other-u1">
          <div data-user-message-bubble><div class="whitespace-pre-wrap">另一个会话的问题一</div></div>
        </div>
        <div data-chatgpt-search-unit-key="other-conv-id:2:assistant" data-chatgpt-search-message-ids="other-a1">
          <div data-markdown-text-style="assistant-message"><p>另一个会话的回答</p></div>
        </div>
      </div>
    `;

    const units = new ChatGptAdapter().getMessageUnits();
    expect(units).toHaveLength(1);
    expect(units[0].id).toBe('cur-u1');
  });

  it('多份 app-shell 副本时只采集活动 shell，且不把回复内的 form 当 composer', () => {
    history.pushState({}, '', '/c/active-conv');
    document.body.innerHTML = `
      <div data-app-shell-active-page="false" style="display:none">
        <div class="thread-scroll-container">
          <div data-chatgpt-search-unit-key="old-conv:0:assistant" data-chatgpt-search-message-ids="old-1">
            <div data-markdown-text-style="assistant-message"><p>历史副本</p></div>
          </div>
        </div>
      </div>
      <div data-app-shell-active-page="true">
        <div class="thread-scroll-container">
          <div data-chatgpt-search-unit-key="active-conv:0:assistant" data-chatgpt-search-message-ids="a-1">
            <div data-markdown-text-style="assistant-message"><p>活动副本</p></div>
            <form data-chatgpt-composer>
              <div class="ProseMirror" contenteditable="true"></div>
              <input type="file" aria-label="附加文件" />
            </form>
          </div>
        </div>
      </div>
    `;

    const adapter = new ChatGptAdapter();
    const units = adapter.getMessageUnits();
    expect(units).toHaveLength(1);
    expect(units[0].id).toBe('a-1');
    expect(adapter.getComposerRefs()).toHaveLength(0);
  });

  it('编辑可编辑模块不会改变兜底消息 ID', () => {
    history.pushState({}, '', '/c/edit-conv');
    document.body.innerHTML = `
      <div data-app-shell-active-page="true">
        <div class="thread-scroll-container">
          <div data-testid="conversation-turn" data-message-author-role="assistant">
            <div class="markdown">
              <p>固定正文</p>
              <div contenteditable="true" role="textbox">可编辑内容 A</div>
            </div>
          </div>
        </div>
      </div>
    `;

    const adapter = new ChatGptAdapter();
    const before = adapter.getMessageUnits()[0]?.id;
    (document.querySelector('[contenteditable="true"]') as HTMLElement).textContent = '可编辑内容 B';
    const after = adapter.getMessageUnits()[0]?.id;
    expect(before).toBeTruthy();
    expect(after).toBe(before);
  });

  it('可编辑模块的裸指令在导出时去掉包裹并保留正文', () => {
    history.pushState({}, '', '/c/writing-conv');
    document.body.innerHTML = `
      <div data-app-shell-active-page="true">
        <div class="thread-scroll-container">
          <div data-chatgpt-search-unit-key="writing-conv:0:assistant" data-chatgpt-search-message-ids="w-1">
            <div data-markdown-text-style="assistant-message">
              <p>开头</p>:::writing{variant="document" id="58321"}
# 今日新闻速览

**2026年11月23日**

## 重庆本地

正文内容。
:::<p>结尾</p>
            </div>
          </div>
        </div>
      </div>
    `;

    const result = harvest(new ChatGptAdapter());
    const markdown = result.messages[0].markdown;
    expect(markdown).not.toContain(':::');
    expect(markdown).toContain('# 今日新闻速览');
    expect(markdown).toContain('正文内容');
    expect(markdown.split('\n').length).toBeGreaterThan(5);
  });

  it('完全没有可识别标记时返回空集合，不编造消息', () => {
    document.body.innerHTML = `
      <div class="thread-scroll-container">
        <main><div>这是一段普通网页文字，没有任何消息语义标记。</div></main>
      </div>
    `;
    const adapter = new ChatGptAdapter();
    expect(adapter.getMessageUnits()).toEqual([]);
    expect(harvest(adapter).messages).toEqual([]);
    expect(adapter.supportsMessageIndex()).toBe(false);
  });

  it('同一会话内重复渲染的消息只保留一条', () => {
    history.pushState({}, '', '/c/generic-conv-0001');
    document.body.innerHTML = `
      <div class="thread-scroll-container">
        <div data-chatgpt-search-unit-key="c1:0:user" data-chatgpt-search-message-ids="dup-u">
          <div data-user-message-bubble><div class="whitespace-pre-wrap">重复渲染的提问</div></div>
        </div>
        <div data-chatgpt-search-unit-key="c1:0:user" data-chatgpt-search-message-ids="dup-u">
          <div data-user-message-bubble><div class="whitespace-pre-wrap">重复渲染的提问</div></div>
        </div>
        <div data-chatgpt-search-unit-key="c1:2:assistant" data-chatgpt-search-message-ids="a1">
          <div data-markdown-text-style="assistant-message"><p>回答</p></div>
        </div>
      </div>
    `;
    const units = new ChatGptAdapter().getMessageUnits();
    expect(units.map((u) => u.id)).toEqual(['dup-u', 'a1']);
  });

  it('无平台消息 ID 时生成稳定兜底 ID，保证刷新后仍能关联', () => {
    history.pushState({}, '', '/c/generic-conv-0001');
    document.body.innerHTML = `
      <div class="thread-scroll-container">
        <div data-message-author-role="assistant"><div class="markdown"><p>没有消息 ID 的回复</p></div></div>
      </div>
    `;
    const adapter = new ChatGptAdapter();
    const first = adapter.getMessageUnits()[0]?.id;
    const second = adapter.getMessageUnits()[0]?.id;
    expect(first).toBeTruthy();
    expect(first).toBe(second);
  });
});
