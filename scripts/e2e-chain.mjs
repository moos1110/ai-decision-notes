import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { waitForPanel } from './lib/wait-panel.mjs';

/**
 * 回归「接续链」的绑定链路：
 *   导出 → 载荷带 lineageId → 新对话挂载成功 → 写入 chrome.storage.local 绑定
 *   → 面板出现「接续自 1 段对话」。
 * 只验证绑定这一环（渲染与合并由 tests/exporter.test.ts、tests/chain.test.ts 覆盖）。
 */
const EXT = path.resolve('dist');
const FIXTURE = fs.readFileSync('tests/fixtures/spa-new-chat.html', 'utf8');
const PROFILE = './.e2e-tmp/aidn/profile-chain';
const OUT = './.e2e-tmp/aidn/chain';
fs.mkdirSync(OUT, { recursive: true });
fs.rmSync(PROFILE, { recursive: true, force: true });

const browser = await chromium.launchPersistentContext(PROFILE, {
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

await browser.route('https://chatgpt.com/**', async (route) => {
  const url = route.request().url();
  if (url.includes('/cdn/') || url.endsWith('.svg') || url.endsWith('.ico')) return route.fulfill({ status: 404, body: '' });
  return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: FIXTURE });
});

const page = await browser.newPage();
page.on('pageerror', (err) => console.log('[chain][pageerror]', err.message));

