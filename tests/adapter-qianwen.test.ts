import { createRequire } from 'node:module';
import { beforeEach, describe, expect, it } from 'vitest';
import { QianwenAdapter } from '../src/adapters/qianwen';
import { ATTACH_TARGETS } from '../src/adapters/targets';
import { harvest, resetHarvestCache } from '../src/core/collector';
import { loadFixture } from './helpers/fixture';

const CHAT_URL = '/chat/7d83c4360a9345f8bab1798c4a2447e6';
const GO_URL = '/chat/workbench/agent%3Amain%3A004d4773a3104531983a872f5a3e1e1f';
const GO_TASK_ID = 'agent:main:004d4773a3104531983a872f5a3e1e1f';

const nodeRequire = createRequire(import.meta.url);

/**
 * jsdom 既没有 DataTransfer，也没有可构造的 FileList，而 setUploadFiles 依赖两者。
 * 这里只为测试补一个 DataTransfer，它的 files 借用 jsdom 自己的 FileList 实例，
 * 保证 input.files 能通过 WebIDL 类型检查，产品写入路径可以真实执行。
 */
function makeFileList(file: File): FileList {
  const scratch = document.createElement('input');
  scratch.type = 'file';
  const list = scratch.files!;
  const impl = (
    nodeRequire('jsdom/lib/jsdom/living/generated/utils.js') as {
      implForWrapper: (value: unknown) => File[];
    }
  ).implForWrapper(list);
  impl.push(file);
  return list;
}

class TestDataTransfer {
  private stored: File | null = null;
  items = {
    add: (file: File) => {
      this.stored = file;
    },
  };
  get files(): FileList {
    return makeFileList(this.stored ?? new File([], ''));
  }
}

