import { beforeEach, describe, expect, it } from 'vitest';
import { GlmAdapter } from '../src/adapters/glm';
import { harvest, resetHarvestCache } from '../src/core/collector';
import { loadFixture } from './helpers/fixture';

describe('智谱清言 GLM 适配层', () => {
  let adapter: GlmAdapter;

  beforeEach(() => {
    loadFixture('glm-new.html', '/');
    adapter = new GlmAdapter();
  });

  it('只在 chatglm.cn 生效，不匹配旧站', () => {
    expect(adapter.matches('https://chatglm.cn/')).toBe(true);
    expect(adapter.matches('https://chatglm.cn/chat/general/abc')).toBe(true);
    expect(adapter.matches('https://original.chatglm.cn/')).toBe(false);
    expect(adapter.matches('https://www.chatglm.cn/')).toBe(false);
    expect(adapter.matches('https://chat.deepseek.com/')).toBe(false);
  });

  it('首页：新对话、pending ID、标题', () => {
    expect(adapter.isNewChatPage()).toBe(true);
    expect(adapter.newChatUrl()).toBe('https://chatglm.cn/');
    const first = adapter.getConversationId();
    expect(first).toMatch(/^pending-glm-/);
    expect(adapter.rotateConversationId()).not.toBe(first);
    expect(adapter.getConversationTitle()).toBe('新对话');
  });

  it('composer 是 .chat-sender 内的 textarea，无 form', () => {
    const ref = adapter.getActiveComposer();
    expect(ref).toBeTruthy();
    expect(ref!.editor.tagName).toBe('TEXTAREA');
    expect(ref!.editor.className).toContain('el-textarea__inner');
    expect(ref!.form.className).toContain('chat-sender');
    expect(ref!.placement).toBe('home');
    expect(ref!.draft).toBe(true);
    expect(adapter.getComposer()).toBe(ref!.editor);
  });

  it('上传 input 只取 composer 内的文件输入，排除头像 input', () => {
    const ref = adapter.getActiveComposer()!;
    const input = adapter.getUploadInput(ref);
    expect(input).toBeTruthy();
    expect(input!.classList.contains('file-input')).toBe(true);
    expect(input!.multiple).toBe(true);
    expect(input!.getAttribute('accept')).toBeNull();
  });

  it('新对话入口是「新对话」，不是「创建任务」', () => {
    const control = adapter.getNewChatControl();
    expect(control).toBeTruthy();
    expect(control!.getAttribute('aria-label')).toBe('新对话');
    expect(control!.classList.contains('sidebar-projects__row-add')).toBe(false);
  });

  it('首页没有消息、不忙、可安全分栏', () => {
    expect(adapter.getMessageUnits()).toEqual([]);
    expect(adapter.getTurnKeys()).toEqual([]);
    expect(adapter.supportsMessageIndex()).toBe(false);
    expect(adapter.isBusy()).toBe(false);
    expect(adapter.isStreaming()).toBe(false);
    expect(adapter.getUnavailableReason()).toBeNull();
    expect(adapter.getSqueezeTarget()?.tagName).toBe('MAIN');
  });

  it('模式切换是「对话 / 任务」两个按钮', () => {
    const modes = Array.from(document.querySelectorAll('.mode-switch__item')).map((el) =>
      (el.textContent ?? '').trim(),
    );
    expect(modes).toEqual(['对话', '任务']);
    expect(document.querySelector('.mode-switch__item--active')?.textContent?.trim()).toBe('对话');
  });

  it('会话 ID 按路由解析', () => {
    history.pushState({}, '', '/chat/general/abc123');
    expect(adapter.getConversationId()).toBe('abc123');

    history.pushState({}, '', '/chat/claw9/def456');
    expect(adapter.getConversationId()).toBe('def456');

    history.pushState({}, '', '/chat/group/grp7');
    expect(adapter.getConversationId()).toBe('grp7');

    history.pushState({}, '', '/chat/showcase/show5');
    expect(adapter.getConversationId()).toBe('show5');
  });
});

