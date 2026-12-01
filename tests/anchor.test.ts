import { beforeEach, describe, expect, it } from 'vitest';
import { anchorFromQuote, anchorToRange, matchAnchor, rangeToAnchor } from '../src/core/anchor';
import { buildTextIndex, elementToPlainText } from '../src/core/text';

function mount(html: string): HTMLElement {
  document.body.innerHTML = `<div id="root">${html}</div>`;
  return document.getElementById('root') as HTMLElement;
}

function selectOffsets(root: HTMLElement, start: number, end: number): Range {
  const index = buildTextIndex(root);
  const range = anchorToRange(index, { start, end });
  if (!range) throw new Error('无法构造 Range');
  return range;
}

describe('文本索引', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('块级元素前后插入换行，偏移与纯文本一致', () => {
    const root = mount('<p>第一段</p><p>第二段</p>');
    const index = buildTextIndex(root);
    expect(index.text).toBe('\n第一段\n\n第二段\n');
    expect(elementToPlainText(root)).toBe('第一段\n\n第二段');
  });

  it('跳过按钮、脚本与装饰性节点', () => {
    const root = mount('<p>正文<button>复制</button><script>var a=1</script></p>');
    expect(buildTextIndex(root).text).toContain('正文');
    expect(buildTextIndex(root).text).not.toContain('复制');
    expect(buildTextIndex(root).text).not.toContain('var a');
  });
});

describe('选区 → 锚点', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('同一段落内的选区偏移正确', () => {
    const root = mount('<p>建议采用 PostgreSQL 作为主数据库。</p>');
    const range = selectOffsets(root, 5, 15);
    const anchor = rangeToAnchor(range, root, 'm1');
    expect(anchor).not.toBeNull();
    expect(anchor?.text).toBe(indexTextSlice(root, 5, 15));
    expect(anchor?.messageId).toBe('m1');
    expect(anchor?.prefix.length).toBeLessThanOrEqual(32);
  });

  it('跨段落选中时保留换行结构', () => {
    const root = mount('<p>第一段内容</p><p>第二段内容</p>');
    const index = buildTextIndex(root);
    const start = index.text.indexOf('第一段');
    const end = index.text.indexOf('第二段') + '第二段内容'.length;
    const anchor = rangeToAnchor(selectOffsets(root, start, end), root, 'm1');
    expect(anchor?.text).toBe('第一段内容\n\n第二段内容');
  });

  it('空选区不产生锚点', () => {
    const root = mount('<p>内容</p>');
    const textNode = root.querySelector('p')?.firstChild as Text;
    const range = document.createRange();
    range.setStart(textNode, 1);
    range.setEnd(textNode, 1);
    expect(rangeToAnchor(range, root, 'm1')).toBeNull();
  });
});

describe('重锚定', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('DOM 重建后仍能按文本定位', () => {
    const root = mount('<p>建议采用 PostgreSQL 作为主数据库。</p>');
    const anchor = rangeToAnchor(selectOffsets(root, 5, 15), root, 'm1');
    // 等价重建：节点全是新的
    const rebuilt = mount('<div><p>建议采用 PostgreSQL 作为主数据库。</p></div>');
    const index = buildTextIndex(rebuilt);
    const span = matchAnchor(index, anchor!);
    expect(span).not.toBeNull();
    expect(index.text.slice(span!.start, span!.end)).toBe(anchor!.text);
  });

  it('前文插入内容导致偏移漂移时仍能定位', () => {
    const root = mount('<p>固定前缀。建议采用 PostgreSQL 作为主数据库。</p>');
    const anchor = rangeToAnchor(selectOffsets(root, 6, 16), root, 'm1');
    const shifted = mount('<p>新增的一段很长的前言内容。<br>固定前缀。建议采用 PostgreSQL 作为主数据库。</p>');
    const span = matchAnchor(buildTextIndex(shifted), anchor!);
    expect(span).not.toBeNull();
    expect(buildTextIndex(shifted).text.slice(span!.start, span!.end)).toBe(anchor!.text);
  });

  it('重复文本优先选择离原偏移最近的一处', () => {
    const html = '<p>重复内容</p><p>重复内容</p><p>重复内容</p>';
    const root = mount(html);
    const index = buildTextIndex(root);
    const secondAt = index.text.indexOf('重复内容', index.text.indexOf('重复内容') + 1);
    const anchor = { messageId: 'm1', start: secondAt, end: secondAt + 4, text: '重复内容', prefix: '', suffix: '' };
    const span = matchAnchor(index, anchor);
    expect(span?.start).toBe(secondAt);
  });

  it('内容被改写后返回 null，而不是错误定位', () => {
    const root = mount('<p>完全不同的内容</p>');
    const anchor = {
      messageId: 'm1',
      start: 0,
      end: 6,
      text: '已经不存在的这段话',
      prefix: '',
      suffix: '',
    };
    expect(matchAnchor(buildTextIndex(root), anchor)).toBeNull();
  });
});

describe('旧数据回填', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('可以用纯文本引文反推锚点', () => {
    const root = mount('<p>前缀：可以增加 Tab 键快速切换目标的机制。</p>');
    const anchor = anchorFromQuote(root, 'm1', '可以增加 Tab 键快速切换目标的机制');
    expect(anchor).not.toBeNull();
    expect(root.textContent).toContain(anchor!.text);
    const range = anchorToRange(buildTextIndex(root), anchor!);
    expect(range?.toString()).toBe('可以增加 Tab 键快速切换目标的机制');
  });
});

function indexTextSlice(root: HTMLElement, start: number, end: number): string {
  return buildTextIndex(root).text.slice(start, end);
}
