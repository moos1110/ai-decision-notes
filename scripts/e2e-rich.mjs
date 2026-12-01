import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { waitForPanel } from './lib/wait-panel.mjs';

/**
 * 富内容验收：
 * 1. 默认分栏生效；
 * 2. 选中 figure（图片 + 图注）可标注，面板卡片渲染 http(s) 图片且不带 iframe/video；
 * 3. 媒体之后的正文仍可标注，刷新后高亮恢复；
 * 4. 完整导出包含图片/视频/文件链接与“媒体与附件”附录。
 */
const EXT = path.resolve('dist');
const FIXTURE = fs.readFileSync('tests/fixtures/rich-content.html', 'utf8');
const OUT = './.e2e-tmp/aidn/rich';
const PROFILE = './.e2e-tmp/aidn/profile-rich';
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=',
  'base64',
);

fs.rmSync(OUT, { recursive: true, force: true });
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

await page.route('https://cdn.example.com/**', (route) =>
  route.fulfill({ status: 200, contentType: 'image/png', body: PNG }),
);
await page.route('https://chatgpt.com/**', async (route) => {
  const url = route.request().url();
  if (url.includes('/cdn/') || url.endsWith('.svg') || url.endsWith('.ico')) {
    return route.fulfill({ status: 404, body: '' });
  }
  return route.fulfill({
    status: 200,
    contentType: 'text/html; charset=utf-8',
    body: FIXTURE.replace('<head>', '<head><base href="https://chatgpt.com/">'),
  });
});

const state = () =>
  page.evaluate(() => {
    const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
    const panel = root?.querySelector('.aidn-panel');
    const main = document.querySelector('main');
    return {
      squeeze: document.documentElement.classList.contains('aidn-panel-squeeze'),
      margin: main ? getComputedStyle(main).marginRight : null,
      panelWidth: panel ? Math.round(panel.getBoundingClientRect().width) : null,
      cards: root?.querySelectorAll('.aidn-card').length ?? 0,
      panelImgs: [...(root?.querySelectorAll('.aidn-md img') ?? [])].map((img) => ({
        loading: img.getAttribute('loading'),
        referrerpolicy: img.getAttribute('referrerpolicy'),
        src: img.getAttribute('src'),
      })),
      iframes: root?.querySelectorAll('iframe').length ?? 0,
      videos: root?.querySelectorAll('video').length ?? 0,
    };
  });

