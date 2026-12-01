import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { waitForPanel } from './lib/wait-panel.mjs';

const EXT = path.resolve('dist');
const FIXTURE = fs.readFileSync('tests/fixtures/chatgpt-sample.html', 'utf8');
const SHOTS = './.e2e-tmp/aidn/e2e';
const DOWNLOADS = './.e2e-tmp/aidn/downloads';
const PROFILE = './.e2e-tmp/aidn/profile';

fs.mkdirSync(SHOTS, { recursive: true });
fs.rmSync(DOWNLOADS, { recursive: true, force: true });
fs.mkdirSync(DOWNLOADS, { recursive: true });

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
    '--disable-features=DisableLoadExtensionCommandLineSwitch',
    '--disable-features=DisableLoadExtensionCommandLineSwitch',
  ],
  viewport: { width: 1440, height: 900 },
});

browser.on('serviceworker', (worker) => console.log('[service worker]', worker.url()));
await new Promise((resolve) => setTimeout(resolve, 1200));
console.log('service workers:', browser.serviceWorkers().map((w) => w.url()));

const page = await browser.newPage();
page.on('console', (msg) => {
  if (msg.type() === 'error' || msg.text().includes('决策摘要')) console.log('[console]', msg.type(), msg.text());
});
page.on('pageerror', (err) => console.log('[pageerror]', err.message));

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

await page.goto('https://chatgpt.com/c/e2e-conversation-id', { waitUntil: 'domcontentloaded' });
await waitForPanel(page);

const shadowCount = () =>
  page.evaluate(() => {
    const host = document.getElementById('ai-decision-notes-root');
    return host?.shadowRoot?.querySelectorAll('.aidn-card').length ?? -1;
  });

console.log('panel host:', await page.locator('#ai-decision-notes-root').count());
console.log(
  'panel rendered:',
  await page.evaluate(() => Boolean(document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector('.aidn-panel'))),
);
await page.screenshot({ path: SHOTS + '/01-initial.png' });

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

console.log('select #1:', await selectParagraph(0));
const toolbarGeo = await page.evaluate(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  const bar = root?.querySelector('.aidn-toolbar');
  const sel = window.getSelection();
  const range = sel && sel.rangeCount ? sel.getRangeAt(0).getBoundingClientRect() : null;
  const rect = bar?.getBoundingClientRect();
  return {
    visible: Boolean(bar),
    top: rect ? Math.round(rect.top) : null,
    bottom: rect ? Math.round(rect.bottom) : null,
    selBottom: range ? Math.round(range.bottom) : null,
    viewportH: window.innerHeight,
    placement: bar?.getAttribute('data-placement'),
  };
});
console.log('toolbar geometry:', JSON.stringify(toolbarGeo));
if (!toolbarGeo.visible || toolbarGeo.top < toolbarGeo.selBottom - 1) throw new Error('工具栏没有显示在选区下方');
if (toolbarGeo.bottom > toolbarGeo.viewportH + 1) throw new Error('工具栏超出视口底部');
if (toolbarGeo.placement !== null) throw new Error('工具栏仍带 data-placement');
await page.screenshot({ path: SHOTS + '/02-toolbar.png' });
console.log('click 认可:', await clickAttitude('认可'));
console.log('cards:', await shadowCount());

console.log('select #2:', await selectParagraph(2));
console.log('click 待讨论:', await clickAttitude('待讨论'));
console.log('cards:', await shadowCount());

console.log('select #3:', await selectParagraph(4));
console.log('click 不认可:', await clickAttitude('不认可'));
console.log(
  'quotes:',
  JSON.stringify(
    await page.evaluate(() => {
      const host = document.getElementById('ai-decision-notes-root');
      return [...(host?.shadowRoot?.querySelectorAll('.aidn-quote') ?? [])].map((el) => el.textContent?.slice(0, 24));
    }),
  ),
);
await page.screenshot({ path: SHOTS + '/03-three.png' });

await page.reload({ waitUntil: 'domcontentloaded' });
await waitForPanel(page);
console.log(
  'after reload:',
  JSON.stringify(
    await page.evaluate(() => {
      const host = document.getElementById('ai-decision-notes-root');
      return {
        cards: host?.shadowRoot?.querySelectorAll('.aidn-card').length ?? 0,
        headerCount: host?.shadowRoot?.querySelector('.aidn-header__count')?.textContent,
      };
    }),
  ),
);