describe('千问适配层（普通聊天）', () => {
  let adapter: QianwenAdapter;

  beforeEach(() => {
    loadFixture('qianwen-chat-sample.html', CHAT_URL);
    resetHarvestCache();
    adapter = new QianwenAdapter();
  });

  it('只匹配 qianwen.com / www.qianwen.com', () => {
    expect(adapter.matches('https://www.qianwen.com/')).toBe(true);
    expect(adapter.matches('https://qianwen.com/chat/abc')).toBe(true);
    expect(adapter.matches('https://chat.qianwen.com/')).toBe(false);
    expect(adapter.matches('https://www.qianwen.com.evil.com/')).toBe(false);
    expect(adapter.matches('https://chat.deepseek.com/')).toBe(false);
    expect(adapter.matches('https://www.doubao.com/chat/1')).toBe(false);
  });

  it('识别会话 ID、标题、新对话入口', () => {
    expect(adapter.getConversationId()).toBe('7d83c4360a9345f8bab1798c4a2447e6');
    expect(adapter.getConversationTitle()).toBe('展示AI前端排版与工具能力');
    expect(adapter.isNewChatPage()).toBe(false);
    expect(adapter.newChatUrl()).toBe('https://www.qianwen.com/');

    const control = adapter.getNewChatControl();
    expect(control).toBeTruthy();
    expect(control!.matches('[data-session-switch-target="new-chat"]')).toBe(true);
    expect(control!.textContent).toContain('新对话');
  });

  it('两轮四条消息：ID 以角色结尾、order 连续', () => {
    const units = adapter.getMessageUnits();
    expect(units.map((unit) => unit.role)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant',
    ]);
    expect(units.map((unit) => unit.order)).toEqual([0, 1, 2, 3]);
    expect(units.every((unit) => unit.index === -1)).toBe(true);
    expect(units.map((unit) => unit.id)).toEqual([
      'xggxEOenDzUQ16PkprnTFZu2gQ_nO_nY:user',
      'xggxEOenDzUQ16PkprnTFZu2gQ_nO_nY:assistant',
      'c3F2siXJnN5wah5Mv194ubkRnmtpHpDJ:user',
      'c3F2siXJnN5wah5Mv194ubkRnmtpHpDJ:assistant',
    ]);
    expect(units[0].contentElement.classList.contains('question-text-card')).toBe(true);
    expect(units[1].contentElement.classList.contains('answer-common-card')).toBe(true);
    expect(adapter.getTurnKeys()).toEqual([
      'xggxEOenDzUQ16PkprnTFZu2gQ_nO_nY',
      'c3F2siXJnN5wah5Mv194ubkRnmtpHpDJ',
    ]);
  });

  it('harvest：用户纯文本，AI 代码带语言、去行号，表格表头只出现一次', () => {
    const messages = harvest(adapter, adapter.getMessageUnits()).messages;
    expect(messages).toHaveLength(4);

    expect(messages[0].markdown).toContain('现在把你所有的能力展示出来');
    expect(messages[0].markdown).not.toContain('```');

    const md = messages[1].markdown;
    expect(md).toContain('```json');
    expect(md).toContain('```yaml');
    expect(md).toContain('```python');
    expect(md).toContain('"flight"');
    expect(md).toContain('Kubernetes 部署片段');
    // react-syntax-highlighter 的行号不能被拼进代码
    expect(md).not.toMatch(/(^|\n)1\{/);
    // sticky 重复表头与操作条都已跳过
    expect((md.match(/\| 大类 \| 具体形式 \| 本文位置 \|/g) ?? []).length).toBe(1);
    expect(md).toContain('富文本排版');
    expect(md).not.toContain('复制表格');
    expect(messages[3].markdown).toContain('还有，而且不少');
  });

  it('composer：Slate 编辑器挂在 data-chat-input-shell 上', () => {
    const ref = adapter.getActiveComposer();
    expect(ref).toBeTruthy();
    expect(ref!.editor.getAttribute('contenteditable')).toBe('true');
    expect(ref!.editor.getAttribute('data-slate-editor')).toBe('true');
    expect(ref!.editor.getAttribute('data-placeholder')).toBe('向千问提问');
    expect(ref!.form.matches('[data-chat-input-shell="true"]')).toBe(true);
    expect(ref!.draft).toBe(false);
    expect(ref!.placement).toBe('thread');
    expect(adapter.getComposer()).toBe(ref!.editor);
  });

  it('不带消息序号、不忙、可分栏', () => {
    expect(adapter.supportsMessageIndex()).toBe(false);
    expect(adapter.isBusy()).toBe(false);
    expect(adapter.isStreaming()).toBe(false);
    expect(adapter.getUnavailableReason()).toBeNull();
    expect(document.querySelector('main')).toBeNull();
    expect(adapter.getSqueezeTarget()?.className).toContain('mainContent-FPQMqL');
  });

  it('定位与滚动：滚动容器、answer wrapper 与正文节点归属', () => {
    const container = adapter.getScrollContainer();
    expect(container).toBeTruthy();
    expect(container!.classList.contains('message-list-scroll-container')).toBe(true);

    const units = adapter.getMessageUnits();
    const answer = adapter.findMessageElement(units[1].id);
    expect(answer).toBeTruthy();
    expect(answer!.matches('[class*="message-select-wrapper-answer"]')).toBe(true);

    const paragraph = units[1].contentElement.querySelector<HTMLElement>('.qk-md-paragraph');
    expect(paragraph).toBeTruthy();
    const unit = adapter.getUnitForNode(paragraph!);
    expect(unit).not.toBeNull();
    expect(unit!.role).toBe('assistant');
    expect(unit!.id).toBe(units[1].id);
  });

  it('动态附件 input：点击附件按钮后挂载动态 input 并完成写入', async () => {
    const ref = adapter.getActiveComposer();
    expect(ref).toBeTruthy();
    expect(adapter.getUploadInput(ref!)).toBeNull();

    let attached = false;
    const trigger = ref!.form.querySelector<HTMLElement>('button[aria-label="添加附件"]');
    expect(trigger).toBeTruthy();
    trigger!.addEventListener(
      'click',
      () => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.md,text/markdown';
        input.addEventListener('change', () => {
          attached = true;
        });
        document.body.appendChild(input);
      },
      { once: true },
    );

    const io = {
      countChips: () => (attached ? 1 : 0),
      hasFilename: (name: string) => attached && name.endsWith('.md'),
    };
    const file = new File(['# md'], '测试_完整上下文_2026-11-30.md', { type: 'text/markdown' });
    const original = Object.getOwnPropertyDescriptor(globalThis, 'DataTransfer')?.value;
    try {
      Object.defineProperty(globalThis, 'DataTransfer', {
        configurable: true,
        writable: true,
        value: TestDataTransfer,
      });
      const outcome = await adapter.attachFile(ref!, file, io);
      expect(outcome).toBe('ok');
      expect(attached).toBe(true);
    } finally {
      Object.defineProperty(globalThis, 'DataTransfer', {
        configurable: true,
        writable: true,
        value: original,
      });
    }
  });

  it('挂载目标包含千问及主域', () => {
    const target = ATTACH_TARGETS.find((item) => item.id === 'qianwen');
    expect(target).toBeTruthy();
    expect(target!.name).toBe('千问');
    expect(target!.newChatUrl).toBe('https://www.qianwen.com/');
    expect(target!.hosts).toContain('www.qianwen.com');
    expect(target!.hosts).toContain('qianwen.com');
  });
});

