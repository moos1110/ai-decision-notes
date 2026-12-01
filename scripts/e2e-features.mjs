import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { waitForPanel } from './lib/wait-panel.mjs';

/** 新功能验收：网页标记 / Markdown 卡片 / 排序菜单 / 高度设置 / 新对话挂载文件 */
const EXT = path.resolve('dist');
const FIXTURE = fs.readFileSync('tests/fixtures/chatgpt-sample.html', 'utf8');
const OUT = './.e2e-tmp/aidn/features';

fs.mkdirSync(OUT, { recursive: true });

fs.rmSync('./.e2e-tmp/aidn/profile-feat', { recursive: true, force: true });
const browser = await chromium.launchPersistentContext('./.e2e-tmp/aidn/profile-feat', {
  headless: false,
  executablePath: chromium.executablePath(),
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
page.on('console', (msg) => {
  if (msg.type() === 'error' && !msg.text().includes('404')) console.log('[console]', msg.text().slice(0, 160));
});

await page.route('https://chatgpt.com/**', async (route) => {
  const url = route.request().url();
  if (url.includes('/cdn/') || url.endsWith('.svg') || url.endsWith('.ico')) return route.fulfill({ status: 404, body: '' });
  return route.fulfill({
    status: 200,
    contentType: 'text/html; charset=utf-8',
    body: FIXTURE.replace('<head>', '<head><base href="https://chatgpt.com/">'),
  });
});

await page.goto('https://chatgpt.com/c/feature-check', { waitUntil: 'domcontentloaded' });
await waitForPanel(page);

/** 真实鼠标拖动选中一个段落 */
async function dragParagraph(index = 0) {
  const box = await page.evaluate((i) => {
    const paragraphs = document.querySelectorAll('[data-markdown-text-style="assistant-message"] p');
    const el = paragraphs[i];
    if (!el) return null;
    el.scrollIntoView({ block: 'center' });
    const rect = el.getBoundingClientRect();
    return { x: rect.left, y: rect.top + 6, w: Math.min(rect.width - 6, 300), h: 12 };
  }, index);
  if (!box) return false;
  await page.mouse.move(box.x + 2, box.y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.w, box.y + box.h, { steps: 12 });
  await page.mouse.up();
  await page.waitForTimeout(500);
  return true;
}

/** Shift 点选：从表格首格选到末格，覆盖整张表 */
async function shiftSelectTable(last = false) {
  const points = await page.evaluate((useLast) => {
    const tables = document.querySelectorAll('[data-markdown-text-style="assistant-message"] table');
    const table = useLast ? tables[tables.length - 1] : tables[0];
    if (!table) return null;
    table.scrollIntoView({ block: 'center' });
    const rows = table.querySelectorAll('tr');
    const first = table.querySelector('th, td');
    const lastRow = rows[rows.length - 1];
    const last = lastRow?.querySelector('td, th');
    if (!first || !last) return null;
    const a = first.getBoundingClientRect();
    const b = last.getBoundingClientRect();
    return { a: { x: a.left + 3, y: a.top + 3 }, b: { x: b.right - 3, y: b.bottom - 3 } };
  }, last);
  if (!points) return false;
  await page.mouse.click(points.a.x, points.a.y);
  await page.keyboard.down('Shift');
  await page.mouse.click(points.b.x, points.b.y);
  await page.keyboard.up('Shift');
  await page.waitForTimeout(500);
  return true;
}

async function clickAttitude(label) {
  const point = await page.evaluate((text) => {
    const bar = document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector('.aidn-toolbar');
    const btn = [...(bar?.querySelectorAll('button') ?? [])].find((b) => b.textContent?.includes(text));
    if (!btn) return null;
    const rect = btn.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  }, label);
  if (!point) return false;
  await page.mouse.click(point.x, point.y);
  await page.waitForTimeout(500);
  return true;
}

// —— 1. 段落标注 → 高亮 + 卡片 Markdown
console.log('drag paragraph:', await dragParagraph(0));
console.log('toolbar visible:', await page.evaluate(() => Boolean(document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector('.aidn-toolbar'))));
console.log('annotate paragraph:', await clickAttitude('认可'));

// —— 1b. 表格标注 → 卡片内 Markdown 表格
console.log('shift select table:', await shiftSelectTable());
console.log('annotate table:', await clickAttitude('待讨论'));

const highlight = await page.evaluate(() => ({
  mode: document.documentElement.getAttribute('data-aidn-hl'),
  registered: [...(window.CSS?.highlights?.keys?.() ?? [])],
  size: window.CSS?.highlights?.size ?? -1,
}));
console.log('highlight:', JSON.stringify(highlight));

const card = await page.evaluate(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  const quote = root?.querySelector('.aidn-quote');
  return {
    hasMarkdown: Boolean(quote?.querySelector('.aidn-md')),
    tables: root?.querySelectorAll('.aidn-quote table').length ?? 0,
    scrollWrappers: root?.querySelectorAll('.aidn-quote .aidn-md__table').length ?? 0,
    scrollable: root?.querySelector('.aidn-quote .aidn-md__table')?.getAttribute('data-scrollable') ?? null,
    scrollable: root?.querySelector('.aidn-quote .aidn-md__table')?.getAttribute('data-scrollable') ?? null,
    paragraphs: root?.querySelectorAll('.aidn-quote p').length ?? 0,
    height: quote?.querySelector('.aidn-md') ? getComputedStyle(quote.querySelector('.aidn-md')).maxHeight : null,
  };
});
console.log('card markdown:', JSON.stringify(card));

const visual = await page.evaluate(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  const quotes = [...(root?.querySelectorAll('.aidn-quote') ?? [])];
  const panel = root?.querySelector('.aidn-panel');
  const card = root?.querySelector('.aidn-card');
  const search = root?.querySelector('.aidn-search input');
  return {
    resolved: document.getElementById('ai-decision-notes-root')?.getAttribute('data-theme'),
    quotes: quotes.map((q) => {
      const self = getComputedStyle(q);
      const before = getComputedStyle(q, '::before');
      return {
        attitude: q.getAttribute('data-attitude'),
        radius: self.borderTopLeftRadius,
        borderLeft: self.borderLeftWidth,
        bg: self.backgroundColor,
        tint: before.backgroundColor,
        shadow: before.boxShadow,
      };
    }),
    panelBorder: panel ? getComputedStyle(panel).borderLeftWidth : null,
    cardBorder: card ? getComputedStyle(card).borderTopWidth : null,
    cardRadius: card ? getComputedStyle(card).borderTopLeftRadius : null,
    searchBorder: search ? getComputedStyle(search).borderTopWidth : null,
    cardShadow: card ? getComputedStyle(card).boxShadow !== 'none' : false,
  };
});
console.log('visual:', JSON.stringify(visual));
if (visual.quotes.some((q) => !q.attitude)) throw new Error('摘要片段缺少 data-attitude');
if (visual.quotes.some((q) => q.tint === 'rgba(0, 0, 0, 0)')) throw new Error('摘要片段没有态度底色');
if (new Set(visual.quotes.map((q) => q.tint)).size < 2) throw new Error('不同态度的底色没有区分');
for (const quote of visual.quotes) {
  if (parseFloat(quote.radius) < 14) throw new Error('摘要片段圆角不足：' + quote.radius);
  if (quote.borderLeft !== '0px') throw new Error('摘要片段仍然有实线左边框');
  if (!quote.shadow.includes('inset')) throw new Error('摘要片段缺少向内渐变：' + quote.shadow);
  const blur = /0px 0px (\d+(?:\.\d+)?)px/.exec(quote.shadow);
  if (!blur || Number(blur[1]) < 2) throw new Error('渐变宽度不足 2px：' + quote.shadow);
}
for (const [name, value] of Object.entries({
  panel: visual.panelBorder,
  card: visual.cardBorder,
  search: visual.searchBorder,
})) {
  if (parseFloat(value) < 1.5) throw new Error(name + ' 边框没有加粗：' + value);
}
if (visual.cardBorder && parseFloat(visual.cardBorder) < 1.5) throw new Error('卡片边框没有加粗');
if (parseFloat(visual.cardRadius) < 14) throw new Error('卡片圆角不足：' + visual.cardRadius);
if (!visual.cardShadow) throw new Error('卡片缺少投影');
await page.screenshot({ path: OUT + '/01-markdown-card.png' });

