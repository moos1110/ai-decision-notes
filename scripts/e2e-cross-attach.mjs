import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { waitForPanel } from './lib/wait-panel.mjs';

/**
 * 跨 AI 新建挂载验收：
 * ChatGPT 页面打开「新对话」→ 选择 DeepSeek → 新标签页打开 DeepSeek 新对话 → .md 写入输入框。
 * 断言源页不写 pending、不触发下载；目标页认领后清空载荷。
 */
const EXT = path.resolve('dist');
const SOURCE = fs.readFileSync('tests/fixtures/chatgpt-sample.html', 'utf8');
const TARGET = fs.readFileSync('tests/fixtures/deepseek-new.html', 'utf8');
const OUT = './.e2e-tmp/aidn/cross';
const PROFILE = './.e2e-tmp/aidn/profile-cross';

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
fs.rmSync(PROFILE, { recursive: true, force: true });

const context = await chromium.launchPersistentContext(PROFILE, {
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

await context.route('https://chatgpt.com/**', (route) =>
  route.fulfill({
    status: 200,
    contentType: 'text/html; charset=utf-8',
    body: SOURCE.replace('<head>', '<head><base href="https://chatgpt.com/">'),
  }),
);
await context.route('https://chat.deepseek.com/**', (route) =>
  route.fulfill({
    status: 200,
    contentType: 'text/html; charset=utf-8',
    body: TARGET.replace('<head>', '<head><base href="https://chat.deepseek.com/">'),
  }),
);

const page = await context.newPage();
let sourceDownloads = 0;
page.on('download', () => {
  sourceDownloads += 1;
});
page.on('pageerror', (err) => console.log('[source pageerror]', err.message));

await page.goto('https://chatgpt.com/c/e2e-cross-attach', { waitUntil: 'domcontentloaded' });
await waitForPanel(page);
await page.waitForTimeout(300);

await page.evaluate(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  [...(root?.querySelectorAll('.aidn-header__actions button') ?? [])]
    .find((btn) => btn.textContent?.includes('新对话'))
    ?.click();
});
await page.waitForTimeout(400);
await page.evaluate(() => {
  const dialog = document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector('.aidn-dialog');
  [...(dialog?.querySelectorAll('.aidn-choice') ?? [])]
    .find((choice) => choice.textContent?.includes('DeepSeek'))
    ?.querySelector('input')
    ?.click();
});
await page.waitForTimeout(200);
await page.screenshot({ path: OUT + '/01-target-picker.png' });

const [target] = await Promise.all([
  context.waitForEvent('page', { timeout: 15000 }),
  page.evaluate(() => {
    const dialog = document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector('.aidn-dialog');
    [...(dialog?.querySelectorAll('.aidn-dialog__foot button') ?? [])]
      .find((btn) => btn.textContent?.includes('在新标签页打开并挂载'))
      ?.click();
  }),
]);

target.on('pageerror', (err) => console.log('[target pageerror]', err.message));
let targetDownloads = 0;
target.on('download', () => {
  targetDownloads += 1;
});

await target.waitForURL('https://chat.deepseek.com/**', { timeout: 20000 });
await waitForPanel(target);
await target.waitForFunction(
  () => {
    const input = document.querySelector('input[type="file"][multiple]');
    return Boolean(input && input.files && input.files.length === 1);
  },
  { timeout: 15000 },
);

const targetState = await target.evaluate(() => {
  const input = document.querySelector('input[type="file"][multiple]');
  const host = document.getElementById('ai-decision-notes-root');
  return {
    url: location.href,
    files: input?.files?.length ?? 0,
    filename: input?.files?.[0]?.name ?? '',
    pending: sessionStorage.getItem('aidn:pending-upload'),
    toast: host?.shadowRoot?.querySelector('.aidn-toast')?.textContent ?? '',
  };
});
const sourceState = await page.evaluate(() => ({
  pending: sessionStorage.getItem('aidn:pending-upload'),
  dialogOpen: Boolean(document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector('.aidn-dialog')),
  toast: document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector('.aidn-toast')?.textContent ?? '',
}));

console.log('target:', JSON.stringify(targetState));
console.log('source:', JSON.stringify(sourceState));

if (targetState.files !== 1) throw new Error('目标页没有拿到附件');
if (!targetState.filename.endsWith('.md')) throw new Error('目标页附件不是 .md');
if (targetState.pending !== null) throw new Error('目标页挂载成功后仍残留 pending 载荷');
if (sourceState.pending !== null) throw new Error('源页不应写入 pending 载荷');
if (sourceState.dialogOpen) throw new Error('源页弹窗未关闭');
if (sourceDownloads !== 0 || targetDownloads !== 0) throw new Error('不应触发任何下载');
if (!sourceState.toast.includes('DeepSeek')) throw new Error(`源页没有跨 AI 提示：${sourceState.toast}`);

await target.screenshot({ path: OUT + '/02-target-attached.png' });
console.log('PASS 跨 AI：ChatGPT → DeepSeek 新标签页挂载成功');
await context.close();