// 修改态度：第 2 条 待讨论 → 认可
await page.evaluate(() => {
  const host = document.getElementById('ai-decision-notes-root');
  const card = host?.shadowRoot?.querySelectorAll('.aidn-card')[1];
  const btn = [...(card?.querySelectorAll('.aidn-card__actions .aidn-action') ?? [])].find((b) => b.textContent?.includes('态度'));
  btn?.click();
});
await page.waitForTimeout(300);
await page.evaluate(() => {
  const picker = document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector('.aidn-attitude-picker');
  const btn = [...(picker?.querySelectorAll('button') ?? [])].find((b) => b.textContent?.includes('认可'));
  btn?.click();
});
await page.waitForTimeout(450);
console.log(
  'tabs after change:',
  JSON.stringify(
    await page.evaluate(() => {
      const host = document.getElementById('ai-decision-notes-root');
      return [...(host?.shadowRoot?.querySelectorAll('.aidn-tab') ?? [])].map((t) => t.textContent);
    }),
  ),
);

async function openSettingsTab(label) {
  await page.evaluate((text) => {
    const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
    [...(root?.querySelectorAll('.aidn-settings-tab') ?? [])]
      .find((tab) => tab.textContent?.trim() === text)
      ?.click();
  }, label);
  await page.waitForTimeout(150);
}

async function exportWith(modeLabel) {
  await page.evaluate(() => {
    const host = document.getElementById('ai-decision-notes-root');
    const btn = [...(host?.shadowRoot?.querySelectorAll('.aidn-header__actions button') ?? [])].find((b) => b.textContent?.includes('导出'));
    btn?.click();
  });
  await page.waitForTimeout(400);
  await page.screenshot({ path: SHOTS + '/04-export-dialog.png' });
  await page.evaluate((label) => {
    const dialog = document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector('.aidn-dialog');
    const choice = [...(dialog?.querySelectorAll('.aidn-mode') ?? [])].find((c) =>
      c.querySelector('.aidn-mode__title')?.textContent?.trim().startsWith(label),
    );
    choice?.querySelector('input')?.click();
  }, modeLabel);
  await page.waitForTimeout(250);
  const diag = await page.evaluate(() => {
    const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
    const dialog = root?.querySelector('.aidn-dialog');
    const btn = [...(dialog?.querySelectorAll('.aidn-dialog__foot button') ?? [])].find((b) => b.textContent?.includes('生成并下载'));
    return {
      modeChecked: [...(dialog?.querySelectorAll('.aidn-mode input') ?? [])].map((i) => i.checked),
      warning: dialog?.querySelector('.aidn-integrity')?.textContent?.slice(0, 120),
      disabled: btn?.disabled,
      footer: root?.querySelector('.aidn-footer')?.textContent,
      cards: root?.querySelectorAll('.aidn-card').length,
    };
  });
  console.log('export diag:', JSON.stringify(diag));
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 15000 }),
    page.evaluate(() => {
      const dialog = document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector('.aidn-dialog');
      const btn = [...(dialog?.querySelectorAll('.aidn-dialog__foot button') ?? [])].find((b) => b.textContent?.includes('生成并下载'));
      btn?.click();
    }),
  ]);
  const target = path.join(DOWNLOADS, download.suggestedFilename());
  await download.saveAs(target);
  return target;
}

const summaryFile = await exportWith('仅摘要');
console.log('--- summary file ---');
console.log(fs.readFileSync(summaryFile, 'utf8').split('\n').slice(0, 26).join('\n'));
console.log('--- end ---');

const fullFile = await exportWith('完整聊天记录');
const fullText = fs.readFileSync(fullFile, 'utf8');
console.log('full file:', path.basename(fullFile), fs.statSync(fullFile).size, 'bytes');
const order = ['## 二、完整聊天记录', '## 三、上下文接续提示词', '## 四、用户决策摘要'].map((h) => fullText.indexOf(h));
console.log('section order:', JSON.stringify(order), '| correct:', order[0] > 0 && order[0] < order[1] && order[1] < order[2]);
console.log('prompt inserted:', fullText.includes('【新对话上下文接续说明】'));
console.log(
  'four attitudes:',
  JSON.stringify(['✅ 已认可的内容', '◉ 基本接受的内容', '💬 尚待讨论的内容', '❌ 明确不认可的内容'].map((h) => fullText.includes(h))),
);
console.log('reject section kept separately:', fullText.includes('**态度：** ❌ 不认可'));
console.log('accept count after change:', (fullText.match(/\*\*态度：\*\* ✅ 认可/g) ?? []).length);