// —— 1c. 宽表格：面板放不下时必须出现横向滚动条
await page.evaluate(() => {
  const body = document.querySelector('[data-markdown-text-style="assistant-message"]');
  const table = document.createElement('table');
  table.innerHTML =
    '<tbody><tr><th>方案</th><th>容量</th><th>同步方式</th><th>冲突处理</th><th>离线支持</th><th>备注</th></tr>' +
    '<tr><td>格子</td><td>40</td><td>服务器</td><td>后写覆盖</td><td>不支持</td><td>实现简单</td></tr>' +
    '<tr><td>分页</td><td>120</td><td>增量同步</td><td>按版本号</td><td>部分支持</td><td>需要冲突日志</td></tr></tbody>';
  body?.appendChild(table);
});
await page.waitForTimeout(200);
console.log('shift select wide table:', await shiftSelectTable(true));
console.log('annotate wide table:', await clickAttitude('还行'));
await page.waitForTimeout(400);

const wide = await page.evaluate(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  const wrappers = [...(root?.querySelectorAll('.aidn-quote .aidn-md__table') ?? [])];
  const target = wrappers.find((w) => w.getAttribute('data-scrollable') === 'true');
  return {
    wrappers: wrappers.length,
    scrollable: wrappers.filter((w) => w.getAttribute('data-scrollable') === 'true').length,
    clientWidth: target?.clientWidth ?? null,
    scrollWidth: target?.scrollWidth ?? null,
  };
});
console.log('wide table:', JSON.stringify(wide));

