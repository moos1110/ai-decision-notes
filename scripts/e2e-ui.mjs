import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { waitForPanel } from './lib/wait-panel.mjs';

const EXT = path.resolve('dist');
const FIXTURE = fs.readFileSync('tests/fixtures/chatgpt-sample.html', 'utf8');
const SHOTS = './.e2e-tmp/aidn/e2e-ui';
const DOWNLOADS = './.e2e-tmp/aidn/downloads-ui';

fs.mkdirSync(SHOTS, { recursive: true });
fs.rmSync(DOWNLOADS, { recursive: true, force: true });
fs.mkdirSync(DOWNLOADS, { recursive: true });

fs.rmSync('./.e2e-tmp/aidn/profile-ui', { recursive: true, force: true });
const browser = await chromium.launchPersistentContext('./.e2e-tmp/aidn/profile-ui', {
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

await page.goto('https://chatgpt.com/c/ui-test-conversation', { waitUntil: 'domcontentloaded' });
await waitForPanel(page);

const q = (fn) => page.evaluate(fn);

async function selectParagraph(index) {
  const box = await page.evaluate((i) => {
    const paragraphs = document.querySelectorAll('[data-markdown-text-style="assistant-message"] p');
    const el = paragraphs[i];
    if (!el) return null;
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top + 6, w: Math.min(r.width - 6, 300), h: 12 };
  }, index);
  if (!box) return false;
  await page.mouse.move(box.x + 2, box.y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.w, box.y + box.h, { steps: 12 });
  await page.mouse.up();
  await page.waitForTimeout(400);
  return true;
}

async function annotate(index, label) {
  const selected = await selectParagraph(index);
  const barShown = await page.evaluate(() =>
    Boolean(document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector('.aidn-toolbar')),
  );
  if (barShown) {
    const geo = await page.evaluate(() => {
      const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
      const bar = root?.querySelector('.aidn-toolbar');
      const sel = window.getSelection();
      const range = sel && sel.rangeCount ? sel.getRangeAt(0).getBoundingClientRect() : null;
      const rect = bar?.getBoundingClientRect();
      return {
        top: rect ? rect.top : null,
        bottom: rect ? rect.bottom : null,
        selBottom: range ? range.bottom : null,
        viewportH: window.innerHeight,
      };
    });
    if (geo.top < geo.selBottom - 1) throw new Error('工具栏没有显示在选区下方');
    if (geo.bottom > geo.viewportH + 1) throw new Error('工具栏超出视口底部');
  }
  const point = await page.evaluate((text) => {
    const bar = document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector('.aidn-toolbar');
    const btn = [...(bar?.querySelectorAll('button') ?? [])].find((b) => b.textContent?.includes(text));
    if (!btn) return null;
    const r = btn.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, label);
  if (!point) {
    console.log('  annotate debug:', { index, label, selected, barShown, found: false });
    return false;
  }
  await page.mouse.click(point.x, point.y);
  await page.waitForTimeout(350);
  console.log('  annotate debug:', { index, label, selected, barShown, found: true });
  return true;
}

console.log('annotate 1:', await annotate(0, '认可'));
console.log('annotate 2:', await annotate(1, '待讨论'));

// 搜索
const searchFoo = await q(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  const input = root?.querySelector('.aidn-search input');
  if (!input) return -1;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, '活着的');
  input.dispatchEvent(new Event('input', { bubbles: true }));
  return 1;
});
await page.waitForTimeout(300);
console.log('search applied:', searchFoo, '| cards:', await q(() => document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelectorAll('.aidn-card').length));
await q(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  root?.querySelector('.aidn-search__clear')?.click();
});
await page.waitForTimeout(250);
console.log('search cleared | cards:', await q(() => document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelectorAll('.aidn-card').length));

