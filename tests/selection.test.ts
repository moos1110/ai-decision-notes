import { beforeEach, describe, expect, it } from 'vitest';
import { ChatGptAdapter } from '../src/adapters/chatgpt';
import { captureSelection } from '../src/core/selection';
import { rangeToPlainText } from '../src/core/text';
import { loadRichFixture } from './helpers/fixture';

const CONVERSATION = 'conv-selection';

function buildDom(): void {
  document.body.innerHTML = `
    <div class="thread-scroll-container" style="overflow-y:auto">
      <div data-chatgpt-search-unit-key="${CONVERSATION}:0:user" data-chatgpt-search-message-ids="u1">
        <div data-user-message-bubble="true"><div class="whitespace-pre-wrap">这是用户自己的问题</div></div>
      </div>
      <div data-chatgpt-search-unit-key="${CONVERSATION}:2:assistant" data-chatgpt-search-message-ids="a1">
        <div data-markdown-text-style="assistant-message">
          <p>第一段：建议采用 PostgreSQL 作为主数据库。</p>
          <p>第二段：<strong>Redis</strong> 作为缓存。</p>
          <ul><li>列表项一</li><li>列表项二</li></ul>
          <pre><code>line1
line2</code></pre>
        </div>
      </div>
      <div data-chatgpt-search-unit-key="${CONVERSATION}:3:user" data-chatgpt-search-message-ids="u2">
        <div data-user-message-bubble="true"><div class="whitespace-pre-wrap">第二个用户问题</div></div>
      </div>
    </div>
  `;
}

function selectRange(startNode: Node, startOffset: number, endNode: Node, endOffset: number): void {
  const range = document.createRange();
  range.setStart(startNode, startOffset);
  range.setEnd(endNode, endOffset);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

describe('纯文本提取', () => {
  it('保留段落换行与代码块换行', () => {
    buildDom();
    const root = document.querySelector('[data-markdown-text-style="assistant-message"]') as HTMLElement;
    const range = document.createRange();
    range.selectNodeContents(root);
    const text = rangeToPlainText(range);
    expect(text).toContain('第一段：建议采用 PostgreSQL 作为主数据库。');
    expect(text).toContain('第二段：Redis 作为缓存。');
    expect(text).toContain('列表项一');
    expect(text).toContain('line1\nline2');
    expect(text).toContain('\n');
  });
});

describe('划词标注的选区捕获', () => {
  let adapter: ChatGptAdapter;

  beforeEach(() => {
    buildDom();
    adapter = new ChatGptAdapter();
  });

  it('跨段落选中时完整保存原文并带上消息 ID', () => {
    const paragraphs = document.querySelectorAll('[data-markdown-text-style="assistant-message"] p');
    const first = paragraphs[0].firstChild as Text;
    const second = paragraphs[1].lastChild as Text;
    selectRange(first, 0, second, second.length);

    const result = captureSelection(adapter);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.selection.quote).toContain('第一段');
    expect(result.selection.quote).toContain('Redis');
    expect(result.selection.messageId).toBe('a1');
    expect(result.selection.messageIndex).toBe(2);
    expect(result.selection.role).toBe('assistant');
  });

  it('选区位于用户消息时拒绝标注', () => {
    const userText = document.querySelector('[data-user-message-bubble] .whitespace-pre-wrap')?.firstChild as Text;
    selectRange(userText, 0, userText, userText.length);
    const result = captureSelection(adapter);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe('user-message');
  });

  it('跨消息选择时给出明确拒绝原因', () => {
    const first = document.querySelector('[data-markdown-text-style="assistant-message"] p')?.firstChild as Text;
    const user2 = document.querySelectorAll('[data-user-message-bubble] .whitespace-pre-wrap')[1]?.firstChild as Text;
    selectRange(first, 0, user2, user2.length);
    const result = captureSelection(adapter);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(['multi-message', 'user-message']).toContain(result.reason);
  });

  it('空选区不触发工具栏', () => {
    const range = document.createRange();
    const text = document.querySelector('p')?.firstChild as Text;
    range.setStart(text, 1);
    range.setEnd(text, 1);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);

    const result = captureSelection(adapter);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe('none');
  });

  it('捕获时同时生成 Markdown 与文本锚点', () => {
    const paragraphs = document.querySelectorAll('[data-markdown-text-style="assistant-message"] p');
    const first = paragraphs[0].firstChild as Text;
    const second = paragraphs[1].lastChild as Text;
    selectRange(first, 0, second, second.length);

    const result = captureSelection(adapter);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.selection.quoteMarkdown).toContain('**Redis**');
    expect(result.selection.anchor).toBeTruthy();
    expect(result.selection.anchor?.messageId).toBe('a1');
    expect(result.selection.anchor?.end).toBeGreaterThan(result.selection.anchor?.start ?? 0);
  });

  it('表格选区能转成 Markdown 表格', () => {
    const body = document.querySelector('[data-markdown-text-style="assistant-message"]') as HTMLElement;
    body.insertAdjacentHTML(
      'beforeend',
      '<table><tbody><tr><th>方案</th><th>容量</th></tr><tr><td>格子</td><td>40</td></tr></tbody></table>',
    );
    const table = body.querySelector('table') as HTMLElement;
    const range = document.createRange();
    range.selectNodeContents(table);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);

    const result = captureSelection(adapter);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.selection.quoteMarkdown).toContain('| 方案 | 容量 |');
  });

  it('代码块内的选区保留原始换行', () => {
    const code = document.querySelector('pre code')?.firstChild as Text;
    selectRange(code, 0, code, code.length);
    const result = captureSelection(adapter);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.selection.quote).toBe('line1\nline2');
  });
});