// —— 2. 下划线模式互斥
await page.evaluate(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  [...(root?.querySelectorAll('.aidn-header__actions button') ?? [])].find((b) => b.title === '设置')?.click();
});
await page.waitForTimeout(400);
await page.evaluate(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  const choice = [...(root?.querySelectorAll('.aidn-choice') ?? [])].find((c) =>
    c.querySelector('.aidn-choice__title')?.textContent?.includes('下划线'),
  );
  choice?.querySelector('input')?.click();
});
await page.waitForTimeout(600);
console.log('mode after switch:', await page.evaluate(() => document.documentElement.getAttribute('data-aidn-hl')));

// —— 3. 固定高度（设置已切到「面板」页）
await page.evaluate(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  [...(root?.querySelectorAll('.aidn-settings-tab') ?? [])]
    .find((tab) => tab.textContent?.trim() === '面板')
    ?.click();
});
await page.waitForTimeout(300);
await page.evaluate(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  [...(root?.querySelectorAll('label.aidn-check') ?? [])].find((l) => l.textContent?.includes('固定高度'))?.querySelector('input')?.click();
});
await page.waitForTimeout(500);
const fixedHeight = await page.evaluate(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  const quote = root?.querySelector('.aidn-quote');
  const md = quote?.querySelector('.aidn-md');
  return {
    varValue: quote?.style.getPropertyValue('--aidn-quote-h').trim() ?? '',
    dataFixed: quote?.getAttribute('data-fixed'),
    mdMaxHeight: md ? getComputedStyle(md).maxHeight : null,
    mdOverflow: md ? getComputedStyle(md).overflowY : null,
    quoteMaxHeight: quote ? getComputedStyle(quote).maxHeight : null,
  };
});
console.log('fixed height:', JSON.stringify(fixedHeight));
if (fixedHeight.dataFixed !== 'true') throw new Error('固定高度未生效');
if (fixedHeight.varValue !== '160px') throw new Error('未写入 --aidn-quote-h：' + fixedHeight.varValue);
if (fixedHeight.mdMaxHeight !== '160px') throw new Error('内容区没有限高：' + fixedHeight.mdMaxHeight);
if (fixedHeight.mdOverflow !== 'auto') throw new Error('内容区没有内部滚动：' + fixedHeight.mdOverflow);
if (fixedHeight.quoteMaxHeight !== 'none') throw new Error('片段自身不应限高：' + fixedHeight.quoteMaxHeight);

// 展开后应取消限高
await page.evaluate(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  root?.querySelector('.aidn-quote[data-fixed="true"]')?.click();
});
await page.waitForTimeout(400);
const expandedHeight = await page.evaluate(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  const md = root?.querySelector('.aidn-quote .aidn-md');
  return md ? getComputedStyle(md).maxHeight : null;
});
console.log('expanded maxHeight:', expandedHeight);
if (expandedHeight !== 'none') throw new Error('展开后仍被限高：' + expandedHeight);
await page.evaluate(() => document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector('.aidn-dialog__close')?.click());
await page.waitForTimeout(300);

// —— 4. 排序菜单
await page.evaluate(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  root?.querySelector('.aidn-menu__trigger')?.click();
});
await page.waitForTimeout(300);
const menuOpen = await page.evaluate(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  return {
    open: Boolean(root?.querySelector('.aidn-menu__list')),
    items: [...(root?.querySelectorAll('.aidn-menu__item') ?? [])].map((i) => i.textContent),
  };
});
console.log('sort menu:', JSON.stringify(menuOpen));
await page.evaluate(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  const item = [...(root?.querySelectorAll('.aidn-menu__item') ?? [])].find((i) => i.textContent?.includes('按态度'));
  item?.click();
});
await page.waitForTimeout(300);
console.log('sort label:', await page.evaluate(() => document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector('.aidn-menu__label')?.textContent));

await page.screenshot({ path: OUT + '/02-settings-and-menu.png' });

// —— 5. 新对话入口（挂载流程本身由 e2e-spa-attach.mjs 覆盖）
await page.evaluate(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  [...(root?.querySelectorAll('.aidn-header__actions button') ?? [])].find((b) => b.textContent?.includes('新对话'))?.click();
});
await page.waitForTimeout(500);
const dialog = await page.evaluate(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  return {
    title: root?.querySelector('.aidn-dialog__title')?.textContent,
    primary: [...(root?.querySelectorAll('.aidn-dialog__foot .aidn-btn') ?? [])].map((b) => b.textContent),
  };
});
console.log('new chat dialog:', JSON.stringify(dialog));
await page.screenshot({ path: OUT + '/03-new-chat-dialog.png' });
await page.evaluate(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  root?.querySelector('.aidn-dialog__close')?.click();
});
await page.waitForTimeout(300);

await browser.close();