// 收起 / 展开：把手突出在面板左缘外侧，不占面板宽度
const railInfo = await q(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  const el = root?.querySelector('.aidn-rail--inline');
  const panel = root?.querySelector('.aidn-panel');
  if (!el || !panel) return null;
  const r = el.getBoundingClientRect();
  const p = panel.getBoundingClientRect();
  const main = document.querySelector('main');
  return {
    action: el.dataset.action,
    width: Math.round(r.width),
    height: Math.round(r.height),
    centered: Math.abs((r.top + r.bottom) / 2 - (p.top + p.bottom) / 2) <= 1,
    flushLeft: Math.abs(r.right - p.left) <= 1,
    outside: r.right <= p.left + 1,
    panelInset: getComputedStyle(panel).paddingLeft,
    text: el.querySelector('.aidn-rail__text')?.textContent,
    count: el.querySelector('.aidn-rail__count')?.textContent ?? '',
    panelWidth: Math.round(p.width),
    mainMargin: main ? getComputedStyle(main).marginRight : null,
  };
});
console.log('collapse handle:', JSON.stringify(railInfo));

await q(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  root?.querySelector('[data-action="collapse"]')?.click();
});
await page.waitForTimeout(350);
const collapsed = await q(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  const rail = root?.querySelector('.aidn-rail[data-action="expand"]');
  return {
    panel: Boolean(root?.querySelector('.aidn-panel')),
    rail: Boolean(rail),
    railWidth: rail ? Math.round(rail.getBoundingClientRect().width) : null,
  };
});
console.log('collapsed:', JSON.stringify(collapsed));
await q(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  root?.querySelector('.aidn-rail[data-action="expand"]')?.click();
});
await page.waitForTimeout(350);
const expandedAgain = await q(() =>
  Boolean(document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector('.aidn-panel')),
);
console.log('expanded again:', expandedAgain);

const handleChecks = {
  handlePresent: railInfo?.action === 'collapse',
  handleWidth: railInfo?.width === 20,
  handleText: railInfo?.text === '决策摘要',
  handleCentered: railInfo?.centered === true,
  handleOutside: railInfo?.flushLeft === true && railInfo?.outside === true,
  panelNoInset: railInfo?.panelInset === '0px',
  marginMatchesPanel: railInfo ? railInfo.mainMargin === `${railInfo.panelWidth}px` : false,
  collapseWorks: collapsed?.panel === false && collapsed?.rail === true && collapsed?.railWidth === 30,
  expandWorks: expandedAgain === true,
};
console.log('handle checks:', JSON.stringify(handleChecks));
if (Object.values(handleChecks).some((value) => !value)) {
  throw new Error(`收起把手断言失败：${JSON.stringify(handleChecks)}`);
}

// 拖动调整宽度（整条拖拽条可拖）
const before = await q(() => document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector('.aidn-panel')?.getBoundingClientRect().width);
const grip = await q(() => {
  const rect = document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector('.aidn-resizer')?.getBoundingClientRect();
  return rect ? { x: rect.left + 2, y: rect.top + Math.min(200, rect.height * 0.6) } : null;
});
if (grip) {
  await page.mouse.move(grip.x, grip.y);
  await page.mouse.down();
  await page.mouse.move(grip.x - 90, grip.y, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(400);
}
const after = await q(() => document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector('.aidn-panel')?.getBoundingClientRect().width);
console.log('panel width:', before, '→', after);

// 定位原始消息
const locateResult = await q(async () => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  const card = root?.querySelector('.aidn-card');
  const btn = [...(card?.querySelectorAll('.aidn-card__actions .aidn-action') ?? [])].find((b) => b.textContent?.includes('定位'));
  const target = document.querySelector('[data-chatgpt-search-unit-key$=":2:assistant"]');
  btn?.click();
  await new Promise((r) => setTimeout(r, 500));
  return {
    clicked: Boolean(btn),
    targetFound: Boolean(target),
    outlined: target?.style.outline?.includes('2px'),
  };
});
console.log('locate:', JSON.stringify(locateResult));

