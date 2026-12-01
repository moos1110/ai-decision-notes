import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { waitForPanel } from './lib/wait-panel.mjs';

const EXT = path.resolve('dist');
const FIXTURE = fs.readFileSync('tests/fixtures/chatgpt-sample.html', 'utf8');
const SHOTS = './.e2e-tmp/aidn/theme';
const PROFILE = './.e2e-tmp/aidn/profile-theme';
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
page.on('console', (msg) => {
  if (msg.type() === 'error') console.log('[console error]', msg.text());
});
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

async function openPage() {
  await page.goto('https://chatgpt.com/c/theme-check', { waitUntil: 'domcontentloaded' });
  await waitForPanel(page);
}

const state = () =>
  page.evaluate(() => {
    const host = document.getElementById('ai-decision-notes-root');
    const root = host?.shadowRoot;
    const panel = root?.querySelector('.aidn-panel');
    const toggle = root?.querySelector('[data-theme-toggle]');
    return {
      host: host?.getAttribute('data-theme'),
      mode: toggle?.getAttribute('data-theme-mode'),
      icon: toggle?.textContent,
      panelBg: panel ? getComputedStyle(panel).backgroundColor : null,
      pageDark: document.documentElement.classList.contains('dark'),
      pageHl: getComputedStyle(document.documentElement).getPropertyValue('--aidn-hl-accept-bg').trim(),
    };
  });

const setPageTheme = (mode) =>
  page.evaluate((m) => {
    const html = document.documentElement;
    // 夹具同时写了 class 和 data-theme，两个都要改，否则显式标记仍会判深色
    if (m === 'dark') {
      html.classList.add('dark');
      html.dataset.theme = 'dark';
    } else {
      html.classList.remove('dark');
      html.dataset.theme = 'light';
    }
  }, mode);

const clickToggle = () =>
  page.evaluate(() => document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector('[data-theme-toggle]')?.click());

const openSettings = async () => {
  await page.evaluate(() => {
    const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
    [...(root?.querySelectorAll('.aidn-header__actions button') ?? [])].find((b) => b.title === '设置')?.click();
  });
  await page.waitForTimeout(400);
};

const pickTheme = async (label) => {
  await page.evaluate((text) => {
    const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
    [...(root?.querySelectorAll('.aidn-dialog .aidn-choice') ?? [])]
      // 必须匹配标题：描述里的「深浅色」会让 includes('浅色') 误命中「跟随」
      .find((c) => c.querySelector('.aidn-choice__title')?.textContent?.trim() === text)
      ?.querySelector('input')
      ?.click();
  }, label);
  await page.waitForTimeout(400);
};

const closeSettings = async () => {
  await page.evaluate(() => {
    const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
    [...(root?.querySelectorAll('.aidn-dialog .aidn-icon-btn') ?? [])].find((b) => b.getAttribute('aria-label') === '关闭')?.click();
  });
  await page.waitForTimeout(300);
};

function check(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}:`, JSON.stringify(actual), ok ? '' : '→ 期望 ' + JSON.stringify(expected));
  if (!ok) throw new Error(`[theme] ${label} 断言失败`);
}

await openPage();

// 1) 默认 auto：夹具页面是深色 → 面板深色
let s = await state();
check('初始 auto 跟随深色页', [s.mode, s.host, s.panelBg], ['auto', 'dark', 'rgb(19, 21, 23)']);
check('深色下按钮提示切浅色', s.icon, '☀');
await page.screenshot({ path: SHOTS + '/01-auto-dark.png' });

// 2) 点按钮 → 手动浅色；面板变白，但网页标记仍是深色页的一套
await clickToggle();
s = await state();
check('按钮切浅色', [s.mode, s.host, s.panelBg], ['light', 'light', 'rgb(255, 255, 255)']);
check('面板浅色不影响网页标记（网页仍深色）', s.pageHl, 'rgba(92, 189, 138, 0.26)');
await page.screenshot({ path: SHOTS + '/02-manual-light.png' });

// 3) 手动浅色时，网页切换主题不应影响面板
await setPageTheme('light');
await page.waitForTimeout(500);
s = await state();
check('页面转浅色后面板保持手动浅色', [s.mode, s.host, s.pageDark], ['light', 'light', false]);

await setPageTheme('dark');
await page.waitForTimeout(500);
s = await state();
check('页面转回深色仍保持手动浅色', [s.mode, s.host, s.pageDark], ['light', 'light', true]);

// 4) 设置里切回「跟随」→ 立即解析为深色
await openSettings();
await pickTheme('跟随网页');
s = await state();
check('设置切回跟随', [s.mode, s.host], ['auto', 'dark']);

// 5) auto 下页面转浅色，面板跟着变
await setPageTheme('light');
await page.waitForTimeout(600);
s = await state();
check('auto 跟随页面转浅色', [s.mode, s.host, s.panelBg], ['auto', 'light', 'rgb(255, 255, 255)']);
check('浅色下面板与网页标记同色系', s.pageHl, 'rgba(47, 125, 79, 0.22)');
await page.screenshot({ path: SHOTS + '/03-auto-light.png' });
await closeSettings();

// 6) 刷新后保持 auto，并重新解析当前页面（夹具默认深色）
await page.reload({ waitUntil: 'domcontentloaded' });
await waitForPanel(page);
s = await state();
check('刷新后仍为 auto', [s.mode, s.host], ['auto', 'dark']);
await page.screenshot({ path: SHOTS + '/04-after-reload.png' });

// 7) 手动深色持久化：切浅色页也仍是深色
await clickToggle(); // dark -> light? 当前 resolved=dark，点一次变 light
await page.waitForTimeout(400);
await clickToggle(); // light -> dark（手动锁定）
await page.waitForTimeout(400);
await setPageTheme('light');
await page.waitForTimeout(500);
s = await state();
check('手动深色在浅色页上保持', [s.mode, s.host, s.panelBg], ['dark', 'dark', 'rgb(19, 21, 23)']);

await page.reload({ waitUntil: 'domcontentloaded' });
await waitForPanel(page);
s = await state();
check('刷新后保持手动深色', [s.mode, s.host], ['dark', 'dark']);
await page.screenshot({ path: SHOTS + '/05-manual-dark.png' });

// 8) 设置弹窗里的单选与顶部按钮同步
await openSettings();
const radios = await page.evaluate(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  return [...(root?.querySelectorAll('input[name="aidn-theme"]') ?? [])].map((i) => i.checked);
});
check('设置单选中「深色」', radios, [false, false, true]);
await page.evaluate(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  [...(root?.querySelectorAll('.aidn-dialog .aidn-choice') ?? [])]
    .find((c) => c.querySelector('.aidn-choice__title')?.textContent?.trim() === '浅色')
    ?.querySelector('input')
    ?.click();
});
await page.waitForTimeout(400);
s = await state();
check('设置里切浅色与顶部按钮同步', [s.mode, s.host], ['light', 'light']);
await page.screenshot({ path: SHOTS + '/06-settings-light.png' });
await closeSettings();

console.log('theme scenarios done');
await browser.close();
