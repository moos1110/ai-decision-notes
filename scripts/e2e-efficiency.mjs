import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { waitForPanel } from './lib/wait-panel.mjs';

/**
 * 回归「操作效率」：
 *  工具栏键帽 → Alt+1 快捷键标记 → / 聚焦搜索 → 导出预览/复制
 *  → 数据管理搜索/筛选/排序/定位 → 面板删除撤销。
 */
const EXT = path.resolve('dist');
const FIXTURE = fs.readFileSync('tests/fixtures/chatgpt-sample.html', 'utf8');
const SHOTS = './.e2e-tmp/aidn/efficiency';
const PROFILE = './.e2e-tmp/aidn/profile-efficiency';

fs.rmSync(SHOTS, { recursive: true, force: true });
fs.mkdirSync(SHOTS, { recursive: true });
fs.rmSync(PROFILE, { recursive: true, force: true });

const context = await chromium.launchPersistentContext(PROFILE, {
  headless: false,
  executablePath: chromium.executablePath(),
  args: [
    `--disable-extensions-except=${EXT}`,
    `--load-extension=${EXT}`,
    '--window-position=-2400,-2400',
    '--window-size=1440,900',
    '--no-first-run',
    '--no-default-browser-check',
  ],
  viewport: { width: 1440, height: 900 },
});

const page = await context.newPage();
page.on('pageerror', (err) => console.log('[efficiency][pageerror]', err.message));

await page.route('https://chatgpt.com/**', async (route) => {
  const url = route.request().url();
  if (url.includes('/cdn/') || url.endsWith('.svg') || url.endsWith('.ico')) return route.fulfill({ status: 404, body: '' });
  return route.fulfill({
    status: 200,
    contentType: 'text/html; charset=utf-8',
    body: FIXTURE.replace('<head>', '<head><base href="https://chatgpt.com/">'),
  });
});

await page.goto('https://chatgpt.com/c/e2e-efficiency-conversation', { waitUntil: 'domcontentloaded' });
await waitForPanel(page);

const wait = (ms) => page.waitForTimeout(ms);

async function shadowEval(fn, arg) {
  return page.evaluate(fn, arg);
}

async function waitShadow(selector, timeout = 8000) {
  await page.waitForFunction(
    (sel) => Boolean(document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector(sel)),
    selector,
    { timeout },
  );
}

async function shadowClick(selector, text) {
  return shadowEval(
    ({ selector, text }) => {
      const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
      const target = [...(root?.querySelectorAll(selector) ?? [])].find((el) => !text || el.textContent?.includes(text));
      if (!target) return false;
      target.click();
      return true;
    },
    { selector, text },
  );
}

async function countCards() {
  return shadowEval(
    () => document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelectorAll('.aidn-card').length ?? -1,
  );
}

async function selectParagraph(index) {
  const box = await page.evaluate((i) => {
    const paragraphs = document.querySelectorAll('[data-markdown-text-style="assistant-message"] p');
    const el = paragraphs[i];
    if (!el) return null;
    el.scrollIntoView({ block: 'center' });
    const rect = el.getBoundingClientRect();
    return { x: rect.left, y: rect.top + 6, w: Math.min(rect.width - 6, 320), h: 12 };
  }, index);
  if (!box) return false;
  await page.mouse.move(box.x + 2, box.y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.w, box.y + box.h, { steps: 14 });
  await page.mouse.up();
  await wait(450);
  return true;
}

async function clickAttitude(label) {
  const point = await page.evaluate((text) => {
    const bar = document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector('.aidn-toolbar');
    if (!bar) return null;
    const btn = [...bar.querySelectorAll('button')].find((b) => b.textContent?.includes(text));
    if (!btn) return null;
    const rect = btn.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  }, label);
  if (!point) return false;
  await page.mouse.click(point.x, point.y);
  await wait(400);
  return true;
}

async function waitToast(text) {
  await page.waitForFunction(
    (t) => {
      const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
      return [...(root?.querySelectorAll('.aidn-toast__text') ?? [])].some((el) => el.textContent?.includes(t));
    },
    text,
    { timeout: 8000 },
  );
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

// —— 1. 先标注一条，再选中另一段检查键帽与快捷键
if (!(await selectParagraph(0))) throw new Error('夹具里找不到可划词的段落');
if (!(await clickAttitude('认可'))) throw new Error('态度按钮没有出现');
await wait(700);
assert((await countCards()) === 1, '标注后应有 1 张卡片');

if (!(await selectParagraph(1))) throw new Error('第二段选区失败');
const keycaps = await shadowEval(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  return [...(root?.querySelectorAll('.aidn-toolbar__key') ?? [])].map((el) => el.textContent?.trim() ?? '');
});
console.log('[efficiency] keycaps:', JSON.stringify(keycaps));
assert(keycaps.length === 4, `工具栏应有 4 个键帽，实际 ${keycaps.length}`);
assert(keycaps.join(',') === '1,2,3,4', `键帽内容不对：${keycaps.join(',')}`);

