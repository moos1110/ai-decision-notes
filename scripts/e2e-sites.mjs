import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { waitForPanel } from './lib/wait-panel.mjs';

/**
 * 多 AI 站点验收：面板出现、消息可标注、刷新后恢复、分栏生效。
 * 每个站点使用裁剪夹具，route 拦截站点域名。
 */
const EXT = path.resolve('dist');
const OUT = './.e2e-tmp/aidn/sites';
const PROFILE = './.e2e-tmp/aidn/profile-sites';

fs.rmSync(OUT, { recursive: true, force: true });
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
    '--no-first-run',
    '--no-default-browser-check',
  ],
  viewport: { width: 1440, height: 900 },
});

const page = await browser.newPage();
page.on('pageerror', (err) => console.log('[pageerror]', err.message));
page.on('console', (msg) => {
  if (msg.type() === 'error' && !msg.text().includes('404')) console.log('[console]', msg.text().slice(0, 160));
});

const fixtures = [
  {
    id: 'deepseek',
    url: 'https://chat.deepseek.com/a/chat/s/11111111-2222-3333-4444-555555555555',
    domain: 'https://chat.deepseek.com/**',
    file: 'deepseek-sample.html',
    paragraph: '.ds-assistant-message-main-content p',
    external: '._7780f2e',
  },
  {
    id: 'gemini',
    url: 'https://gemini.google.com/app/8f6f861e7a50cd46',
    domain: 'https://gemini.google.com/**',
    file: 'gemini-sample.html',
    paragraph: '.markdown p',
    external: null,
  },
  {
    id: 'gemini-remy',
    url: 'https://gemini.google.com/app/2d7795a77a8ff89a',
    domain: 'https://gemini.google.com/**',
    file: 'gemini-remy-sample.html',
    paragraph: '.markdown p',
    external: null,
  },
  {
    id: 'doubao-chat',
    url: 'https://www.doubao.com/chat/63311711316681986',
    domain: 'https://www.doubao.com/**',
    file: 'doubao-chat-sample.html',
    paragraph: '[data-testid="message_content"] p',
    external: null,
  },
  {
    id: 'doubao-cloud',
    url: 'https://www.doubao.com/chat/70000000000000002',
    domain: 'https://www.doubao.com/**',
    file: 'doubao-cloud-sample.html',
    paragraph: '[data-testid="message_content"] p',
    external: null,
  },
  {
    id: 'glm',
    url: 'https://chatglm.cn/chat/agent/8f6f861e7a50cd46',
    domain: 'https://chatglm.cn/**',
    file: 'glm-chat-sample.html',
    paragraph: '.markdown-body p',
    external: '.layout-main',
  },
  {
    id: 'qianwen-chat',
    url: 'https://www.qianwen.com/chat/7d83c4360a9345f8bab1798c4a2447e6',
    domain: 'https://www.qianwen.com/**',
    file: 'qianwen-chat-sample.html',
    paragraph: '.answer-common-card .qk-md-paragraph',
    external: '.mainContent-FPQMqL',
  },
  {
    id: 'qianwen-go',
    url: 'https://www.qianwen.com/chat/workbench/agent%3Amain%3A004d4773a3104531983a872f5a3e1e1f',
    domain: 'https://www.qianwen.com/**',
    file: 'qianwen-go-sample.html',
    paragraph: '.answer-common-card .qk-md-paragraph',
    external: null,
  },
];

