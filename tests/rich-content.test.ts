import { beforeEach, describe, expect, it } from 'vitest';
import { ChatGptAdapter } from '../src/adapters/chatgpt';
import { harvest, resetHarvestCache } from '../src/core/collector';
import { loadRichFixture } from './helpers/fixture';

describe('复杂内容回复采集', () => {
  let adapter: ChatGptAdapter;

  beforeEach(() => {
    loadRichFixture();
    resetHarvestCache();
    adapter = new ChatGptAdapter();
  });

  it('识别用户与 AI 两条消息，用户附件进入附录', () => {
    const units = adapter.getMessageUnits();
    expect(units.map((unit) => [unit.role, unit.index])).toEqual([
      ['user', 0],
      ['assistant', 2],
    ]);

    const { messages } = harvest(adapter, units);
    const user = messages[0];
    expect(user.markdown).toContain('请展示一下复杂内容');
    expect(user.markdown).toContain('**媒体与附件**');
    expect(user.markdown).toContain('[文件：需求.pdf](https://cdn.example.com/req.pdf)');
    expect(user.attachments).toBe(1);
  });

  it('AI 回复的富内容全部有交代，操作栏与装饰节点不混入', () => {
    const units = adapter.getMessageUnits();
    const ai = harvest(adapter, units).messages[1];

    // 正文内的媒体/公式/可编辑块
    expect(ai.markdown).toContain('![行内图](https://cdn.example.com/inline.png)');
    expect(ai.markdown).toContain('![生成图](https://cdn.example.com/gen.png)');
    expect(ai.markdown).toContain('图 1 生成图');
    expect(ai.markdown).toContain('![单元格图](https://cdn.example.com/cell.png)');
    expect(ai.markdown).toContain('[图片：内联数据图]');
    expect(ai.markdown).toContain('$x^2$');
    expect(ai.markdown).toContain('$$\n\\int_0^1 x\\,dx\n$$');
    expect(ai.markdown).toContain('> [可编辑模块]');
    expect(ai.markdown).toContain('用户可以修改这段文字');
    expect(ai.markdown).toContain('[视频：功能演示](https://cdn.example.com/demo.mp4)');
    expect(ai.markdown).toContain('[交互组件：交互图表](https://cdn.example.com/widget)');
    expect(ai.markdown).toContain('[图表：趋势图]');
    expect(ai.markdown).toContain('[文件：报告.pdf](https://cdn.example.com/report.pdf)');
    expect(ai.markdown).toContain('这段正文不应被当成操作栏跳过');

    // 正文之外的媒体进入附录
    expect(ai.markdown).toContain('**媒体与附件**');
    expect(ai.markdown).toContain('![正文外图片](https://cdn.example.com/outside.png)');
    expect(ai.markdown).toContain('- 交互组件：能力对比组件（跨域内容未导出）');

    // 操作栏、隐藏沙箱、data: 原串都不应出现
    expect(ai.markdown).not.toContain('复制表格');
    expect(ai.markdown).not.toContain('操作\n');
    expect(ai.markdown).not.toContain('data:image');
    expect(ai.markdown).not.toContain('DIL execution sandbox');

    expect(ai.attachments).toBeGreaterThanOrEqual(9);
    expect(ai.mediaSignature).toMatch(/^\d+:/);
  });

  it('同长度图片 URL 变化会让缓存失效并重新生成 Markdown', () => {
    const units = adapter.getMessageUnits();
    const first = harvest(adapter, units).messages[1].markdown;
    expect(first).toContain('https://cdn.example.com/gen.png');

    // 长度相同，只有内容变化：旧的 textContent 签名不会失效，必须靠媒体指纹
    const img = document.querySelector<HTMLImageElement>('img[alt="生成图"]');
    img?.setAttribute('src', 'https://cdn.example.com/genB.png');

    const second = harvest(adapter, units).messages[1].markdown;
    expect(second).toContain('https://cdn.example.com/genB.png');
    expect(second).not.toContain('https://cdn.example.com/gen.png');
  });
});