function check(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}:`, JSON.stringify(actual), ok ? '' : '→ 期望 ' + JSON.stringify(expected));
  if (!ok) throw new Error(`[rich] ${label} 断言失败`);
}

async function clickToolbar(attitude) {
  await page.waitForFunction(
    () => Boolean(document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector('.aidn-toolbar')),
    { timeout: 8000 },
  );
  await page.evaluate((key) => {
    const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
    [...(root?.querySelectorAll('.aidn-toolbar__btn') ?? [])]
      .find((btn) => btn.getAttribute('data-attitude') === key)
      ?.click();
  }, attitude);
  await page.waitForTimeout(400);
}

async function selectFigure() {
  // 真实鼠标拖动很难精确覆盖“图片 + 图注”，这里用 DOM Range + 合成指针事件走同一条 refreshSelection
  await page.evaluate(() => {
    const figure = document.querySelector('figure');
    if (!figure) throw new Error('夹具里没有 figure');
    const range = document.createRange();
    range.selectNodeContents(figure);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    document.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 8, clientY: 8 }));
    document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 8, clientY: 8 }));
  });
}

async function dragParagraph() {
  const box = await page.evaluate(() => {
    const paragraph = document.querySelector('[data-markdown-copy="exclude"] p');
    if (!paragraph) return null;
    paragraph.scrollIntoView({ block: 'center' });
    const rect = paragraph.getBoundingClientRect();
    return { x: rect.left, y: rect.top + 6, w: Math.min(rect.width - 6, 300), h: 12 };
  });
  if (!box) throw new Error('夹具里没有正文段落');
  await page.mouse.move(box.x + 2, box.y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.w, box.y + box.h, { steps: 12 });
  await page.mouse.up();
  await page.waitForTimeout(500);
}

await page.goto('https://chatgpt.com/c/rich-fixture', { waitUntil: 'domcontentloaded' });
await waitForPanel(page);
await page.waitForTimeout(300);

const ready = await state();
check('默认分栏', [ready.squeeze, ready.margin], [true, `${ready.panelWidth}px`]);

// 1) 图片 + 图注：面板卡片应渲染 http(s) 图片
await selectFigure();
await clickToolbar('accept');
const afterFigure = await state();
check('figure 标注已生成', afterFigure.cards, 1);
check('面板渲染图片', afterFigure.panelImgs.length >= 1, true);
check(
  '图片懒加载且不带 Referer',
  afterFigure.panelImgs.every((img) => img.loading === 'lazy' && img.referrerpolicy === 'no-referrer'),
  true,
);
check('面板不含 iframe/video', [afterFigure.iframes, afterFigure.videos], [0, 0]);
await page.screenshot({ path: OUT + '/01-figure-card.png' });

// 2) 媒体之后的正文仍可标注
await dragParagraph();
await clickToolbar('discuss');
const afterText = await state();
check('正文标注已生成', afterText.cards, 2);
await page.screenshot({ path: OUT + '/02-text-card.png' });

// 3) 刷新后标注与高亮恢复
await page.reload({ waitUntil: 'domcontentloaded' });
await waitForPanel(page);
await page.waitForTimeout(500);
const reloaded = await state();
check('刷新后卡片恢复', reloaded.cards, 2);
const highlights = await page.evaluate(() => [...(window.CSS?.highlights?.keys?.() ?? [])]);
check('高亮注册恢复', highlights.includes('aidn-hl-accept') && highlights.includes('aidn-hl-discuss'), true);
await page.screenshot({ path: OUT + '/03-reloaded.png' });

// 4) 完整导出包含富内容链接与附录
await page.evaluate(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  [...(root?.querySelectorAll('.aidn-header__actions button') ?? [])].find((b) => b.textContent?.includes('导出'))?.click();
});
await page.waitForTimeout(400);
await page.evaluate(() => {
  const dialog = document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector('.aidn-dialog');
  [...(dialog?.querySelectorAll('.aidn-mode') ?? [])]
    .find((choice) => choice.querySelector('.aidn-mode__title')?.textContent?.startsWith('完整聊天记录'))
    ?.querySelector('input')
    ?.click();
});
await page.waitForTimeout(250);
const [download] = await Promise.all([
  page.waitForEvent('download', { timeout: 15000 }),
  page.evaluate(() => {
    const dialog = document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector('.aidn-dialog');
    [...(dialog?.querySelectorAll('.aidn-dialog__foot button') ?? [])]
      .find((b) => b.textContent?.includes('生成并下载'))
      ?.click();
  }),
]);
const target = path.join(OUT, download.suggestedFilename());
await download.saveAs(target);
const exported = fs.readFileSync(target, 'utf8');

for (const expected of [
  '![生成图](https://cdn.example.com/gen.png)',
  '![单元格图](https://cdn.example.com/cell.png)',
  '[视频：功能演示](https://cdn.example.com/demo.mp4)',
  '[文件：报告.pdf](https://cdn.example.com/report.pdf)',
  '**媒体与附件**',
  '![正文外图片](https://cdn.example.com/outside.png)',
  '- 交互组件：能力对比组件（跨域内容未导出）',
  '> ![生成图](https://cdn.example.com/gen.png)',
  '这段正文不应被当成操作栏跳过。',
  '已以链接或占位保留',
]) {
  if (!exported.includes(expected)) throw new Error(`导出缺少：${expected}`);
}
console.log('PASS 导出包含图片/视频/文件/附录与两条标注');
console.log('export bytes:', Buffer.byteLength(exported));

console.log('rich scenarios done');
await browser.close();