// Alt+1 快捷键标记（选区仍在）
const beforeShortcut = await countCards();
await page.keyboard.press('Alt+1');
await wait(600);
const afterShortcut = await countCards();
console.log('[efficiency] cards after Alt+1:', afterShortcut);
assert(afterShortcut === beforeShortcut + 1, `Alt+1 未新增标注：${beforeShortcut} → ${afterShortcut}`);

// —— 2. `/` 聚焦面板搜索框
await page.keyboard.press('/');
await wait(300);
const focusInfo = await shadowEval(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  const active = root?.activeElement;
  return {
    tag: active?.tagName ?? null,
    inSearch: Boolean(active?.closest?.('.aidn-search')),
  };
});
console.log('[efficiency] focus after /:', JSON.stringify(focusInfo));
assert(focusInfo.tag === 'INPUT' && focusInfo.inSearch, `/ 没有聚焦搜索框：${JSON.stringify(focusInfo)}`);

// —— 3. 导出预览与复制
await page.evaluate(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  [...(root?.querySelectorAll('.aidn-header__actions button') ?? [])].find((b) => b.textContent?.includes('导出'))?.click();
});
await waitShadow('.aidn-dialog .aidn-preview-actions');
await wait(250);

assert(await shadowClick('.aidn-dialog .aidn-preview-actions .aidn-btn', '预览'), '找不到预览按钮');
await waitShadow('.aidn-export-preview');
const previewText = await shadowEval(
  () => document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector('.aidn-export-preview')?.textContent ?? '',
);
console.log('[efficiency] preview length:', previewText.length);
assert(previewText.trim().startsWith('#'), '预览内容不是 Markdown 标题开头');

// 渲染视图：同一份预览切换为 HTML 结构
assert(await shadowClick('.aidn-preview-view__tab', '渲染'), '找不到渲染视图标签');
await waitShadow('.aidn-export-preview--rendered .aidn-md');
await wait(200);
const rendered = await shadowEval(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  const md = root?.querySelector('.aidn-export-preview--rendered .aidn-md');
  const count = (selector) => md?.querySelectorAll(selector).length ?? 0;
  return {
    h1: count('h1'),
    h2: count('h2'),
    table: count('table'),
    pre: count('pre'),
    code: count('code'),
  };
});
console.log('[efficiency] rendered preview:', JSON.stringify(rendered));
assert(rendered.h2 > 0, `渲染视图缺少标题：${JSON.stringify(rendered)}`);
assert(rendered.table > 0, `渲染视图缺少表格：${JSON.stringify(rendered)}`);
assert(rendered.h1 + rendered.h2 + rendered.table + rendered.pre > 0, '渲染视图没有可识别的结构');

// 切回原文：<pre> 预览回来
assert(await shadowClick('.aidn-preview-view__tab', '原文'), '找不到原文视图标签');
await waitShadow('pre.aidn-export-preview');
const rawBack = await shadowEval(
  () => document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector('pre.aidn-export-preview')?.textContent ?? '',
);
console.log('[efficiency] raw preview back:', rawBack.length);
assert(rawBack.trim().startsWith('#'), '切回原文后 <pre> 内容为空');

await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: 'https://chatgpt.com' });
assert(await shadowClick('.aidn-dialog .aidn-preview-actions .aidn-btn', '复制内容'), '找不到复制内容按钮');
await waitToast('已复制全文');
assert(await shadowClick('.aidn-dialog .aidn-preview-actions .aidn-btn', '复制文件名'), '找不到复制文件名按钮');
await waitToast('已复制文件名');
await page.screenshot({ path: path.join(SHOTS, '01-export-preview.png') });

// 关闭导出
assert(await shadowClick('.aidn-dialog .aidn-dialog__foot .aidn-btn', '取消'), '找不到取消按钮');
await wait(300);

// —— 4. 数据管理：搜索 / 定位 / 筛选 / 排序
await page.evaluate(() => {
  document
    .getElementById('ai-decision-notes-root')
    ?.shadowRoot?.querySelector('.aidn-header__actions button[aria-label="数据管理"]')
    ?.click();
});
await waitShadow('.aidn-data-row');
await wait(250);

await page.evaluate(() => {
  document
    .getElementById('ai-decision-notes-root')
    ?.shadowRoot?.querySelector('.aidn-data-row__toggle')
    ?.click();
});
await waitShadow('.aidn-data-ann');

