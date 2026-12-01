import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { waitForPanel } from './lib/wait-panel.mjs';

/**
 * 回归「数据管理」：
 *  列表只出现摘要与条数 → 展开只渲染摘要（不含聊天正文）→ 删除全部摘要 → 仅剩缓存 → 删除整条会话 → 空列表。
 */
const EXT = path.resolve('dist');
const FIXTURE = fs.readFileSync('tests/fixtures/chatgpt-sample.html', 'utf8');
const SHOTS = './.e2e-tmp/aidn/data';
const PROFILE = './.e2e-tmp/aidn/profile-data';

fs.mkdirSync(SHOTS, { recursive: true });
fs.rmSync(PROFILE, { recursive: true, force: true });

const browser = await chromium.launchPersistentContext(PROFILE, {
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

await browser.route('https://chatgpt.com/**', async (route) => {
  const url = route.request().url();
  if (url.includes('/cdn/') || url.endsWith('.svg') || url.endsWith('.ico')) return route.fulfill({ status: 404, body: '' });
  return route.fulfill({
    status: 200,
    contentType: 'text/html; charset=utf-8',
    body: FIXTURE.replace('<head>', '<head><base href="https://chatgpt.com/">'),
  });
});

const page = await browser.newPage();
page.on('pageerror', (err) => console.log('[data][pageerror]', err.message));

await page.goto('https://chatgpt.com/c/e2e-data-conversation', { waitUntil: 'domcontentloaded' });
await waitForPanel(page);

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
  await page.waitForTimeout(450);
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
  await page.waitForTimeout(400);
  return true;
}

const shadow = (fn, arg) => page.evaluate(fn, arg);

async function waitFor(selector, timeout = 6000) {
  return shadow(
    async ({ selector, timeout }) => {
      const root = () => document.getElementById('ai-decision-notes-root')?.shadowRoot;
      const startedAt = Date.now();
      while (Date.now() - startedAt < timeout) {
        const el = root()?.querySelector(selector);
        if (el) return true;
        await new Promise((resolve) => setTimeout(resolve, 80));
      }
      return false;
    },
    { selector, timeout },
  );
}

async function clickByText(selector, text) {
  return shadow(
    ({ selector, text }) => {
      const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
      const target = [...(root?.querySelectorAll(selector) ?? [])].find((el) => el.textContent?.includes(text));
      if (!target) return false;
      target.click();
      return true;
    },
    { selector, text },
  );
}

// 1. 造一条真实摘要
if (!(await selectParagraph(0))) throw new Error('夹具里找不到可划词的段落');
if (!(await clickAttitude('认可'))) throw new Error('态度按钮没有出现');

// 取一段「未被标注」的正文，用于验证弹窗不渲染聊天正文
const untouched = await page.evaluate(() => {
  const paragraphs = document.querySelectorAll('[data-markdown-text-style="assistant-message"] p');
  const text = (paragraphs[2]?.textContent ?? '').trim();
  return text.slice(0, 16);
});

// 2. 打开数据管理
if (!(await clickByText('.aidn-header__actions button[aria-label="数据管理"]', ''))) {
  throw new Error('面板头部没有「数据管理」入口');
}
if (!(await waitFor('.aidn-data-row'))) throw new Error('数据管理列表没有出现会话');

const rowHead = await shadow(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  return root?.querySelector('.aidn-data-row__head')?.textContent ?? '';
});
const readStats = () => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  const read = (kind) =>
    root?.querySelector(`.aidn-data-stat[data-kind="${kind}"] strong`)?.textContent?.trim() ?? '';
  return {
    conversations: read('conversations'),
    annotations: read('annotations'),
    messages: read('messages'),
    text: root?.querySelector('.aidn-data-stats')?.textContent ?? '',
  };
};
const stats = await shadow(readStats);
console.log('[data] stats:', JSON.stringify(stats));
console.log('[data] row:', JSON.stringify(rowHead));

// 3. 展开：只渲染摘要
await shadow(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  root?.querySelector('.aidn-data-row__toggle')?.click();
});
if (!(await waitFor('.aidn-data-ann'))) throw new Error('展开后没有渲染摘要');

const detail = await shadow(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  const dialog = root?.querySelector('.aidn-dialog--wide');
  const ann = root?.querySelector('.aidn-data-ann');
  return {
    annText: ann?.textContent ?? '',
    dialogText: dialog?.textContent ?? '',
    annCount: root?.querySelectorAll('.aidn-data-ann').length ?? 0,
  };
});
console.log('[data] annotation:', JSON.stringify(detail.annText.slice(0, 80)));
await page.screenshot({ path: `${SHOTS}/data-expanded.png` });

// 4. 删除全部摘要 → 行变成「仅缓存」
if (!(await clickByText('.aidn-data-actions button', '删除全部摘要'))) throw new Error('没有「删除全部摘要」按钮');
if (!(await clickByText('.aidn-data-actions button', '确认删除'))) throw new Error('没有二次确认按钮');
await page.waitForTimeout(900);

const afterSummaryDelete = await shadow(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  return {
    row: root?.querySelector('.aidn-data-row__head')?.textContent ?? '',
    annotations: root?.querySelectorAll('.aidn-data-ann').length ?? 0,
  };
});
console.log('[data] after summary delete:', JSON.stringify(afterSummaryDelete));

// 5. 删除整条会话 → 空列表
if (!(await clickByText('.aidn-data-actions button', '删除整条会话'))) throw new Error('没有「删除整条会话」按钮');
if (!(await clickByText('.aidn-data-actions button', '确认删除'))) throw new Error('没有整条会话的二次确认');
await page.waitForTimeout(1200);

const afterAll = await shadow(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  const read = (kind) =>
    root?.querySelector(`.aidn-data-stat[data-kind="${kind}"] strong`)?.textContent?.trim() ?? '';
  return {
    rows: root?.querySelectorAll('.aidn-data-row').length ?? -1,
    empty: Boolean(root?.querySelector('.aidn-data-empty')),
    conversations: read('conversations'),
  };
});
await page.screenshot({ path: `${SHOTS}/data-dialog.png` });
console.log('[data] after conversation delete:', JSON.stringify(afterAll));

const checks = {
  rowShowsSummary: rowHead.includes('1 摘要'),
  rowShowsMessages: /消息/.test(rowHead),
  statsListed: stats.conversations === '1' && stats.annotations === '1',
  annotationRendered: detail.annCount === 1 && detail.annText.includes('认可'),
  bodyNotRendered: !untouched || !detail.dialogText.includes(untouched),
  summaryDeleted: afterSummaryDelete.annotations === 0 && afterSummaryDelete.row.includes('仅缓存'),
  conversationDeleted: afterAll.rows === 0 && afterAll.empty,
  statsReset: afterAll.conversations === '0',
};
console.log('[data] checks:', JSON.stringify(checks));
if (Object.values(checks).some((value) => !value)) {
  throw new Error(`数据管理断言失败：${JSON.stringify(checks)}`);
}

await page.close();
await browser.close();
console.log('data dialog scenario done');