// 模式 B：摘要 + 用户消息（只保留用户发送的内容）
const userFile = await exportWith('摘要 + 用户消息');
const userText = fs.readFileSync(userFile, 'utf8');
const userOrder = ['## 二、用户消息记录', '## 三、上下文接续提示词', '## 四、用户决策摘要'].map((h) =>
  userText.indexOf(h),
);
const userChecks = {
  title: userText.startsWith('# AI 对话摘要与用户消息'),
  sectionOrder: userOrder[0] > 0 && userOrder[0] < userOrder[1] && userOrder[1] < userOrder[2],
  userMessageKept: userText.includes('NPC如何做到没有人机位'),
  noAssistantTurn: !userText.includes('**AI：**'),
  fourAttitudes: ['✅ 已认可的内容', '◉ 基本接受的内容', '💬 尚待讨论的内容', '❌ 明确不认可的内容'].every(
    (heading) => userText.includes(heading),
  ),
};
console.log(
  'user-only export:',
  JSON.stringify(userChecks),
  path.basename(userFile),
  fs.statSync(userFile).size,
  'bytes',
);
if (Object.values(userChecks).some((value) => !value)) {
  throw new Error(`摘要 + 用户消息导出断言失败：${JSON.stringify(userChecks)}`);
}

// 记住上一次：设置 → 导出 → 记住上一次选择
await page.evaluate(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  [...(root?.querySelectorAll('.aidn-header__actions button') ?? [])].find((b) => b.title === '设置')?.click();
});
await page.waitForTimeout(400);
await openSettingsTab('导出');
await page.evaluate(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  [...(root?.querySelectorAll('.aidn-dialog .aidn-choice') ?? [])]
    .find((choice) => choice.querySelector('.aidn-choice__title')?.textContent?.trim() === '记住上一次选择')
    ?.querySelector('input')
    ?.click();
});
await page.waitForTimeout(200);
await page.evaluate(() => document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector('.aidn-dialog__close')?.click());
await page.waitForTimeout(300);

// 导出一次用户模式，并取消「用户备注」，让「上一次」带上非默认勾选
await page.evaluate(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  [...(root?.querySelectorAll('.aidn-header__actions button') ?? [])].find((b) => b.textContent?.includes('导出'))?.click();
});
await page.waitForTimeout(350);
await page.evaluate(() => {
  const dialog = document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector('.aidn-dialog');
  [...(dialog?.querySelectorAll('.aidn-mode') ?? [])]
    .find((mode) => mode.textContent?.trim().startsWith('摘要 + 用户消息'))
    ?.querySelector('input')
    ?.click();
  [...(dialog?.querySelectorAll('.aidn-option-grid .aidn-check') ?? [])]
    .find((label) => label.textContent?.trim() === '用户备注')
    ?.querySelector('input')
    ?.click();
});
await page.waitForTimeout(250);
const [rememberedDownload] = await Promise.all([
  page.waitForEvent('download', { timeout: 15000 }),
  page.evaluate(() => {
    const dialog = document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector('.aidn-dialog');
    [...(dialog?.querySelectorAll('.aidn-dialog__foot button') ?? [])]
      .find((btn) => btn.textContent?.includes('生成并下载'))
      ?.click();
  }),
]);
await rememberedDownload.saveAs(path.join(DOWNLOADS, rememberedDownload.suggestedFilename()));
await page.waitForTimeout(300);

// 重开导出：模式与勾选项都应沿用上一次
await page.evaluate(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  [...(root?.querySelectorAll('.aidn-header__actions button') ?? [])].find((b) => b.textContent?.includes('导出'))?.click();
});
await page.waitForTimeout(350);
const remembered = await page.evaluate(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  const dialog = root?.querySelector('.aidn-dialog');
  return {
    modes: [...(dialog?.querySelectorAll('.aidn-mode') ?? [])].map((mode) => ({
      label: mode.querySelector('.aidn-mode__title')?.textContent?.trim(),
      checked: Boolean(mode.querySelector('input')?.checked),
    })),
    noteChecked: Boolean(
      [...(dialog?.querySelectorAll('.aidn-option-grid .aidn-check') ?? [])]
        .find((label) => label.textContent?.trim() === '用户备注')
        ?.querySelector('input')?.checked,
    ),
  };
});
console.log('remembered export defaults:', JSON.stringify(remembered));
const rememberedOk =
  remembered.modes.find((mode) => mode.label === '摘要 + 用户消息')?.checked === true &&
  remembered.noteChecked === false;