const searchTerm = await shadowEval(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  const row = root?.querySelector('.aidn-data-row');
  const title = (row?.querySelector('.aidn-data-row__title')?.textContent ?? '').trim();
  if (title) return title.slice(0, 3);
  const id = (row?.querySelector('.aidn-data-row__id')?.textContent ?? '').replace('#', '').trim();
  return id.slice(0, 6) || 'e2e';
});
await shadowEval((term) => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  const input = root?.querySelector('.aidn-data-search input');
  if (!input) return;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, term);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}, searchTerm);
await wait(350);
const dataCount = await shadowEval(
  () => document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector('.aidn-data-count')?.textContent ?? '',
);
console.log('[efficiency] data search:', JSON.stringify(searchTerm), '→', JSON.stringify(dataCount));
assert(dataCount.includes('匹配 1 / 共'), `数据管理搜索计数不对：${dataCount}`);

const located = await shadowEval(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  const btn = [...(root?.querySelectorAll('.aidn-data-ann__side .aidn-action') ?? [])].find((b) =>
    b.textContent?.includes('定位'),
  );
  if (!btn) return false;
  btn.click();
  return true;
});
assert(located, '当前会话摘要缺少「定位」按钮');
await wait(700);
const locateInfo = await shadowEval(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  return {
    dialogOpen: Boolean(root?.querySelector('.aidn-dialog--wide')),
    outlined: [...document.querySelectorAll('[style]')].some((el) => (el.style?.outline ?? '').includes('2px')),
  };
});
console.log('[efficiency] locate:', JSON.stringify(locateInfo));
assert(locateInfo.dialogOpen === false, '定位后数据管理弹窗没有关闭');
assert(locateInfo.outlined === true, '定位后目标消息没有描边');

// 重新打开，切换筛选与排序
await page.evaluate(() => {
  document
    .getElementById('ai-decision-notes-root')
    ?.shadowRoot?.querySelector('.aidn-header__actions button[aria-label="数据管理"]')
    ?.click();
});
await waitShadow('.aidn-data-row');
await wait(200);

await shadowClick('.aidn-data-filter button', '有摘要');
await wait(200);
await shadowClick('.aidn-data-filter button', '仅缓存');
await wait(200);
await shadowClick('.aidn-data-filter button', '全部');
await wait(200);
await shadowEval(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  const select = root?.querySelector('.aidn-data-sort');
  if (!select) return;
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
  setter?.call(select, 'annotations-desc');
  select.dispatchEvent(new Event('change', { bubbles: true }));
});
await wait(250);
const toolbarInfo = await shadowEval(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  return {
    sort: root?.querySelector('.aidn-data-sort')?.value ?? null,
    count: root?.querySelector('.aidn-data-count')?.textContent ?? '',
    hasError: Boolean(root?.querySelector('.aidn-data-error')),
  };
});
console.log('[efficiency] data toolbar:', JSON.stringify(toolbarInfo));
assert(toolbarInfo.sort === 'annotations-desc', '排序未切换');
assert(toolbarInfo.hasError === false, '筛选/排序出现了错误');
assert(toolbarInfo.count.includes('共'), '筛选后缺少计数');
await page.screenshot({ path: path.join(SHOTS, '02-data-toolbar.png') });
await shadowClick('.aidn-dialog--wide .aidn-dialog__foot .aidn-btn', '关闭');
await wait(300);

// —— 5. 删除撤销（默认开启，删除应直接执行并出现撤销按钮）
const beforeDelete = await countCards();
await page.evaluate(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  const card = root?.querySelector('.aidn-card');
  const btn = [...(card?.querySelectorAll('.aidn-card__actions .aidn-action--danger') ?? [])].find((b) =>
    b.textContent?.includes('删除'),
  );
  btn?.click();
});
await wait(450);
const afterDelete = await countCards();
const toastInfo = await shadowEval(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  return {
    text: root?.querySelector('.aidn-toast__text')?.textContent ?? '',
    action: root?.querySelector('.aidn-toast__action')?.textContent ?? '',
  };
});
console.log('[efficiency] delete:', JSON.stringify({ beforeDelete, afterDelete, toastInfo }));
assert(afterDelete === beforeDelete - 1, `删除后卡片数应减 1：${beforeDelete} → ${afterDelete}`);
assert(toastInfo.text.includes('已删除 1 条摘要'), `删除 toast 文案不对：${toastInfo.text}`);
assert(toastInfo.action.includes('撤销'), `删除 toast 缺少撤销按钮：${toastInfo.action}`);

assert(await shadowClick('.aidn-toast__action', '撤销'), '找不到撤销按钮');
await wait(700);
const afterUndo = await countCards();
console.log('[efficiency] cards after undo:', afterUndo);
assert(afterUndo === beforeDelete, `撤销后卡片数未恢复：${afterUndo}`);
await page.screenshot({ path: path.join(SHOTS, '03-undo-delete.png') });

await page.close();
await context.close();
console.log('efficiency scenario done');