describe('千问适配层（Go 工作模式）', () => {
  let adapter: QianwenAdapter;

  beforeEach(() => {
    loadFixture('qianwen-go-sample.html', GO_URL);
    resetHarvestCache();
    adapter = new QianwenAdapter();
  });

  it('解码任务 ID 与左侧任务标题', () => {
    expect(adapter.getConversationId()).toBe(GO_TASK_ID);
    expect(adapter.getConversationTitle()).toBe('全面展示前端样式能力');
    expect(adapter.isNewChatPage()).toBe(false);
    expect(adapter.newChatUrl()).toBe('https://www.qianwen.com/chat/workbench');
  });

  it('每轮两个 answer 卡：正文取 execution-process 外的最终回复', () => {
    const units = adapter.getMessageUnits();
    expect(units).toHaveLength(4);
    expect(units.map((unit) => unit.role)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant',
    ]);
    expect(units.map((unit) => unit.order)).toEqual([0, 1, 2, 3]);
    for (const unit of units) {
      expect(unit.id.endsWith(`:${unit.role}`)).toBe(true);
    }
    expect(units[1].contentElement.closest('[class*="execution-process"]')).toBeNull();
    expect(units[3].contentElement.closest('[class*="execution-process"]')).toBeNull();
    expect(units[1].contentElement.classList.contains('answer-common-card')).toBe(true);

    const firstRound = document.querySelector(`.chat-round[data-chat="${units[0].id.split(':').slice(0, -1).join(':')}"]`)!;
    expect(firstRound.querySelectorAll('.answer-common-card').length).toBe(2);
    expect(firstRound.querySelectorAll('[class*="execution-process"] .answer-common-card').length).toBe(1);
  });

  it('harvest：最终回复进入正文，执行过程文字不进入', () => {
    const md = harvest(adapter, adapter.getMessageUnits()).messages[1].markdown;
    expect(md).toContain('做完了。我把能呈现的东西做成了一份 16 章的单文件 HTML 全站');
    expect(md).toContain('| 章节 | 示例行业 | 展示的前端能力 |');
    expect(md).toContain('```python');
    expect(md).not.toContain('读取html-gen技能文档');
    expect(md).not.toContain('已执行代码');
    expect(md).not.toContain('已完成工作');
  });

  it('新任务入口与分栏目标', () => {
    const control = adapter.getNewChatControl();
    expect(control).toBeTruthy();
    expect(control!.textContent).toContain('新任务');
    expect(control!.matches('a[href*="/chat/workbench"]')).toBe(true);
    expect(adapter.getSqueezeTarget()?.tagName).toBe('MAIN');
    expect(adapter.isBusy()).toBe(false);
    expect(adapter.getUnavailableReason()).toBeNull();
  });
});

describe('千问新任务草稿', () => {
  it('/chat/workbench 是草稿：pending ID + 新任务标题', () => {
    loadFixture('qianwen-go-sample.html', '/chat/workbench');
    resetHarvestCache();
    const adapter = new QianwenAdapter();
    expect(adapter.isNewChatPage()).toBe(true);
    expect(adapter.getConversationId()).toMatch(/^pending-qianwen-/);
    expect(adapter.getConversationTitle()).toBe('新任务');
    expect(adapter.newChatUrl()).toBe('https://www.qianwen.com/chat/workbench');
  });
});