describe('复杂内容划词', () => {
  let adapter: ChatGptAdapter;

  beforeEach(() => {
    loadRichFixture();
    adapter = new ChatGptAdapter();
  });

  it('只选中图片时给出 media，不生成空引文', () => {
    const img = document.querySelector('figure img') as HTMLElement;
    const range = document.createRange();
    range.selectNode(img);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);

    const result = captureSelection(adapter);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe('media');
  });

  it('公式内部划词视为 media', () => {
    const text = document.querySelector('.katex-html')?.firstChild as Text;
    selectRange(text, 0, text, text.length);
    const result = captureSelection(adapter);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe('media');
  });

  it('消息内可编辑模块拒绝并标记 editable', () => {
    const text = document.querySelector('[contenteditable="true"] p')?.firstChild as Text;
    selectRange(text, 0, text, text.length);
    const result = captureSelection(adapter);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe('editable');
  });

  it('输入框划词静默，不弹“可编辑模块”提示', () => {
    document.body.insertAdjacentHTML(
      'beforeend',
      '<div class="ProseMirror" contenteditable="true"><p>输入框文字</p></div>',
    );
    const text = document.querySelector('.ProseMirror p')?.firstChild as Text;
    selectRange(text, 0, text, 2);
    const result = captureSelection(adapter);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe('composer');
  });

  it('操作栏文字拒绝为 outside-body', () => {
    const text = document.querySelector('[class*="block-actions"] span')?.firstChild as Text;
    selectRange(text, 0, text, text.length);
    const result = captureSelection(adapter);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe('outside-body');
  });

  it('媒体之后的正文仍能建立稳定锚点', () => {
    const text = document.querySelector('[data-markdown-copy="exclude"] p')?.firstChild as Text;
    selectRange(text, 0, text, text.length);
    const result = captureSelection(adapter);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.selection.quote).toBe('这段正文不应被当成操作栏跳过。');
    expect(result.selection.anchor?.text).toBe('这段正文不应被当成操作栏跳过。');
    expect(result.selection.anchor!.end).toBeGreaterThan(result.selection.anchor!.start);
  });
});
