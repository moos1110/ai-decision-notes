import { describe, expect, it } from 'vitest';
import { ensureMarkdown, plainToMarkdown, renderMarkdown } from '../src/core/markdown';

describe('Markdown 渲染', () => {
  it('渲染标题、列表、粗体与行内代码', () => {
    const html = renderMarkdown('## 小标题\n\n- 第一项\n- **重点**\n\n`code()`');
    expect(html).toContain('<h2>小标题</h2>');
    expect(html).toContain('<li>第一项</li>');
    expect(html).toContain('<strong>重点</strong>');
    expect(html).toContain('<code>code()</code>');
  });

  it('GFM 表格被包进横向滚动容器', () => {
    const html = renderMarkdown('| 方案 | 容量 |\n| --- | --- |\n| 格子 | 40 |');
    expect(html).toContain('class="aidn-md__table"');
    expect(html).toContain('<table>');
    expect(html).toContain('<td>格子</td>');
  });

  it('链接强制新窗口打开', () => {
    const html = renderMarkdown('[示例](https://example.com)');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  it('剥离脚本与内联样式，http(s) 图片保留并安全加载', () => {
    const html = renderMarkdown(
      '<script>alert(1)</script>\n\n<img src="https://a/b.png" alt="示意图">\n\n<p style="color:red">段落</p>',
    );
    expect(html).not.toContain('script');
    expect(html).toContain('<img');
    expect(html).toContain('alt="示意图"');
    expect(html).toContain('loading="lazy"');
    expect(html).toContain('referrerpolicy="no-referrer"');
    expect(html).not.toContain('style=');
    expect(html).toContain('段落');
  });

  it('data: 图片退回占位，iframe/video 继续拦截', () => {
    const img = renderMarkdown('![草图](data:image/png;base64,AAAA)');
    expect(img).not.toContain('<img');
    expect(img).toContain('[图片：草图]');

    const embed = renderMarkdown('<iframe src="https://x.example"></iframe><video src="https://x.example/v.mp4"></video>');
    expect(embed).not.toContain('<iframe');
    expect(embed).not.toContain('<video');
  });

  it('拦截 javascript: 链接', () => {
    const html = renderMarkdown('[点我](javascript:alert(1))');
    expect(html).not.toContain('javascript:');
  });

  it('空文本返回空字符串', () => {
    expect(renderMarkdown('')).toBe('');
    expect(renderMarkdown('   ')).toBe('');
  });

  it('相同输入命中缓存且结果一致', () => {
    const text = '**缓存**测试';
    expect(renderMarkdown(text)).toBe(renderMarkdown(text));
  });
});

describe('纯文本回退', () => {
  it('转义 Markdown 标记并保留换行', () => {
    const md = plainToMarkdown('第一行 *不是斜体*\n第二行');
    expect(md).toContain('\\*不是斜体\\*');
    expect(md).toContain('  \n');
  });

  it('转换失败时回退为纯文本（半截列表结构丢失）', () => {
    const plain = '这是一段足够长的原始文字，用来测试回退阈值是否生效，应该超过二十四个字符。';
    const broken = '- ';
    expect(ensureMarkdown(broken, plain)).toBe(plainToMarkdown(plain));
  });

  it('转换质量足够时保留 Markdown', () => {
    const md = '| A | B |\n| --- | --- |\n| 1 | 2 |';
    expect(ensureMarkdown(md, 'A B 1 2')).toBe(md);
  });
});
