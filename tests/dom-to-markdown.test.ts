import { describe, expect, it } from 'vitest';
import { domToMarkdown, fragmentToMarkdown, stripDirectives } from '../src/core/dom-to-markdown';

function convert(html: string): string {
  const holder = document.createElement('div');
  holder.innerHTML = html;
  return domToMarkdown(holder);
}

describe('DOM → Markdown 转换', () => {
  it('保留标题层级', () => {
    const md = convert('<h1>一级</h1><h3>三级</h3>');
    expect(md).toContain('# 一级');
    expect(md).toContain('### 三级');
  });

  it('保留粗体、斜体、行内代码与链接', () => {
    const md = convert('<p>这里有 <strong>重点</strong>、<em>倾向</em>、<code>fn()</code> 和 <a href="https://x.com">链接</a>。</p>');
    expect(md).toContain('**重点**');
    expect(md).toContain('*倾向*');
    expect(md).toContain('`fn()`');
    expect(md).toContain('[链接](https://x.com)');
  });

  it('代码块保留语言标记与换行', () => {
    const md = convert('<pre><code class="language-ts">const a = 1;\nconst b = 2;</code></pre>');
    expect(md).toContain('```ts');
    expect(md).toContain('const a = 1;\nconst b = 2;');
    expect(md.trim().endsWith('```')).toBe(true);
  });

  it('嵌套列表保持缩进', () => {
    const md = convert('<ul><li>父项<ul><li>子项</li></ul></li><li>第二项</li></ul>');
    expect(md).toContain('- 父项');
    expect(md).toContain('  - 子项');
    expect(md).toContain('- 第二项');
  });

  it('有序列表使用序号', () => {
    const md = convert('<ol><li>第一</li><li>第二</li></ol>');
    expect(md).toContain('1. 第一');
    expect(md).toContain('2. 第二');
  });

  it('表格转换为 GFM 表格并转义竖线', () => {
    const md = convert(
      '<table><tbody><tr><th>方案</th><th>说明</th></tr><tr><td>A</td><td>a|b</td></tr></tbody></table>',
    );
    expect(md).toContain('| 方案 | 说明 |');
    expect(md).toContain('| --- | --- |');
    expect(md).toContain('| A | a\\|b |');
  });

  it('引用块逐行加 >', () => {
    const md = convert('<blockquote><p>第一行</p><p>第二行</p></blockquote>');
    expect(md).toContain('> 第一行');
    expect(md).toContain('> 第二行');
  });

  it('跳过按钮与装饰性图标，不污染正文', () => {
    const md = convert(
      '<p>正文<button>复制</button><svg><path d="M0"/></svg><img src="https://www.google.com/s2/favicons?domain=x.com"></p>',
    );
    expect(md).toBe('正文');
  });

  it('图片保留为 Markdown 图片', () => {
    const md = convert('<p><img alt="示意图" src="https://cdn.example.com/a.png"></p>');
    expect(md).toContain('![示意图](https://cdn.example.com/a.png)');
  });

  it('选区只覆盖表格片段时仍能还原为表格', () => {
    document.body.innerHTML =
      '<table><tbody><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></tbody></table>';
    const tbody = document.querySelector('tbody') as HTMLElement;
    const range = document.createRange();
    range.selectNodeContents(tbody);
    const md = fragmentToMarkdown(range.cloneContents());
    expect(md).toContain('| A | B |');
    expect(md).toContain('| 1 | 2 |');
  });

  it('去掉可编辑模块的包裹指令并保留正文分行', () => {
    const raw = [
      ':::writing{variant="document" id="58321"}',
      '# 今日新闻速览',
      '',
      '**2026年11月23日｜星期一**',
      '',
      '## 重庆本地',
      '',
      '正文内容。',
      ':::',
    ].join('\n');

    const out = stripDirectives(raw);
    expect(out).not.toContain(':::');
    expect(out).toContain('# 今日新闻速览');
    expect(out.split('\n').length).toBeGreaterThan(5);
  });

  it('DOM 里的裸指令文本按块级 Markdown 导出，不被压成一行', () => {
    document.body.innerHTML =
      '<div id="root"><p>开头</p>:::writing{variant="document" id="1"}\n# 标题\n\n正文段落\n:::<p>结尾</p></div>';
    const md = domToMarkdown(document.getElementById('root') as HTMLElement);
    expect(md).not.toContain(':::');
    expect(md).toContain('# 标题');
    expect(md).toContain('正文段落');
    expect(md).toContain('开头');
    expect(md).toContain('结尾');
  });

  it('不产生三连空行', () => {
    const md = convert('<div><div><p>一</p></div></div><div><p>二</p></div>');
    expect(md).not.toContain('\n\n\n');
  });

  it('块级包裹的图片不再丢失', () => {
    const md = convert(
      '<div data-d-component="image"><div><img alt="生成图" src="https://cdn.example.com/a.png"></div></div>',
    );
    expect(md).toContain('![生成图](https://cdn.example.com/a.png)');
  });

  it('figure 的图片与图注各输出一次，轮播图全部保留', () => {
    const md = convert(
      '<figure><img alt="图一" src="https://cdn.example.com/1.png"><img alt="图二" src="https://cdn.example.com/2.png"><figcaption>合集说明</figcaption></figure>',
    );
    expect(md.match(/!\[图一\]/g)).toHaveLength(1);
    expect(md.match(/!\[图二\]/g)).toHaveLength(1);
    expect(md.match(/合集说明/g)).toHaveLength(1);
  });

  it('表格单元格里的图片保留为行内图片', () => {
    const md = convert(
      '<table><tbody><tr><th>类型</th></tr><tr><td><img alt="单元格图" src="https://cdn.example.com/cell.png"></td></tr></tbody></table>',
    );
    expect(md).toContain('![单元格图](https://cdn.example.com/cell.png)');
  });

  it('data: 图片输出占位而不是 base64', () => {
    const md = convert('<p><img alt="草图" src="data:image/gif;base64,AAAA"></p>');
    expect(md).toContain('[图片：草图]');
    expect(md).not.toContain('data:image');
  });

  it('视频、音频、iframe、canvas 都有占位或链接', () => {
    const md = convert(
      '<video src="https://cdn.example.com/v.mp4" title="演示"></video><audio src="https://cdn.example.com/a.mp3"></audio><iframe title="交互图表" src="https://cdn.example.com/widget"></iframe><canvas aria-label="趋势图"></canvas>',
    );
    expect(md).toContain('[视频：演示](https://cdn.example.com/v.mp4)');
    expect(md).toContain('[音频](https://cdn.example.com/a.mp3)');
    expect(md).toContain('[交互组件：交互图表](https://cdn.example.com/widget)');
    expect(md).toContain('[图表：趋势图]');
  });

  it('DIL 沙箱不输出无意义的 runner 链接', () => {
    const md = convert(
      '<iframe title="DIL execution sandbox" src="https://cdn.platform.openai.com/deployments/dil/v15/runner.html"></iframe>',
    );
    expect(md).toBe('[交互组件：DIL execution sandbox]');
  });

  it('文件下载链接输出为文件卡', () => {
    const md = convert(
      '<p><a download="报告.pdf" href="https://cdn.example.com/report.pdf">报告.pdf</a></p>',
    );
    expect(md).toBe('[文件：报告.pdf](https://cdn.example.com/report.pdf)');
  });

  it('KaTeX 行内与块级公式还原为 LaTeX，不重复文本', () => {
    const inline =
      '<span class="katex"><span class="katex-mathml"><math><semantics><annotation encoding="application/x-tex">x^2</annotation></semantics></math></span><span class="katex-html">x2</span></span>';
    const md = convert(`<p>公式 ${inline} 结束</p>`);
    expect(md).toContain('$x^2$');
    expect(md).not.toContain('x2x^2');

    const display =
      '<div class="katex-display"><span class="katex"><span class="katex-mathml"><math><semantics><annotation encoding="application/x-tex">\\int_0^1 x\\,dx</annotation></semantics></math></span><span class="katex-html">∫</span></span></div>';
    expect(convert(display)).toContain('$$\n\\int_0^1 x\\,dx\n$$');
  });

  it('缺少 TeX 的公式输出占位', () => {
    expect(convert('<span class="katex"><span class="katex-html">x2</span></span>')).toBe('[公式]');
  });

  it('可编辑模块只输出一次标记，正文结构保留', () => {
    const md = convert(
      '<div contenteditable="true" role="textbox"><h3>可编辑文稿</h3><div contenteditable="true"><p>嵌套正文</p></div></div>',
    );
    expect(md.match(/> \[可编辑模块\]/g)).toHaveLength(1);
    expect(md).toContain('### 可编辑文稿');
    expect(md).toContain('嵌套正文');
  });

  it('操作栏容器整块跳过，不把“复制/操作”混入正文', () => {
    const md = convert(
      '<div><p>正文</p><div class="group/block-actions"><button>复制</button><span>操作</span></div></div>',
    );
    expect(md).toBe('正文');
  });

  it('data-markdown-copy=exclude 只在没有块级正文时跳过', () => {
    expect(convert('<div><p>正文</p><div data-markdown-copy="exclude"><span>复制</span></div></div>')).toBe('正文');
    expect(convert('<div data-markdown-copy="exclude"><p>这段要保留</p></div>')).toContain('这段要保留');
  });

  it('DETAILS 只跳过 summary，不误删正文里的同名字符串', () => {
    const md = convert('<details><summary>展开</summary><p>正文里也有 展开 两个字</p></details>');
    expect(md).toContain('正文里也有 展开 两个字');
  });

  it('blob 图片只留占位，并截断整段提示词 alt', () => {
    const longAlt = '极简矢量插画'.repeat(30);
    const md = convert(`<img alt="${longAlt}" src="blob:https://gemini.google.com/abc" />`);
    expect(md).toContain('[图片：极简矢量插画');
    expect(md.length).toBeLessThan(80);
  });

  it('Gemini 正文包装里的内容不被当成操作栏丢弃', () => {
    const md = convert(
      '<div class="questionnaire-container hide-from-message-actions"><p>问卷题干</p></div>',
    );
    expect(md).toContain('问卷题干');
  });

  it('交互卡、生成文件与问卷输出结构化占位', () => {
    expect(
      convert(
        '<mini-app class="hide-from-message-actions"><div class="rrc-title">销量对比</div><iframe title="预览" src="blob:https://x/y"></iframe></mini-app>',
      ),
    ).toContain('[交互组件：销量对比]');

    const file = convert(
      '<generated-file><div class="title-container">库存.csv 导出</div><table><tr><td>SKU-101</td></tr></table></generated-file>',
    );
    expect(file).toContain('[文件：库存.csv]');
    expect(file).not.toContain('SKU-101');

    const form = convert(
      '<questionnaire><div class="questionnaire-container hide-from-message-actions"><div class="step-title">选一个</div><button class="list-option-item">选项 A</button><button class="list-option-item">选项 B</button></div></questionnaire>',
    );
    expect(form).toContain('[交互问卷：选一个]');
    expect(form).toContain('- 选项 A');
    expect(form).toContain('- 选项 B');
  });

  it('GLM 代码块按 .line-content 还原，不把行号拼进代码', () => {
    const md = convert(
      '<pre class="code-block"><div class="code-line"><span class="line-number">1</span><span class="line-content">const a = 1;</span></div><div class="code-line"><span class="line-number">2</span><span class="line-content">console.log(a);</span></div></pre>',
    );
    expect(md).toContain('const a = 1;\nconsole.log(a);');
    expect(md).not.toContain('1const');
    expect(md).not.toContain('2console');
  });

  it('GLM 的 <eq> 公式还原为 TeX，缺失时给占位', () => {
    expect(
      convert(
        '<p>结果是 <eq><span class="katex"><annotation encoding="application/x-tex">x^2</annotation></span></eq>。</p>',
      ),
    ).toContain('$x^2$');
    expect(convert('<eq><span class="katex-html">x2</span></eq>')).toBe('[公式]');
  });

  it('GLM .code-preview：语言取 toolbar，行号与缩进不入正文', () => {
    const md = convert(`
      <div class="code-preview code">
        <div class="toolbar"><div class="toolbar-controls"><div class="title">python</div></div><div class="actions"><button>复制</button></div></div>
        <div class="body"><div class="preview-pane"></div>
          <pre class="code-pane"><code>
            <span class="code-line"><span class="line-number">1</span><span class="line-content">a = 1</span></span>
            <span class="code-line"><span class="line-number">2</span><span class="line-content">b = 2</span></span>
          </code></pre>
        </div>
      </div>`);
    expect(md).toContain('```python\na = 1\nb = 2\n```');
    expect(md).not.toMatch(/^python$/m);
    expect(md).not.toContain('          1');
  });

  it('GLM report-card 只输出文件名与类型，不拼接元信息', () => {
    const md = convert(
      '<div class="report-container"><div class="report-card"><div class="file-info"><div class="file-name">A.html</div>' +
        '<div class="file-meta"><span class="file-type">html</span><span class="file-separator">·</span><span class="file-size">4.17KB</span></div></div>' +
        '<div class="file-actions"><button>下载</button></div></div></div>',
    );
    expect(md).toBe('[文件：A.html（html · 4.17KB）]');
    expect(md).not.toContain('htmlhtml');
  });
});