describe('智谱清言 GLM 消息采集（真实会话夹具）', () => {
  let adapter: GlmAdapter;
  let messages: ReturnType<typeof harvest>['messages'];

  beforeEach(() => {
    loadFixture('glm-chat-sample.html', '/chat/agent/8f6f861e7a50cd46');
    resetHarvestCache();
    adapter = new GlmAdapter();
    messages = harvest(adapter, adapter.getMessageUnits()).messages;
  });

  it('行属性提供稳定 ID、角色与轮次键', () => {
    const units = adapter.getMessageUnits();
    expect(units.map((unit) => [unit.role, unit.id])).toEqual([
      ['user', '6b0b9acd0a7992f9c0b09b2a_user'],
      ['assistant', '6b0b9acd0a7992f9c0b09b2a_assistant'],
      ['user', '6b0b9c390a7992f9c0b09c48_user'],
      ['assistant', '6b0b9c390a7992f9c0b09c48_assistant'],
    ]);
    expect(units.every((unit) => unit.index === -1)).toBe(true);
    expect(units.map((unit) => unit.order)).toEqual([0, 1, 2, 3]);
    expect(adapter.getTurnKeys()).toEqual(['6b0b9acd0a7992f9c0b09b2a', '6b0b9c390a7992f9c0b09c48']);
    expect(adapter.getConversationTitle()).toBe('能力展示请求');
    expect(messages).toHaveLength(4);
  });

  it('缺少平台 ID 时按 history+role、再按哈希兜底', () => {
    const row = document.querySelector('[data-message-id]')!;
    row.removeAttribute('data-message-id');
    expect(adapter.getMessageUnits()[0].id).toBe('6b0b9acd0a7992f9c0b09b2a_user');

    row.removeAttribute('data-history-id');
    expect(adapter.getMessageUnits()[0].id).toMatch(/^[0-9a-z]{6,8}$/);
  });

  it('正文根覆盖全部 part-bubble 与报告卡', () => {
    const units = adapter.getMessageUnits();
    expect(units[0].contentElement.className).toContain('user-message-item__text-content');
    expect(units[1].contentElement.className).toContain('assistant-message-item__content');
    expect(units[1].contentElement.querySelectorAll('.part-bubble').length).toBeGreaterThan(2);
    expect(units[1].contentElement.querySelector('.report-card')).toBeTruthy();
  });

  it('代码块带语言、无行号；报告卡只输出文件名', () => {
    const md = messages[1].markdown;
    expect(md).toContain('```python');
    expect(md).toContain('# 简单的销售额移动平均');
    expect(md).not.toMatch(/^python$/m);
    expect(md).not.toContain('          1');
    expect(md).toContain('[文件：前端样式速查手册_示例.html（html · 4.17KB）]');
    expect(md).not.toContain('htmlhtml');
    expect(md).toContain('$FV = PV \\times (1+r)^n$');
    expect(md).toContain(
      '![示例图片：老式书店内景](https://sfile.chatglm.cn/demo/bookstore.jpg)',
    );
    expect(md).toContain('| 书名 | 类别 | 本周销量 | 环比 |');
  });

  it('widget 占位一次且带可读地址', () => {
    const md = messages[1].markdown;
    expect(md.split('[交互组件').length - 1).toBe(1);
    expect(md).not.toContain('saved_resource');
  });

  it('状态决定忙闲：loading 忙，error/intervene/abort 不忙', () => {
    const rows = document.querySelectorAll<HTMLElement>('.chat-list__message-row');
    const last = rows[rows.length - 1];
    expect(adapter.isBusy()).toBe(false);
    expect(adapter.getMessageUnits()[3].streaming).toBe(false);

    last.setAttribute('data-message-status', 'loading');
    expect(adapter.isBusy()).toBe(true);
    expect(adapter.getMessageUnits()[3].streaming).toBe(true);

    for (const status of ['error', 'intervene', 'abort', 'aborted', 'finish']) {
      last.setAttribute('data-message-status', status);
      expect({ status, busy: adapter.isBusy() }).toEqual({ status, busy: false });
      expect({ status, streaming: adapter.getMessageUnits()[3].streaming }).toEqual({
        status,
        streaming: false,
      });
    }
  });

  it('消息定位与节点归属', () => {
    const units = adapter.getMessageUnits();
    const row = document.querySelector('[data-message-id="6b0b9acd0a7992f9c0b09b2a_assistant"]')!;
    const paragraph = row.querySelector('.markdown-body p')!;
    expect(adapter.getUnitForNode(paragraph)?.id).toBe(units[1].id);
    expect(adapter.getUnitForNode(document.querySelector('textarea'))).toBeNull();
    expect(adapter.findMessageElement(units[1].id)).toBe(units[1].element);
  });

  it('无 main，分栏走 .layout-main', () => {
    expect(document.querySelector('main')).toBeNull();
    expect(adapter.getSqueezeTarget()?.className).toContain('layout-main');
    expect(adapter.supportsMessageIndex()).toBe(false);
  });
});

describe('智谱清言 GLM 任务边界（合成夹具）', () => {
  let adapter: GlmAdapter;

  beforeEach(() => {
    loadFixture('glm-task-edge.html', '/chat/general/edge123');
    resetHarvestCache();
    adapter = new GlmAdapter();
  });

  it('agent 正文保留，todo 进度跳过', () => {
    const md = harvest(adapter, adapter.getMessageUnits()).messages[3].markdown;
    expect(md).toContain('任务正文：已经生成迁移脚本。');
    expect(md).not.toContain('步骤一');
  });

  it('stop 按钮与审批态', () => {
    expect(adapter.isBusy()).toBe(true);
    document.querySelector('.todo-status')?.classList.remove('in_progress');
    expect(adapter.isBusy()).toBe(false);

    const stop = document.createElement('button');
    stop.className = 'send-button--stop';
    document.querySelector('.send-action')!.appendChild(stop);
    expect(adapter.isBusy()).toBe(true);
    stop.remove();

    document.querySelector('.chat-sender')!.classList.add('chat-sender--approval');
    expect(adapter.getComposerRefs()).toHaveLength(0);
    expect(adapter.getActiveComposer()).toBeNull();
  });

  it('采不到消息时给出可区分的提示', () => {
    expect(adapter.getUnavailableReason()).toBeNull();

    const list = document.querySelector('.chat-list')!;
    list.innerHTML = '';
    expect(adapter.getUnavailableReason()).toContain('未识别到智谱清言对话消息');

    list.innerHTML = '<div class="history-loading"></div>';
    expect(adapter.getUnavailableReason()).toContain('正在加载历史消息');

    list.innerHTML = '<div class="agent-output"><div class="todo-card">进行中</div></div>';
    expect(adapter.getUnavailableReason()).toContain('任务 / Agent');
  });
});