if (!rememberedOk) {
  throw new Error(`记住上一次导出未生效：${JSON.stringify(remembered)}`);
}
await page.evaluate(() => {
  const dialog = document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector('.aidn-dialog');
  [...(dialog?.querySelectorAll('.aidn-dialog__foot button') ?? [])]
    .find((btn) => btn.textContent?.includes('取消'))
    ?.click();
});
await page.waitForTimeout(250);

await page.screenshot({ path: SHOTS + '/05-final.png' });

// 会话隔离：切换到另一个会话应看不到刚才的标注
const beforeSwitch = await shadowCount();
await page.goto('https://chatgpt.com/c/another-conversation-id', { waitUntil: 'domcontentloaded' });
await waitForPanel(page);
const otherConvCards = await shadowCount();
await page.goBack({ waitUntil: 'domcontentloaded' });
await waitForPanel(page);
const backCards = await shadowCount();
console.log('isolation:', JSON.stringify({ beforeSwitch, otherConvCards, backCards }));

const composerOk = await page.evaluate(() => {
  const composer = document.querySelector('.ProseMirror[contenteditable="true"]');
  if (!composer) return false;
  composer.focus();
  return document.activeElement === composer;
});
const selectionOk = await page.evaluate(() => {
  const p = document.querySelector('[data-markdown-text-style="assistant-message"] p');
  if (!p) return false;
  const range = document.createRange();
  range.selectNodeContents(p);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
  return (sel?.toString().length ?? 0) > 10;
});
console.log('composer focusable:', composerOk, '| native selection:', selectionOk);

// —— 设置：修改接续提示词并持久化，且导出时生效
await page.evaluate(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  [...(root?.querySelectorAll('.aidn-header__actions button') ?? [])].find((b) => b.title === '设置')?.click();
});
await page.waitForTimeout(400);
await openSettingsTab('导出');
const customPrompt = '自定义提示词：请继承以下已确认决策，不要重复被否定的方案。';
await page.evaluate((text) => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  const area = root?.querySelector('.aidn-textarea');
  if (!area) return;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
  setter?.call(area, text);
  area.dispatchEvent(new Event('input', { bubbles: true }));
}, customPrompt);
await page.waitForTimeout(200);
await page.evaluate(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  [...(root?.querySelectorAll('.aidn-dialog .aidn-btn') ?? [])].find((b) => b.textContent?.includes('保存模板'))?.click();
});
await page.waitForTimeout(500);
await page.evaluate(() => document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector('.aidn-dialog__close')?.click());
await page.waitForTimeout(300);

await page.reload({ waitUntil: 'domcontentloaded' });
await waitForPanel(page);
await page.evaluate(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  [...(root?.querySelectorAll('.aidn-header__actions button') ?? [])].find((b) => b.title === '设置')?.click();
});
await page.waitForTimeout(400);
await openSettingsTab('导出');
const persistedPrompt = await page.evaluate(() => document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector('.aidn-textarea')?.value ?? '');
console.log('prompt persisted after reload:', persistedPrompt.startsWith('自定义提示词'));
await page.evaluate(() => document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector('.aidn-dialog__close')?.click());
await page.waitForTimeout(300);

const customFile = await exportWith('完整聊天记录');
const customText = fs.readFileSync(customFile, 'utf8');
console.log('custom prompt used in export:', customText.includes('自定义提示词：请继承以下已确认决策'));

// —— 清除数据
await page.evaluate(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  [...(root?.querySelectorAll('.aidn-header__actions button') ?? [])].find((b) => b.title === '设置')?.click();
});
await page.waitForTimeout(400);
await openSettingsTab('数据');
await page.evaluate(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  [...(root?.querySelectorAll('.aidn-btn') ?? [])].find((b) => b.textContent?.includes('清除全部本地数据'))?.click();
});
await page.waitForTimeout(200);
await page.evaluate(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  [...(root?.querySelectorAll('.aidn-btn') ?? [])].find((b) => b.textContent?.includes('确认清除全部数据'))?.click();
});
await page.waitForTimeout(600);
console.log('cards after clear all:', await shadowCount());

await browser.close();
