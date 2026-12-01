import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { waitForPanel } from './lib/wait-panel.mjs';

/**
 * 验收「零注入启动 + 延迟分栏」：
 * 1. 内容稳定前不得出现 host / page style / html 属性 / main 挤压；
 * 2. 稳定后面板出现并默认分栏（main margin = 面板宽度）；
 * 3. 设置里关闭分栏 → 覆盖且变量移除；再开启 → 恢复分栏；
 * 4. 切换对话先撤页面写入（回到覆盖），稳定后恢复分栏；
 * 5. 拖动边缘只改面板，松手后正文才跟随；
 * 6. 等待期划词可提前启动。
 */
const EXT = path.resolve('dist');
const FIXTURE = fs.readFileSync('tests/fixtures/chatgpt-sample.html', 'utf8');
const SHOTS = './.e2e-tmp/aidn/lazy';
const PROFILE = './.e2e-tmp/aidn/profile-lazy';
fs.rmSync(SHOTS, { recursive: true, force: true });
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
    '--no-first-run',
    '--no-default-browser-check',
  ],
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: 2,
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

const state = () =>
  page.evaluate(() => {
    const host = document.getElementById('ai-decision-notes-root');
    const root = host?.shadowRoot;
    const panel = root?.querySelector('.aidn-panel');
    const main = document.querySelector('main');
    return {
      host: Boolean(host),
      panelStyle: Boolean(document.getElementById('aidn-page-style')),
      highlightAttr: document.documentElement.getAttribute('data-aidn-hl'),
      widthVar: document.documentElement.style.getPropertyValue('--aidn-panel-width').trim(),
      squeezeClass: document.documentElement.classList.contains('aidn-panel-squeeze'),
      ready: panel?.getAttribute('data-ready') ?? null,
      panelWidth: panel ? Math.round(panel.getBoundingClientRect().width) : null,
      mainMargin: main ? getComputedStyle(main).marginRight : null,
      loading: Boolean(root?.querySelector('.aidn-loading')),
    };
  });

