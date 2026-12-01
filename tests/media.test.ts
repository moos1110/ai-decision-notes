import { beforeEach, describe, expect, it } from 'vitest';
import {
  collectMedia,
  mediaAppendixLine,
  mediaFingerprint,
  mediaPlaceholder,
  resolveMedia,
} from '../src/core/media';

function mount(html: string): HTMLElement {
  document.body.innerHTML = `<div id="root">${html}</div>`;
  return document.getElementById('root') as HTMLElement;
}

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('富内容媒体识别', () => {
  it('识别 http(s) 图片并保留 alt', () => {
    const root = mount('<img alt="生成图" src="https://cdn.example.com/a.png" />');
    const info = resolveMedia(root.querySelector('img')!);
    expect(info).toMatchObject({ kind: 'image', title: '生成图', url: 'https://cdn.example.com/a.png' });
    expect(mediaPlaceholder(info!)).toBe('![生成图](https://cdn.example.com/a.png)');
  });

  it('懒加载图片优先取 data-src，而不是 data: 占位', () => {
    const root = mount(
      '<img alt="懒加载" src="data:image/gif;base64,AAAA" data-src="https://cdn.example.com/lazy.png" />',
    );
    const info = resolveMedia(root.querySelector('img')!);
    expect(info?.url).toBe('https://cdn.example.com/lazy.png');
    expect(info?.inline).toBeUndefined();
  });

  it('blob: 预览图回退到外链里的原图地址', () => {
    const root = mount(
      '<a href="https://cdn.example.com/full.png"><img alt="生成图" src="blob:https://chatgpt.com/abc" /></a>',
    );
    expect(resolveMedia(root.querySelector('img')!)?.url).toBe('https://cdn.example.com/full.png');
  });

  it('data:/blob: 图片只记 inline，不保留原串', () => {
    const root = mount(
      '<img alt="草图" src="data:image/gif;base64,AAAA" /><img alt="临时" src="blob:https://chatgpt.com/abc" />',
    );
    const [dataImg, blobImg] = Array.from(root.querySelectorAll('img'));
    expect(resolveMedia(dataImg)).toMatchObject({ kind: 'image', inline: 'data' });
    expect(resolveMedia(dataImg)?.url).toBeUndefined();
    expect(resolveMedia(blobImg)).toMatchObject({ kind: 'image', inline: 'blob' });
    expect(mediaPlaceholder(resolveMedia(dataImg)!)).toBe('[图片：草图]');
  });

  it('跳过头像、favicon、hidden 与操作栏里的图', () => {
    const root = mount(`
      <img class="avatar" src="https://cdn.example.com/avatar.png" />
      <div class="avatar"><img src="data:image/jpeg;base64,AAAA" /></div>
      <img src="https://www.google.com/s2/favicons?domain=x" />
      <div hidden><img alt="隐藏" src="https://cdn.example.com/hidden.png" /></div>
      <button><img alt="按钮图标" src="https://cdn.example.com/icon.png" /></button>
      <div class="group/block-actions"><img alt="操作图标" src="https://cdn.example.com/action.png" /></div>
      <img alt="正文图" src="https://cdn.example.com/body.png" />
    `);
    const list = collectMedia(root);
    expect(list.map((item) => item.title)).toEqual(['正文图']);
  });

  it('相同 URL 只收集一次', () => {
    const root = mount(`
      <img alt="图一" src="https://cdn.example.com/same.png" />
      <div><img alt="图二" src="https://cdn.example.com/same.png" /></div>
    `);
    expect(collectMedia(root)).toHaveLength(1);
  });

  it('skipInside 只返回正文根之外的媒体', () => {
    const root = mount(`
      <div id="body"><img alt="正文内" src="https://cdn.example.com/in.png" /></div>
      <div><img alt="正文外" src="https://cdn.example.com/out.png" /></div>
    `);
    const body = document.getElementById('body') as HTMLElement;
    const list = collectMedia(root, { skipInside: body });
    expect(list.map((item) => item.title)).toEqual(['正文外']);
  });

  it('附件容器里只有图片时收集图片，不造空文件卡', () => {
    const root = mount(
      '<div data-testid="attachment-preview"><img alt="预览" src="https://cdn.example.com/preview.png" /></div>',
    );
    expect(collectMedia(root).map((item) => [item.kind, item.title])).toEqual([['image', '预览']]);
  });

  it('识别文件卡与 DIL 组件，DIL 不写无意义链接', () => {
    const root = mount(`
      <a download="需求.pdf" href="https://cdn.example.com/req.pdf">需求.pdf</a>
      <div data-dil-response="1" aria-label="能力对比">
        <iframe src="https://cdn.platform.openai.com/deployments/dil/v15/runner.html"></iframe>
      </div>
    `);
    const list = collectMedia(root);
    expect(list.map((item) => [item.kind, item.title, item.url])).toEqual([
      ['file', '需求.pdf', 'https://cdn.example.com/req.pdf'],
      ['widget', '能力对比', undefined],
    ]);
    expect(mediaAppendixLine(list[0])).toBe('- [文件：需求.pdf](https://cdn.example.com/req.pdf)');
    expect(mediaAppendixLine(list[1])).toBe('- 交互组件：能力对比（跨域内容未导出）');
  });

  it('占位与附录覆盖视频、图表与内联图', () => {
    const root = mount(`
      <video src="https://cdn.example.com/demo.mp4" title="功能演示"></video>
      <canvas aria-label="趋势图"></canvas>
      <img alt="草图" src="data:image/gif;base64,AAAA" />
    `);
    const list = collectMedia(root);
    expect(mediaPlaceholder(list[0])).toBe('[视频：功能演示](https://cdn.example.com/demo.mp4)');
    expect(mediaPlaceholder(list[1])).toBe('[图表：趋势图]');
    expect(mediaAppendixLine(list[2])).toBe('- 图片：草图（内联数据，未导出）');
  });

  it('指纹随 URL 变化', () => {
    const first = mount('<img alt="图" src="https://cdn.example.com/a.png" />');
    const one = mediaFingerprint(collectMedia(first));
    const second = mount('<img alt="图" src="https://cdn.example.com/b.png" />');
    const two = mediaFingerprint(collectMedia(second));
    expect(one).not.toBe(two);
    expect(mediaFingerprint([])).toBe('0');
  });
});
