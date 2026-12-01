import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { waitForPanel } from './lib/wait-panel.mjs';

/**
 * 通用性验证：把扩展跑在「经典 ChatGPT DOM」上（没有 data-chatgpt-search-*，只有
 * data-message-author-role + .markdown），确认它不是只对某一条会话快照生效。
 */
const EXT = path.resolve('dist');
const FIXTURE = fs.readFileSync('tests/fixtures/legacy-chatgpt.html', 'utf8');
const DOWNLOADS = './.e2e-tmp/aidn/downloads-legacy';

fs.rmSync(DOWNLOADS, { recursive: true, force: true });
fs.mkdirSync(DOWNLOADS, { recursive: true });

fs.rmSync('./.e2e-tmp/aidn/profile-legacy', { recursive: true, force: true });
const browser = await chromium.launchPersistentContext('./.e2e-tmp/aidn/profile-legacy', {
  headless: false,
  executablePath: chromium.executablePath(),
  acceptDownloads: true,
  args: [
    `--disable-extensions-except=${EXT}`,
    `--load-extension=${EXT}`,
    '--window-position=-2400,-2400',
    '--window-size=1440,900',
  ],
  viewport: { width: 1440, height: 900 },
});

const page = await browser.newPage();
page.on('pageerror', (err) => console.log('[pageerror]', err.message));

await page.route('https://chatgpt.com/**', async (route) => {
  const url = route.request().url();
  if (url.includes('/cdn/') || url.endsWith('.svg') || url.endsWith('.ico')) return route.fulfill({ status: 404, body: '' });
  return route.fulfill({
    status: 200,
    contentType: 'text/html; charset=utf-8',
    body: FIXTURE.replace('<head>', '<head><base href="https://chatgpt.com/">'),
  });
});

await page.goto('https://chatgpt.com/c/legacy-demo-conversation', { waitUntil: 'domcontentloaded' });
await waitForPanel(page);

const footer = () =>
  page.evaluate(
    () => document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector('.aidn-footer')?.textContent ?? '',
  );

console.log('footer at load (流式中):', await footer());
console.log(
  'harvested messages:',
  await page.evaluate(() => ({
    authorRole: document.querySelectorAll('[data-message-author-role]').length,
    unitKey: document.querySelectorAll('[data-chatgpt-search-unit-key]').length,
  })),
);

// 模拟流式结束
await page.evaluate(() => document.querySelector('.result-streaming')?.classList.remove('result-streaming'));
await page.waitForTimeout(1800);
console.log('footer after stream ends:', await footer());

// 划词标注
const box = await page.evaluate(() => {
  const p = document.querySelectorAll('[data-message-author-role="assistant"] .markdown p')[0];
  p?.scrollIntoView({ block: 'center' });
  const r = p?.getBoundingClientRect();
  return r ? { x: r.left, y: r.top + 6, w: Math.min(r.width - 6, 260), h: 12 } : null;
});
if (!box) throw new Error('未找到可标注的 AI 段落');
await page.mouse.move(box.x + 2, box.y);
await page.mouse.down();
await page.mouse.move(box.x + box.w, box.y + box.h, { steps: 12 });
await page.mouse.up();
await page.waitForTimeout(400);

const clicked = await page.evaluate(() => {
  const bar = document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector('.aidn-toolbar');
  const btn = [...(bar?.querySelectorAll('button') ?? [])].find((b) => b.textContent?.includes('认可'));
  if (!btn) return false;
  const r = btn.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
});
if (!clicked) throw new Error('悬浮态度栏未出现');
await page.mouse.click(clicked.x, clicked.y);
await page.waitForTimeout(400);
console.log(
  'cards:',
  await page.evaluate(
    () => document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelectorAll('.aidn-card').length ?? 0,
  ),
);

// 导出
await page.evaluate(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  [...(root?.querySelectorAll('.aidn-header__actions button') ?? [])].find((b) => b.textContent?.includes('导出'))?.click();
});
await page.waitForTimeout(500);
const dialogInfo = await page.evaluate(() => {
  const dialog = document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector('.aidn-dialog');
  return {
    boxText: dialog?.querySelector('.aidn-warning')?.textContent?.slice(0, 160),
    modeChecked: [...(dialog?.querySelectorAll('.aidn-choice input') ?? [])].map((i) => i.checked),
  };
});
console.log('export dialog:', JSON.stringify(dialogInfo));

const [download] = await Promise.all([
  page.waitForEvent('download', { timeout: 20000 }),
  page.evaluate(() => {
    const dialog = document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector('.aidn-dialog');
    [...(dialog?.querySelectorAll('.aidn-dialog__foot button') ?? [])].find((b) => b.textContent?.includes('生成并下载'))?.click();
  }),
]);
const target = path.join(DOWNLOADS, download.suggestedFilename());
await download.saveAs(target);
const text = fs.readFileSync(target, 'utf8');
console.log('file:', path.basename(target), fs.statSync(target).size, 'bytes');
console.log('rounds:', (text.match(/### 第 \d+ 轮/g) ?? []).length);
console.log('has user+ai:', text.includes('**用户：**') && text.includes('**AI：**'));
console.log('has code fence:', text.includes('```ts'));
console.log('has table:', text.includes('| 方案 | 容量 |'));
console.log('prompt inserted:', text.includes('【新对话上下文接续说明】'));
console.log('attitude recorded:', text.includes('**态度：** ✅ 认可'));

await browser.close();