function check(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}:`, JSON.stringify(actual), ok ? '' : '→ 期望 ' + JSON.stringify(expected));
  if (!ok) throw new Error(`[lazy] ${label} 断言失败`);
}

async function openPage(url = 'https://chatgpt.com/c/lazy-check') {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  // content script 在 document_idle 执行，隔离世界的 window 标记读不到；
  // 这里在 DOMContentLoaded 后 400ms 取样，仍早于 900ms 静默窗口。
  await page.waitForTimeout(400);
}

/** 等 layout effect 把 main 的右边距写成面板宽度，避免与 React 提交竞争 */
async function waitForSplit() {
  await page.waitForFunction(
    () => {
      const main = document.querySelector('main');
      const panel = document
        .getElementById('ai-decision-notes-root')
        ?.shadowRoot?.querySelector('.aidn-panel');
      if (!main || !panel) return false;
      const expected = `${Math.round(panel.getBoundingClientRect().width)}px`;
      return getComputedStyle(main).marginRight === expected;
    },
    { timeout: 8000 },
  );
}

const clickSettingsTab = (label) =>
  page.evaluate((text) => {
    const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
    [...(root?.querySelectorAll('.aidn-settings-tab') ?? [])]
      .find((tab) => tab.textContent?.trim() === text)
      ?.click();
  }, label);

const clickLayoutCheck = () =>
  page.evaluate(() => {
    const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
    [...(root?.querySelectorAll('.aidn-dialog .aidn-check') ?? [])]
      .find((l) => l.textContent?.includes('分栏显示'))
      ?.querySelector('input')
      ?.click();
  });

// 1) 加载期：零注入
await openPage();
const before = await state();
check('稳定前没有 host', before.host, false);
check('稳定前没有页面 style', before.panelStyle, false);
check('稳定前没有标记属性', before.highlightAttr, null);
check('稳定前没有宽度变量', before.widthVar, '');
check('稳定前没有挤压 class', before.squeezeClass, false);
check('加载期不挤压', before.mainMargin, '0px');
await page.screenshot({ path: SHOTS + '/01-before-ready.png' });

// 2) 稳定后面板出现，默认分栏
await waitForPanel(page);
await waitForSplit();
const ready = await state();
check('稳定后 host 出现', ready.host, true);
check('稳定后标记属性出现', ready.highlightAttr, 'background');
check(
  '默认分栏',
  [ready.squeezeClass, ready.widthVar, ready.mainMargin],
  [true, `${ready.panelWidth}px`, `${ready.panelWidth}px`],
);
await page.screenshot({ path: SHOTS + '/02-ready-split.png' });

// 3) 设置里关闭分栏 → 覆盖
await page.evaluate(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  [...(root?.querySelectorAll('.aidn-header__actions button') ?? [])].find((b) => b.title === '设置')?.click();
});
await page.waitForTimeout(400);
await clickSettingsTab('面板');
await page.waitForTimeout(200);
await clickLayoutCheck();
await page.waitForTimeout(500);
const overlay = await state();
check('关闭分栏后归零', [overlay.squeezeClass, overlay.widthVar, overlay.mainMargin], [false, '', '0px']);
await page.screenshot({ path: SHOTS + '/03-overlay.png' });

// 再开启 → 分栏
await clickLayoutCheck();
await waitForSplit();
const squeezed = await state();
check(
  '重新开启后分栏',
  [squeezed.squeezeClass, squeezed.widthVar, squeezed.mainMargin],
  [true, `${squeezed.panelWidth}px`, `${squeezed.panelWidth}px`],
);
await page.screenshot({ path: SHOTS + '/04-split.png' });
await page.evaluate(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  root?.querySelector('.aidn-dialog__close')?.click();
});
await page.waitForTimeout(300);

// 4) 切换对话：先撤页面写入（回到覆盖），稳定后恢复分栏
await page.evaluate(() => history.pushState({}, '', '/c/lazy-other-conversation'));
// 路由轮询 800ms + 稳定窗口 900ms，固定 sleep 会与恢复时机赛跑；直接等 data-ready=false
await page.waitForFunction(
  () =>
    document
      .getElementById('ai-decision-notes-root')
      ?.shadowRoot?.querySelector('.aidn-panel')
      ?.getAttribute('data-ready') === 'false',
  { timeout: 5000 },
);
const suspended = await state();
console.log('suspended:', JSON.stringify(suspended));
if (suspended.ready !== 'false') throw new Error('切换对话后没有进入等待态');
if (suspended.highlightAttr !== null || suspended.widthVar !== '') throw new Error('切换对话后仍残留页面写入');
if (suspended.squeezeClass) throw new Error('切换对话后仍保留挤压');
check('切对话后正文展开', suspended.mainMargin, '0px');
await page.screenshot({ path: SHOTS + '/05-suspended.png' });
await waitForPanel(page);
await waitForSplit();
const resumed = await state();
check('稳定后恢复标记属性', resumed.highlightAttr, 'background');
check('稳定后恢复就绪态', resumed.ready, 'true');
check('稳定后恢复分栏', [resumed.squeezeClass, resumed.mainMargin], [true, `${resumed.panelWidth}px`]);
await page.screenshot({ path: SHOTS + '/06-resumed-split.png' });

// 5) 拖动边缘：拖动中只改面板，松手后才改正文
const beforeDrag = await state();
const grip = await page.evaluate(() => {
  const el = document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector('.aidn-resizer');
  if (!el) return null;
  const rect = el.getBoundingClientRect();
  return { x: rect.left + rect.width / 2, y: rect.top + 240 };
});
if (!grip) throw new Error('找不到面板拖拽手柄');
await page.mouse.move(grip.x, grip.y);
await page.mouse.down();
await page.mouse.move(grip.x - 120, grip.y, { steps: 10 });
await page.waitForTimeout(120);
const duringDrag = await state();
check('拖动中面板变宽', duringDrag.panelWidth > beforeDrag.panelWidth, true);
check('拖动中正文不动', duringDrag.mainMargin, beforeDrag.mainMargin);
await page.screenshot({ path: SHOTS + '/07-dragging.png' });
await page.mouse.up();
await page.waitForTimeout(250);
const afterDrag = await state();
check(
  '松手后正文跟随',
  Math.abs(parseFloat(afterDrag.mainMargin) - afterDrag.panelWidth) <= 1,
  true,
);
await page.screenshot({ path: SHOTS + '/08-after-drag.png' });

// 6) 等待期划词提前启动
await openPage('https://chatgpt.com/c/lazy-early');
const box = await page.evaluate(() => {
  const paragraph = document.querySelectorAll('[data-markdown-text-style="assistant-message"] p')[0];
  if (!paragraph) return null;
  paragraph.scrollIntoView({ block: 'center' });
  const rect = paragraph.getBoundingClientRect();
  return { x: rect.left, y: rect.top + 6, w: Math.min(rect.width - 6, 280), h: 12 };
});
if (!box) throw new Error('夹具里没有可划词的段落');
await page.mouse.move(box.x + 2, box.y);
await page.mouse.down();
await page.mouse.move(box.x + box.w, box.y + box.h, { steps: 10 });
await page.mouse.up();
await page.waitForFunction(
  () => Boolean(document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector('.aidn-toolbar')),
  { timeout: 8000 },
);
console.log('PASS 等待期划词提前启动');
await page.screenshot({ path: SHOTS + '/09-early-activation.png' });

console.log('lazy scenarios done');
await browser.close();
