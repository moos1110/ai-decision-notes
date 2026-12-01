import fs from 'node:fs';
import path from 'node:path';

/** 把页面快照的 body 注入 jsdom，用于验证选择器与转换逻辑 */
export function loadFixture(name: string, url: string, theme = 'light'): void {
  const fixturePath = path.resolve(process.cwd(), 'tests/fixtures', name);
  const html = fs.readFileSync(fixturePath, 'utf8');
  const start = html.indexOf('<body>');
  const end = html.indexOf('</body>');
  document.body.innerHTML = html.slice(start + '<body>'.length, end);
  // 快照的 <title> 也要还原：标题清洗与工作模式判断依赖 document.title
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.trim();
  if (title) document.title = title;
  document.documentElement.className = 'chatgpt-theme';
  document.documentElement.setAttribute('data-theme', theme);
  // 夹具是"已有会话"页面，URL 必须是 /c/<id> 或站点会话路由
  history.pushState({}, '', url);
}

export function loadChatGptFixture(): void {
  loadFixture('chatgpt-sample.html', '/c/5bce2c87-972a-5a7e-966e-166ee6ad3fcb');
}

/** 合成夹具：图片/视频/iframe/公式/可编辑块/附件/正文外媒体 */
export function loadRichFixture(): void {
  loadFixture('rich-content.html', '/c/rich-fixture', 'dark');
}
