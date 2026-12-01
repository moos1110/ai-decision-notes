import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { waitForPanel } from './lib/wait-panel.mjs';

const EXT = path.resolve('dist');
const FIXTURE = fs.readFileSync('tests/fixtures/chatgpt-sample.html', 'utf8');
const OUT = './.e2e-tmp/aidn/shots';
const PROFILE = './.e2e-tmp/aidn/profile-verify';

fs.mkdirSync(OUT, { recursive: true });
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
page.on('pageerror', (err) => console.log('[shell][pageerror]', err.message));
await page.goto('https://chatgpt.com/c/e2e-verify', { waitUntil: 'domcontentloaded' });
await waitForPanel(page);

// 造一条标注
async function selectParagraph(index) {
  const box = await page.evaluate((i) => {
    const paragraphs = document.querySelectorAll('[data-markdown-text-style="assistant-message"] p');
    const el = paragraphs[i];
    if (!el) return null;
    el.scrollIntoView({ block: 'center' });
    const rect = el.getBoundingClientRect();
    return { x: rect.left, y: rect.top + 6, w: Math.min(rect.width - 6, 260), h: 12 };
  }, index);
  if (!box) return false;
  await page.mouse.move(box.x + 2, box.y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.w, box.y + box.h, { steps: 12 });
  await page.mouse.up();
  await page.waitForTimeout(400);
  return true;
}
await selectParagraph(0);
await page.evaluate(() => {
  const bar = document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector('.aidn-toolbar');
  [...(bar?.querySelectorAll('button') ?? [])].find((b) => b.textContent?.includes('认可'))?.click();
});
await page.waitForTimeout(400);

// 拖窄到 320
const resizer = await page.evaluate(() => {
  const rect = document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector('.aidn-resizer')?.getBoundingClientRect();
  return rect ? { x: rect.left + rect.width / 2, y: 300 } : null;
});
if (resizer) {
  await page.mouse.move(resizer.x, resizer.y);
  await page.mouse.down();
  await page.mouse.move(1440 - 320, resizer.y, { steps: 12 });
  await page.mouse.up();
  await page.waitForTimeout(500);
}

const tabInfo = () =>
  page.evaluate(() => {
    const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
    const tabs = root?.querySelector('.aidn-tabs');
    const last = root?.querySelectorAll('.aidn-tab');
    const lastRect = last?.length ? last[last.length - 1].getBoundingClientRect() : null;
    const tabsRect = tabs?.getBoundingClientRect();
    return {
      scrollLeft: tabs ? Math.round(tabs.scrollLeft) : null,
      scrollMax: tabs ? Math.round(tabs.scrollWidth - tabs.clientWidth) : null,
      dataScroll: tabs?.getAttribute('data-scroll') ?? null,
      lastTabVisible: lastRect && tabsRect ? lastRect.right <= tabsRect.right + 1 : null,
      activeLabel: root?.querySelector('.aidn-tab[data-active="true"]')?.textContent ?? null,
    };
  });

const before = await tabInfo();
console.log('[shell] tabs before:', JSON.stringify(before));

// 把鼠标放到标签条上，纵向滚轮 → 横向滚动
const tabsBox = await page.evaluate(() => {
  const rect = document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector('.aidn-tabs')?.getBoundingClientRect();
  return rect ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 } : null;
});
if (tabsBox) {
  await page.mouse.move(tabsBox.x, tabsBox.y);
  await page.mouse.wheel(0, 240);
  await page.waitForTimeout(300);
}
const afterWheel = await tabInfo();
console.log('[shell] tabs after wheel:', JSON.stringify(afterWheel));

// 滚到底，最后一个标签应完整可见
if (tabsBox) {
  await page.mouse.wheel(0, 400);
  await page.waitForTimeout(300);
}
const atEnd = await tabInfo();
console.log('[shell] tabs at end:', JSON.stringify(atEnd));
await page.screenshot({ path: `${OUT}/07-tabs-scrolled.png` });

// 点击最后一个标签（不认可），应切换筛选并保持可见
await page.evaluate(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  const tabs = [...(root?.querySelectorAll('.aidn-tab') ?? [])];
  tabs[tabs.length - 1]?.click();
});
await page.waitForTimeout(350);
const afterClick = await tabInfo();
console.log('[shell] tabs after click last:', JSON.stringify(afterClick));

// 打开导出弹窗，检查焦点落在弹窗内、Tab 不逃逸、Esc 关闭并归还焦点
const exportBtn = await page.evaluate(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  const button = [...(root?.querySelectorAll('.aidn-header__actions button') ?? [])].find((b) => b.textContent?.includes('导出'));
  const rect = button?.getBoundingClientRect();
  return rect ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 } : null;
});
if (exportBtn) await page.mouse.click(exportBtn.x, exportBtn.y);
else throw new Error('找不到导出按钮');
await page.waitForTimeout(400);

const focusInside = () =>
  page.evaluate(() => {
    const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
    const active = root?.activeElement;
    return {
      tag: active?.tagName ?? null,
      className: active?.className ?? null,
      text: (active?.textContent ?? '').trim().slice(0, 20),
      inDialog: Boolean(active && root?.querySelector('.aidn-dialog')?.contains(active)),
    };
  });

const focus0 = await focusInside();
let escaped = false;
for (let i = 0; i < 14; i += 1) {
  await page.keyboard.press('Tab');
  const info = await focusInside();
  if (!info.inDialog) escaped = true;
}
const focusAfterTabs = await focusInside();
console.log('[shell] focus on open:', JSON.stringify(focus0), 'after 14 tabs:', JSON.stringify(focusAfterTabs), 'escaped:', escaped);

await page.keyboard.press('Escape');
await page.waitForTimeout(300);
const afterEsc = await page.evaluate(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  return {
    dialogOpen: Boolean(root?.querySelector('.aidn-dialog')),
    activeText: (root?.activeElement?.textContent ?? '').trim().slice(0, 12),
  };
});
console.log('[shell] after esc:', JSON.stringify(afterEsc));

const checks = {
  tabsInitiallyFaded: before.dataScroll === 'start',
  wheelScrolled: (afterWheel.scrollLeft ?? 0) > (before.scrollLeft ?? 0),
  endFade: atEnd.dataScroll === 'end',
  lastTabReachable: atEnd.lastTabVisible === true,
  filterSwitched: (afterClick.activeLabel ?? '').includes('不认可'),
  focusTrapped: escaped === false && focus0.inDialog === true,
  escClosesAndRestores: afterEsc.dialogOpen === false && afterEsc.activeText.includes('导出'),
};
console.log('[shell] checks:', JSON.stringify(checks));
if (Object.values(checks).some((value) => !value)) {
  throw new Error(`UI 校验失败：${JSON.stringify(checks)}`);
}

await page.close();
await browser.close();
console.log('verify done');