for (const site of fixtures) {
  const html = fs.readFileSync(path.resolve('tests/fixtures', site.file), 'utf8');
  await page.route(site.domain, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: html.replace('<head>', `<head><base href="${new URL(site.url).origin}/">`),
    }),
  );

  await page.goto(site.url, { waitUntil: 'domcontentloaded' });
  await waitForPanel(page);
  await page.waitForTimeout(400);

  const layout = await page.evaluate((externalSelector) => {
    const host = document.getElementById('ai-decision-notes-root');
    const panel = host?.shadowRoot?.querySelector('.aidn-panel');
    const external = externalSelector ? document.querySelector(externalSelector) : null;
    const main = document.querySelector('main');
    return {
      host: Boolean(host),
      cards: host?.shadowRoot?.querySelectorAll('.aidn-card').length ?? 0,
      panelWidth: panel ? Math.round(panel.getBoundingClientRect().width) : null,
      squeeze: host?.dataset.squeeze,
      cls: document.documentElement.classList.contains('aidn-panel-squeeze'),
      externalMargin: external ? getComputedStyle(external).marginRight : null,
      mainMargin: main ? getComputedStyle(main).marginRight : null,
      unavailable: host?.shadowRoot?.querySelector('.aidn-footer')?.textContent?.slice(0, 40),
    };
  }, site.external);

  if (!layout.host) throw new Error(`${site.id}: 面板未出现`);
  if (layout.squeeze !== 'true') throw new Error(`${site.id}: 未进入分栏`);
  if (site.external) {
    if (layout.cls) throw new Error(`${site.id}: 无 main 站点不应切 CSS class`);
    if (layout.externalMargin !== `${layout.panelWidth}px`) {
      throw new Error(`${site.id}: 外部挤压 margin 不匹配 ${layout.externalMargin} vs ${layout.panelWidth}`);
    }
  } else if (layout.mainMargin !== `${layout.panelWidth}px`) {
    throw new Error(`${site.id}: main margin 不匹配 ${layout.mainMargin} vs ${layout.panelWidth}`);
  }

  if (site.id === 'glm') {
    const glm = await page.evaluate(() => ({
      hasMain: Boolean(document.querySelector('main')),
      codeLines: document.querySelectorAll('pre.code-pane .line-content').length,
      rowsHaveAttrs: [...document.querySelectorAll('.chat-list__message-row')].every(
        (row) => row.dataset.messageId && row.dataset.messageStatus,
      ),
      overflow: document.documentElement.scrollWidth - window.innerWidth,
    }));
    if (glm.hasMain) throw new Error('glm: 夹具不应包含 main');
    if (glm.codeLines < 4) throw new Error(`glm: 缺少 code-pane 行结构 (${glm.codeLines})`);
    if (!glm.rowsHaveAttrs) throw new Error('glm: 消息行缺少 data-message-id/status');
    if (glm.overflow > 1) throw new Error(`glm: 分栏后横向溢出 ${glm.overflow}px`);
  }

  if (site.id === 'glm') {
    // 模拟智谱清言：页面在 pointerdown 时清掉原生选区。插件不应因此收起悬浮栏。
    await page.evaluate(() => {
      document.addEventListener(
        'pointerdown',
        () => window.getSelection()?.removeAllRanges(),
        true,
      );
    });
  }

  if (site.id === 'qianwen-chat' || site.id === 'qianwen-go') {
    const qianwen = await page.evaluate(() => ({
      rounds: document.querySelectorAll('.chat-round[data-chat]').length,
      hasStickyHeader: Boolean(document.querySelector('.qw-table-v2-sticky-header')),
      hasCodeLines: Boolean(document.querySelector('.qw-md-code .react-syntax-highlighter-line-number')),
      hasExecutionProcess: Boolean(document.querySelector('[class*="execution-process"]')),
      hasMain: Boolean(document.querySelector('main[data-session-id]')),
    }));
    if (qianwen.rounds !== 2) throw new Error(`${site.id}: 夹具应有 2 轮消息 (${qianwen.rounds})`);
    if (!qianwen.hasStickyHeader) throw new Error(`${site.id}: 缺少表格 sticky 表头`);
    if (!qianwen.hasCodeLines) throw new Error(`${site.id}: 缺少代码块行号`);
    if (site.id === 'qianwen-go') {
      if (!qianwen.hasMain) throw new Error('qianwen-go: 缺少 main[data-session-id]');
      if (!qianwen.hasExecutionProcess) throw new Error('qianwen-go: 缺少 execution-process 中间卡');
    }
  }

  // 划词标注
  const box = await page.evaluate((selector) => {
    const paragraph = document.querySelector(selector);
    if (!paragraph) return null;
    paragraph.scrollIntoView({ block: 'center' });
    const rect = paragraph.getBoundingClientRect();
    return { x: rect.left, y: rect.top + 6, w: Math.min(rect.width - 6, 220), h: 12 };
  }, site.paragraph);
  if (!box) throw new Error(`${site.id}: 找不到正文段落`);

  await page.mouse.move(box.x + 2, box.y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.w, box.y + box.h, { steps: 10 });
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
  await page.waitForTimeout(400);
  const after = await page.evaluate(() => ({
    cards: document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelectorAll('.aidn-card').length ?? 0,
  }));
  if (after.cards !== 1) throw new Error(`${site.id}: 标注未生成（cards=${after.cards}）`);

  await page.reload({ waitUntil: 'domcontentloaded' });
  await waitForPanel(page);
  await page.waitForTimeout(500);
  const reloaded = await page.evaluate(() => ({
    cards: document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelectorAll('.aidn-card').length ?? 0,
  }));
  if (reloaded.cards !== 1) throw new Error(`${site.id}: 刷新后标注未恢复（cards=${reloaded.cards}）`);

  await page.screenshot({ path: `${OUT}/${site.id}.png` });
  console.log(`PASS ${site.id}: 分栏=${layout.squeeze} cards=1 刷新恢复`);
}

console.log('site scenarios done');
await browser.close();
