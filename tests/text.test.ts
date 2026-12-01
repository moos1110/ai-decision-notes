import { describe, expect, it } from 'vitest';
import { buildTextIndex, elementToPlainText } from '../src/core/text';

describe('文本索引跳过可编辑模块', () => {
  it('contenteditable 的内容不计入偏移', () => {
    document.body.innerHTML = `
      <div id="root">
        <p>卡片之前</p>
        <div contenteditable="true" role="textbox"><p>可编辑的正文</p></div>
        <p>卡片之后</p>
      </div>
    `;
    const root = document.getElementById('root') as HTMLElement;
    const index = buildTextIndex(root);

    expect(index.text).not.toContain('可编辑的正文');
    expect(index.text).toContain('卡片之前');
    expect(index.text).toContain('卡片之后');
    expect(elementToPlainText(root)).not.toContain('可编辑的正文');
  });

  it('role=textbox 的容器同样被跳过', () => {
    document.body.innerHTML = `
      <div id="root"><div role="textbox"><p>不该出现</p></div><p>保留</p></div>
    `;
    const index = buildTextIndex(document.getElementById('root') as HTMLElement);
    expect(index.text).not.toContain('不该出现');
    expect(index.text).toContain('保留');
  });
});

describe('文本索引跳过非文本与装饰节点', () => {
  it('canvas / select / iframe / video / audio 的兜底文字不计入', () => {
    document.body.innerHTML = `
      <div id="root">
        <p>前</p>
        <canvas>画布回退文字</canvas>
        <select><option>选项A</option></select>
        <iframe>框架回退</iframe>
        <video>视频回退</video>
        <audio>音频回退</audio>
        <p>后</p>
      </div>
    `;
    const text = elementToPlainText(document.getElementById('root') as HTMLElement);
    expect(text).toContain('前');
    expect(text).toContain('后');
    for (const skipped of ['画布回退文字', '选项A', '框架回退', '视频回退', '音频回退']) {
      expect(text).not.toContain(skipped);
    }
  });

  it('aria-hidden 装饰文字与公式不计入偏移', () => {
    document.body.innerHTML = `
      <div id="root">
        <span aria-hidden="true">装饰文字</span>
        <p>正文之前</p>
        <span class="katex"><span class="katex-mathml"><math><semantics><annotation encoding="application/x-tex">x^2</annotation></semantics></math></span><span class="katex-html">x2</span></span>
        <p>正文之后</p>
      </div>
    `;
    const text = elementToPlainText(document.getElementById('root') as HTMLElement);
    expect(text).toContain('正文之前');
    expect(text).toContain('正文之后');
    expect(text).not.toContain('装饰文字');
    expect(text).not.toContain('x2');
    expect(text).not.toContain('x^2');
  });
});
