import { describe, expect, it } from 'vitest';
import { ACTION_SELECTOR, SITE_SKIP_SELECTOR } from '../src/core/skip';
import { loadFixture } from './helpers/fixture';

const CHATGPT_FIXTURES = [
  { name: 'chatgpt-sample.html', url: '/c/5bce2c87-972a-5a7e-966e-166ee6ad3fcb' },
  { name: 'legacy-chatgpt.html', url: '/c/legacy' },
  { name: 'spa-new-chat.html', url: '/' },
  { name: 'rich-content.html', url: '/c/rich-fixture' },
] as const;

const SITE_FIXTURES = [
  { name: 'deepseek-sample.html', url: '/a/chat/s/11111111-2222-3333-4444-555555555555' },
  { name: 'gemini-sample.html', url: '/app/8f6f861e7a50cd46' },
  { name: 'doubao-chat-sample.html', url: '/chat/63311711316681986' },
  { name: 'doubao-cloud-sample.html', url: '/chat/70000000000000002' },
  { name: 'glm-chat-sample.html', url: '/chat/agent/8f6f861e7a50cd46' },
  { name: 'glm-task-edge.html', url: '/chat/general/edge123' },
  {
    name: 'qianwen-chat-sample.html',
    url: '/chat/7d83c4360a9345f8bab1798c4a2447e6',
  },
  {
    name: 'qianwen-go-sample.html',
    url: '/chat/workbench/agent%3Amain%3A004d4773a3104531983a872f5a3e1e1f',
  },
] as const;

describe('站点跳过选择器', () => {
  it('在 ChatGPT 夹具中命中数为 0，不影响既有页面', () => {
    for (const fixture of CHATGPT_FIXTURES) {
      loadFixture(fixture.name, fixture.url);
      expect({ fixture: fixture.name, count: document.querySelectorAll(SITE_SKIP_SELECTOR).length }).toEqual({
        fixture: fixture.name,
        count: 0,
      });
    }
  });

  it('能识别各站点夹具里的非正文节点', () => {
    for (const fixture of SITE_FIXTURES) {
      loadFixture(fixture.name, fixture.url);
      expect(document.querySelectorAll(SITE_SKIP_SELECTOR).length).toBeGreaterThan(0);
    }
  });

  it('Gemini 的 hide-from-message-actions 是正文包装，不算操作栏', () => {
    const holder = document.createElement('div');
    holder.innerHTML = `
      <div class="questionnaire-container hide-from-message-actions"><p>题干</p></div>
      <div class="conversation-container message-actions-hover-boundary"></div>
      <span class="only-show-to-message-actions"><strong>1.编号</strong></span>
    `;
    expect(holder.querySelector('.hide-from-message-actions')!.matches(ACTION_SELECTOR)).toBe(false);
    // 整条消息的 hover 边界也带同名字符串，不能把消息判成操作栏
    expect(holder.querySelector('.message-actions-hover-boundary')!.matches(ACTION_SELECTOR)).toBe(false);
    // 隐藏副本仍然按操作栏跳过，避免编号重复进入正文
    expect(holder.querySelector('.only-show-to-message-actions')!.matches(ACTION_SELECTOR)).toBe(true);
  });

  it('GLM 只跳过代码工具条与报告卡元信息', () => {
    loadFixture('glm-chat-sample.html', '/chat/agent/8f6f861e7a50cd46');
    expect(document.querySelectorAll('.code-preview .toolbar').length).toBeGreaterThan(0);
    expect(document.querySelectorAll('.report-card .file-meta').length).toBeGreaterThan(0);
    expect(document.querySelectorAll('.report-card').length).toBeGreaterThan(0);
    expect(document.querySelectorAll('.code-preview').length).toBeGreaterThan(0);
  });
});
