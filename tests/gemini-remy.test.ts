import { beforeEach, describe, expect, it } from 'vitest';
import { GeminiAdapter } from '../src/adapters/gemini';
import { harvest, resetHarvestCache } from '../src/core/collector';
import { captureSelection } from '../src/core/selection';
import { loadFixture } from './helpers/fixture';

/**
 * Gemini 工作模式（Remy）真实快照裁剪：
 * 第 1 轮覆盖代码/表格/公式/图片/时间线/SVG/步骤卡，第 2 轮覆盖交互网页卡、
 * 生成文件、图片轮播与多步问卷。
 */
describe('Gemini 工作模式（Remy）', () => {
  let adapter: GeminiAdapter;
  let messages: ReturnType<typeof harvest>['messages'];

  beforeEach(() => {
    loadFixture('gemini-remy-sample.html', '/app/2d7795a77a8ff89a');
    resetHarvestCache();
    adapter = new GeminiAdapter();
    messages = harvest(adapter, adapter.getMessageUnits()).messages;
  });

  it('两轮问答、稳定 ID 与标题', () => {
    expect(adapter.getMessageUnits().map((unit) => [unit.role, unit.index, unit.id])).toEqual([
      ['user', 0, 'u_a62a96164e18fb01'],
      ['assistant', 1, 'r_a62a96164e18fb01'],
      ['user', 2, 'u_ca40e5e032528a63'],
      ['assistant', 3, 'r_ca40e5e032528a63'],
    ]);
    expect(adapter.getConversationTitle()).toBe('当前对话的功能范围说明');
    expect(adapter.getUnavailableReason()).toBeNull();
    expect(adapter.isBusy()).toBe(false);
    expect(messages).toHaveLength(4);
  });

  it('用户消息不重复屏幕阅读器里的「你说」', () => {
    expect(messages[0].markdown).toContain('现在把你所有的能力展示出来');
    expect(messages[0].markdown).not.toContain('你说');
  });

  it('交互卡输出带标题的占位，SVG 只输出一次图表占位', () => {
    const md = messages[1].markdown;
    expect(md).toContain('[交互组件：摄影曝光三角交互实验室]');
    expect(md).toContain('[交互组件：2025年全球主流车企新能源销量对比]');
    expect(md.split('[图表：SVG]')).toHaveLength(2);
  });

  it('代码、表格、公式与图片按原有规则导出', () => {
    const md = messages[1].markdown;
    expect(md).toContain('```python');
    expect(md).toContain('```sql');
    expect(md).toContain('| 运输方式 | 典型跨境时效 | 单位重量成本 | 适用货物类型 | 碳排放强度 |');
    expect(md).toContain('S_p = \\frac{E[R_p] - R_f}');
    expect(md).toContain('![詹姆斯·韦伯太空望远镜，AI 生成]');
    // 生成图是 blob:，只留占位；alt 是整段提示词，必须截断
    expect(md).toMatch(/\[图片：A minimalist[^\]]{1,90}…\]/);
  });

  it('时间线与步骤卡按正文导出，不混入装饰编号', () => {
    const md = messages[1].markdown;
    expect(md).toContain('WHATWG 工作组成立');
    expect(md).toContain('评估现场环境安全耗时约 5 秒');
    expect(md).not.toContain('1评估现场环境安全');
  });

  it('生成文件只导出文件名，不导出预览表格', () => {
    const md = messages[3].markdown;
    expect(md).toContain('[文件：retail_inventory_sample.csv]');
    expect(md).not.toContain('SKU-101');
    expect(md).not.toContain('安全库存');
  });

  it('无标题交互卡退化为纯占位，不写「预览」', () => {
    const md = messages[3].markdown;
    expect(md).toContain('[交互组件]');
    expect(md).not.toContain('[交互组件：预览]');
    expect(md).toContain('[交互组件：东京与伦敦上半年平均最高气温趋势]');
    expect(md).toContain('[交互组件：示例：平衡型养老金配置结构]');
    expect(md).toContain('[交互组件：农田土壤与生态采样准备清单]');
  });

  it('问卷导出题干与全部选项', () => {
    const md = messages[3].markdown;
    expect(md).toContain('[交互问卷：你最想深入了解上面哪一类前端呈现能力？]');
    expect(md).toContain('- 内联交互式网页卡片（如滑块计算器、动态图表）');
    expect(md).toContain('- 多媒体与文件交付（PDF 报告、Excel 表格、幻灯片）');
    expect(md).toContain('- 暂时不需要，先看看就行');
  });

  it('轮播图片全部保留', () => {
    const md = messages[3].markdown;
    for (const name of ['Golden Gate Bridge', 'Tower Bridge', 'Akashi Kaikyo Bridge', 'Millau']) {
      expect(md).toContain(name);
    }
  });

  it('整条消息的 message-actions-hover-boundary 不阻止划词', () => {
    const paragraph = document.querySelector('.markdown p')!;
    const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
    const text = walker.nextNode() as Text;
    expect(text.textContent).toBeTruthy();

    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, Math.min(12, text.textContent!.length));
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);

    const result = captureSelection(adapter);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.selection.quote.trim().length).toBeGreaterThan(0);
  });
});