await page.goto('https://chatgpt.com/c/conv-old-0001?mode=instant', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(2500);
await waitForPanel(page);

async function clickInPanel(text, selector = 'button') {
  await page.evaluate(
    ({ selector, text }) => {
      const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
      [...(root?.querySelectorAll(selector) ?? [])].find((node) => node.textContent?.includes(text))?.click();
    },
    { selector, text },
  );
}

await clickInPanel('新对话', '.aidn-header__actions button');
await page.waitForTimeout(400);
await clickInPanel('新开对话并挂载文件', '.aidn-dialog__foot button');

// 等挂载成功（toast 只活 2.6s，轮询抓）
const toast = await page.evaluate(async () => {
  const root = () => document.getElementById('ai-decision-notes-root')?.shadowRoot;
  const startedAt = Date.now();
  while (Date.now() - startedAt < 8000) {
    const text = root()?.querySelector('.aidn-toast')?.textContent ?? '';
    if (text.includes('已挂载')) return text;
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  return null;
});
console.log('[chain] toast:', JSON.stringify(toast));

// 新对话页的临时会话 ID（与绑定 key 同源）
const pendingId = await page.evaluate(() => sessionStorage.getItem('aidn:pending-conversation:/'));
console.log('[chain] pending id:', pendingId);

// 面板上的接续条
const chainBar = await page.evaluate(async () => {
  const root = () => document.getElementById('ai-decision-notes-root')?.shadowRoot;
  const startedAt = Date.now();
  while (Date.now() - startedAt < 8000) {
    const bar = root()?.querySelector('.aidn-chain');
    if (bar) return { text: bar.textContent?.trim().slice(0, 120), enabled: bar.getAttribute('data-enabled') };
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return null;
});
console.log('[chain] bar:', JSON.stringify(chainBar));

// 扩展域存储里的绑定与节点
let workers = browser.serviceWorkers();
if (!workers.length) workers = [await browser.waitForEvent('serviceworker', { timeout: 10000 })];
const state = await workers[0].evaluate(async () => {
  const all = await chrome.storage.local.get('aidn:chain');
  return all['aidn:chain'] ?? null;
});

const binds = state?.binds ?? {};
const bindKey = pendingId ? `chatgpt:${pendingId}` : '';
const bind = binds[bindKey];
const node = bind ? state.nodes[bind.nodeId] : null;
const summary = {
  bindKeys: Object.keys(binds),
  bound: Boolean(bind),
  parentConversation: node?.hop?.conversation?.id ?? null,
  messageCount: node?.hop?.stats?.messages ?? node?.hop?.messages?.length ?? 0,
  hasMarkdown: Boolean(node?.hop?.exportedMarkdown?.length),
  filename: node?.filenames?.[0] ?? null,
  enabled: bind?.enabled ?? null,
};
console.log('[chain] storage:', JSON.stringify(summary));

// 模拟 SPA 内拿到真实会话 ID：绑定应从 pending-* 迁移到真实 ID
await page.evaluate(() => history.pushState({}, '', '/c/new-conv-0001'));
await page.waitForTimeout(4500);
const migrated = await workers[0].evaluate(async () => {
  const all = await chrome.storage.local.get('aidn:chain');
  const state = all['aidn:chain'] ?? {};
  return { binds: Object.keys(state.binds ?? {}) };
});
console.log('[chain] after route:', JSON.stringify(migrated));
const migratedOk = migrated.binds.includes('chatgpt:new-conv-0001') && !migrated.binds.some((key) => key.includes('pending-'));

const results = {
  mounted: Boolean(toast && toast.includes('未发送')),
  bound: Boolean(bind),
  boundToSource: summary.parentConversation === 'conv-old-0001',
  hasMessages: summary.messageCount > 0,
  hasMarkdown: summary.hasMarkdown,
  hasFilename: Boolean(summary.filename && summary.filename.endsWith('.md')),
  barVisible: Boolean(chainBar && chainBar.text?.includes('接续自 1 段对话')),
  bindMigrated: migratedOk,
};
console.log('[chain] checks:', JSON.stringify(results));

if (Object.values(results).some((value) => !value)) {
  await page.screenshot({ path: `${OUT}/chain-fail.png` });
  throw new Error(`接续链断言失败：${JSON.stringify(results)}`);
}

// —— 跨平台历史原文：写一个 GLM 父节点并绑定到当前 ChatGPT 会话
const HISTORY_TOKEN = 'HISTORICAL_ONLY_TOKEN';
const HISTORY_NODE_ID = 'chain_e2e_history_glm';
const currentConversationId = 'new-conv-0001';

await workers[0].evaluate(
  async ({ nodeId, conversationId, token }) => {
    const all = await chrome.storage.local.get('aidn:chain');
    const state = all['aidn:chain'] ?? { version: 1, nodes: {}, binds: {} };
    const now = Date.now();
    state.version = 1;
    state.nodes = state.nodes ?? {};
    state.binds = state.binds ?? {};
    state.nodes[nodeId] = {
      id: nodeId,
      parentId: null,
      hop: {
        conversation: {
          id: 'glm-history-001',
          platform: 'glm',
          title: 'GLM 历史对话',
          url: 'https://chatglm.cn/chat/agent/history',
          createdAt: now - 86400000,
          updatedAt: now - 86000000,
        },
        messages: [],
        annotations: [],
        capturedAt: now - 86000000,
        exportedMarkdown: `## 历史内容\n\n${token} 这是上一段 GLM 对话的原文，本轮模式不应改写它。`,
        mode: 'full',
        stats: { messages: 2, annotations: 1, user: 1, assistant: 1 },
      },
      filenames: ['GLM 历史对话_完整上下文_2026-11-29.md'],
      createdAt: now - 86000000,
    };
    state.binds[`chatgpt:${conversationId}`] = { nodeId, enabled: true, updatedAt: now };
    await chrome.storage.local.set({ 'aidn:chain': state });
  },
  { nodeId: HISTORY_NODE_ID, conversationId: currentConversationId, token: HISTORY_TOKEN },
);

await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForTimeout(2500);
await waitForPanel(page);
await page.waitForFunction(
  () => {
    const bar = document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector('.aidn-chain');
    return Boolean(bar && bar.textContent?.includes('接续自 1 段对话'));
  },
  { timeout: 10000 },
);

// 摘要模式需要至少一条标注：先对夹具里的 AI 段落做一次划词标注
async function annotateParagraph() {
  const box = await page.evaluate(() => {
    const paragraph = document.querySelector('[data-markdown-text-style="assistant-message"] p');
    if (!paragraph) return null;
    paragraph.scrollIntoView({ block: 'center' });
    const rect = paragraph.getBoundingClientRect();
    return { x: rect.left, y: rect.top + 4, w: Math.min(rect.width - 4, 240), h: 12 };
  });
  if (!box) return false;
  await page.mouse.move(box.x + 2, box.y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.w, box.y + box.h, { steps: 12 });
  await page.mouse.up();
  await page.waitForFunction(
    () => Boolean(document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector('.aidn-toolbar')),
    { timeout: 8000 },
  );
  await page.evaluate(() => {
    const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
    [...(root?.querySelectorAll('.aidn-toolbar__btn') ?? [])]
      .find((btn) => btn.getAttribute('data-attitude') === 'accept')
      ?.click();
  });
  await page.waitForTimeout(500);
  return true;
}
if (!(await annotateParagraph())) throw new Error('历史原文验证：找不到可标注的 AI 段落');

async function openExportDialog() {
  await page.evaluate(() => {
    const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
    [...(root?.querySelectorAll('.aidn-header__actions button') ?? [])]
      .find((btn) => btn.textContent?.includes('导出'))
      ?.click();
  });
  await page.waitForFunction(
    () =>
      Boolean(
        document
          .getElementById('ai-decision-notes-root')
          ?.shadowRoot?.querySelector('.aidn-dialog .aidn-preview-actions'),
      ),
    { timeout: 8000 },
  );
  await page.waitForTimeout(300);
}

async function clickPreview() {
  await page.evaluate(() => {
    const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
    [...(root?.querySelectorAll('.aidn-dialog .aidn-preview-actions .aidn-btn') ?? [])]
      .find((btn) => btn.textContent?.trim() === '预览')
      ?.click();
  });
  await page.waitForFunction(
    () =>
      Boolean(
        document
          .getElementById('ai-decision-notes-root')
          ?.shadowRoot?.querySelector('.aidn-export-preview'),
      ),
    { timeout: 10000 },
  );
  await page.waitForTimeout(250);
}

async function previewText() {
  return page.evaluate(
    () =>
      document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector('.aidn-export-preview')
        ?.textContent ?? '',
  );
}

await openExportDialog();
await clickPreview();
const historyPreview = await previewText();
console.log('[chain] history preview:', JSON.stringify(historyPreview.slice(0, 120)));
if (!historyPreview.includes(HISTORY_TOKEN)) throw new Error('历史原文预览缺少 HISTORICAL_ONLY_TOKEN');
if (!historyPreview.includes('## 历史内容 1 / 1')) throw new Error('历史原文预览缺少「## 历史内容 1 / 1」');

// 切到「仅摘要」：历史原文仍原样保留，本轮标题为决策摘要
await page.evaluate(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  const label = [...(root?.querySelectorAll('.aidn-mode') ?? [])].find(
    (el) => el.querySelector('.aidn-mode__title')?.textContent?.trim() === '仅摘要',
  );
  label?.querySelector('input')?.click();
});
await page.waitForTimeout(300);
await clickPreview();
const summaryPreview = await previewText();
console.log('[chain] summary preview:', JSON.stringify(summaryPreview.slice(0, 160)));
if (!summaryPreview.includes(HISTORY_TOKEN)) throw new Error('仅摘要预览丢失历史原文');
if (!summaryPreview.includes('## 历史内容 1 / 1')) throw new Error('仅摘要预览丢失历史段标题');
if (!summaryPreview.includes('# AI 对话决策摘要')) throw new Error('仅摘要预览缺少本轮决策摘要标题');

await page.screenshot({ path: `${OUT}/chain-history.png` });
console.log('[chain] cross-platform history ok');

await page.close();
await browser.close();
console.log('chain bind scenario done');