// 删除（撤销默认开启：点一次即删除，不再出现二次确认）
const cardsBeforeDelete = await q(
  () => document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelectorAll('.aidn-card').length ?? -1,
);
await q(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  const card = root?.querySelector('.aidn-card');
  const btn = [...(card?.querySelectorAll('.aidn-card__actions .aidn-action--danger') ?? [])].find((b) =>
    b.textContent?.includes('删除'),
  );
  btn?.click();
});
await page.waitForTimeout(450);
const cardsAfterDelete = await q(
  () => document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelectorAll('.aidn-card').length ?? -1,
);
const deleteToast = await q(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  return {
    text: root?.querySelector('.aidn-toast__text')?.textContent ?? '',
    action: root?.querySelector('.aidn-toast__action')?.textContent ?? '',
  };
});
console.log('cards after delete:', cardsAfterDelete, '| toast:', JSON.stringify(deleteToast));
if (cardsAfterDelete !== cardsBeforeDelete - 1) {
  throw new Error(`删除后卡片数应减 1：${cardsBeforeDelete} → ${cardsAfterDelete}`);
}
if (!deleteToast.text.includes('已删除 1 条摘要') || !deleteToast.action.includes('撤销')) {
  throw new Error(`删除 toast 不正确：${JSON.stringify(deleteToast)}`);
}

// 长对话：追加 30 条 AI 消息
const perf = await q(() => {
  const container = document.querySelector('[data-chatgpt-search-unit-key$=":2:assistant"]');
  const parent = container?.parentElement;
  if (!container || !parent) return null;
  const t0 = performance.now();
  for (let i = 0; i < 30; i += 1) {
    const clone = container.cloneNode(true);
    clone.setAttribute('data-chatgpt-search-unit-key', `ui-test-conversation:${100 + i * 2}:assistant`);
    clone.setAttribute('data-chatgpt-search-message-ids', `cloned-${i}`);
    parent.appendChild(clone);
  }
  return { injected: 30, ms: Math.round(performance.now() - t0), units: document.querySelectorAll('[data-chatgpt-search-unit-key]').length };
});
console.log('long conversation injected:', JSON.stringify(perf));
await page.waitForTimeout(3500);
console.log('footer after injection:', await q(() => document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector('.aidn-footer')?.textContent));

// 长对话导出耗时
const t0 = Date.now();
await q(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  [...(root?.querySelectorAll('.aidn-header__actions button') ?? [])].find((b) => b.textContent?.includes('导出'))?.click();
});
await page.waitForTimeout(350);
await page.evaluate(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  const ack = [...(root?.querySelectorAll('.aidn-dialog .aidn-check') ?? [])].find((l) => l.textContent?.includes('我已知晓'));
  ack?.querySelector('input')?.click();
});
await page.waitForTimeout(200);
const [download] = await Promise.all([
  page.waitForEvent('download', { timeout: 30000 }),
  q(() => {
    const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
    [...(root?.querySelectorAll('.aidn-dialog__foot button') ?? [])].find((b) => b.textContent?.includes('生成并下载'))?.click();
  }),
]);
const target = path.join(DOWNLOADS, download.suggestedFilename());
await download.saveAs(target);
console.log('long export:', path.basename(target), fs.statSync(target).size, 'bytes in', Date.now() - t0, 'ms');
const text = fs.readFileSync(target, 'utf8');
console.log('long export rounds:', (text.match(/### 第 \d+ 轮/g) ?? []).length);

await page.screenshot({ path: SHOTS + '/long.png' });

// 面板滚动不影响聊天区域
const scrollIsolation = await q(async () => {
  const scroller = document.querySelector('[class*="thread-scroll-container"]');
  const list = document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector('.aidn-list');
  const before = scroller?.scrollTop ?? 0;
  if (list) {
    list.scrollTop = 400;
    list.dispatchEvent(new Event('scroll', { bubbles: true }));
  }
  await new Promise((r) => setTimeout(r, 300));
  return { chatScrollBefore: before, chatScrollAfter: scroller?.scrollTop ?? 0 };
});
console.log('scroll isolation:', JSON.stringify(scrollIsolation));

await browser.close();
