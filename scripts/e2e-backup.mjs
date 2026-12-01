import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { waitForPanel } from './lib/wait-panel.mjs';

/**
 * 回归「备份与恢复」：
 *  标注 → 导出 JSON（含消息缓存）→ 清除全部 → 覆盖恢复（卡片/统计恢复）
 *  → 再导入走合并（跳过已存在）→ 平台不匹配被拒且数据不变。
 */
const EXT = path.resolve('dist');
const FIXTURE = fs.readFileSync('tests/fixtures/chatgpt-sample.html', 'utf8');
const ROOT = './.e2e-tmp/aidn';
const SHOTS = path.join(ROOT, 'backup');
const DOWNLOADS = path.join(ROOT, 'downloads-backup');
const PROFILE = path.join(ROOT, 'profile-backup');

fs.mkdirSync(SHOTS, { recursive: true });
fs.rmSync(DOWNLOADS, { recursive: true, force: true });
fs.mkdirSync(DOWNLOADS, { recursive: true });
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

const page = await context.newPage();
page.on('pageerror', (err) => console.log('[backup][pageerror]', err.message));
page.on('console', (msg) => {
  if (msg.type() === 'error') console.log('[backup][console]', msg.text().slice(0, 160));
});

await page.route('https://chatgpt.com/**', async (route) => {
  const url = route.request().url();
  if (url.includes('/cdn/') || url.endsWith('.svg') || url.endsWith('.ico')) return route.fulfill({ status: 404, body: '' });
  return route.fulfill({
    status: 200,
    contentType: 'text/html; charset=utf-8',
    body: FIXTURE.replace('<head>', '<head><base href="https://chatgpt.com/">'),
  });
});

await page.goto('https://chatgpt.com/c/e2e-backup-conversation', { waitUntil: 'domcontentloaded' });
await waitForPanel(page);

const wait = (ms) => page.waitForTimeout(ms);

async function shadowEval(fn, arg) {
  return page.evaluate(fn, arg);
}

async function waitShadow(selector, timeout = 8000) {
  await page.waitForFunction(
    (sel) => Boolean(document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelector(sel)),
    selector,
    { timeout },
  );
}

async function shadowClick(selector, text) {
  return shadowEval(
    ({ selector, text }) => {
      const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
      const target = [...(root?.querySelectorAll(selector) ?? [])].find((el) => !text || el.textContent?.includes(text));
      if (!target) return false;
      target.click();
      return true;
    },
    { selector, text },
  );
}

async function countCards() {
  return shadowEval(
    () => document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelectorAll('.aidn-card').length ?? -1,
  );
}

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
  await wait(450);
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
  await wait(400);
  return true;
}

async function openSettings() {
  const ok = await shadowEval(() => {
    const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
    const btn = [...(root?.querySelectorAll('.aidn-header__actions button') ?? [])].find((b) => b.title === '设置');
    if (!btn) return false;
    btn.click();
    return true;
  });
  if (!ok) throw new Error('找不到设置入口');
  await wait(350);
}

async function openSettingsTab(label) {
  await shadowEval((text) => {
    const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
    [...(root?.querySelectorAll('.aidn-settings-tab') ?? [])]
      .find((tab) => tab.textContent?.trim() === text)
      ?.click();
  }, label);
  await wait(200);
}

async function openBackupFromSettings() {
  if (!(await shadowClick('.aidn-dialog--settings .aidn-btn', '打开备份与恢复'))) {
    throw new Error('设置里找不到「打开备份与恢复」');
  }
  await waitShadow('.aidn-dialog--backup');
  await wait(250);
}

async function switchBackupMode(title) {
  const ok = await shadowEval((text) => {
    const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
    const label = [...(root?.querySelectorAll('.aidn-dialog--backup .aidn-mode') ?? [])].find((el) =>
      el.textContent?.includes(text),
    );
    const input = label?.querySelector('input');
    if (!input) return false;
    input.click();
    return true;
  }, title);
  if (!ok) throw new Error(`备份弹窗找不到模式：${title}`);
  await wait(250);
}

async function setBackupFile(filePath) {
  // Playwright 的 CSS 定位可穿透 open shadow DOM；找不到时退回 ElementHandle
  const locator = page.locator('.aidn-dialog--backup input[type=file]');
  if ((await locator.count()) > 0) {
    await locator.first().setInputFiles(filePath);
  } else {
    const handle = await page.evaluateHandle(
      () =>
        document
          .getElementById('ai-decision-notes-root')
          ?.shadowRoot?.querySelector('.aidn-dialog--backup input[type=file]') ?? null,
    );
    const element = handle.asElement();
    if (!element) throw new Error('找不到备份文件输入框');
    await element.setInputFiles(filePath);
  }
  await waitShadow('.aidn-dialog--backup .aidn-backup-summary');
  await wait(200);
}

async function toggleBackupCheck(text) {
  const state = await shadowEval((label) => {
    const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
    const target = [...(root?.querySelectorAll('.aidn-dialog--backup label.aidn-check') ?? [])].find((el) =>
      el.textContent?.includes(label),
    );
    const input = target?.querySelector('input');
    if (!input) return null;
    if (!input.checked) input.click();
    return input.checked;
  }, text);
  if (state !== true) throw new Error(`备份弹窗勾选失败：${text}`);
  await wait(150);
}

async function chooseBackupChoice(text) {
  const ok = await shadowEval((label) => {
    const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
    const target = [...(root?.querySelectorAll('.aidn-dialog--backup .aidn-choice') ?? [])].find((el) =>
      el.textContent?.includes(label),
    );
    const input = target?.querySelector('input');
    if (!input) return false;
    input.click();
    return true;
  }, text);
  if (!ok) throw new Error(`备份弹窗找不到选项：${text}`);
  await wait(200);
}

async function clickBackupFoot(text) {
  const ok = await shadowClick('.aidn-dialog--backup .aidn-dialog__foot .aidn-btn', text);
  if (!ok) throw new Error(`备份弹窗底部找不到按钮：${text}`);
  await wait(250);
}

async function openDataDialog() {
  const ok = await shadowEval(() => {
    const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
    const btn = root?.querySelector('.aidn-header__actions button[aria-label="数据管理"]');
    if (!btn) return false;
    btn.click();
    return true;
  });
  if (!ok) throw new Error('找不到数据管理入口');
  await waitShadow('.aidn-data-row');
  await wait(250);
}

async function readDataStats() {
  return shadowEval(() => {
    const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
    const read = (kind) =>
      root?.querySelector(`.aidn-data-stat[data-kind="${kind}"] strong`)?.textContent?.trim() ?? '';
    return {
      conversations: read('conversations'),
      annotations: read('annotations'),
      messages: read('messages'),
    };
  });
}

async function readSuccessText() {
  return shadowEval(
    () =>
      document
        .getElementById('ai-decision-notes-root')
        ?.shadowRoot?.querySelector('.aidn-dialog--backup .aidn-backup-success')?.textContent ?? '',
  );
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

// 1. 标注一条，给消息缓存留出采集时间
if (!(await selectParagraph(0))) throw new Error('夹具里找不到可划词的段落');
if (!(await clickAttitude('认可'))) throw new Error('态度按钮没有出现');
await wait(1500);
const cardsBeforeBackup = await countCards();
assert(cardsBeforeBackup === 1, `标注后卡片数应为 1，实际 ${cardsBeforeBackup}`);

// 2. 设置 → 数据 → 备份与恢复，勾选消息缓存后导出
await openSettings();
await openSettingsTab('数据');
await openBackupFromSettings();
await waitShadow('.aidn-dialog--backup .aidn-backup-file, .aidn-dialog--backup .aidn-mode');
await toggleBackupCheck('消息缓存');

const [download] = await Promise.all([
  page.waitForEvent('download', { timeout: 30000 }),
  shadowClick('.aidn-dialog--backup .aidn-dialog__foot .aidn-btn--solid', '导出 JSON'),
]);
const backupPath = path.join(DOWNLOADS, download.suggestedFilename());
await download.saveAs(backupPath);
await page.screenshot({ path: path.join(SHOTS, '01-export.png') });
console.log('[backup] saved:', path.basename(backupPath), fs.statSync(backupPath).size, 'bytes');

const backup = JSON.parse(fs.readFileSync(backupPath, 'utf8'));
const exportChecks = {
  kind: backup.kind === 'ai-decision-notes-backup',
  version: backup.version === 1,
  platform: backup.platform === 'chatgpt',
  platformName: backup.platformName === 'ChatGPT',
  annotations: Number(backup.counts?.annotations) > 0,
  messages: Number(backup.counts?.messages) > 0,
  messagesSection: Array.isArray(backup.sections?.messages),
  conversationsSection: Array.isArray(backup.sections?.conversations),
};
console.log('[backup] export checks:', JSON.stringify(exportChecks));
if (Object.values(exportChecks).some((value) => !value)) {
  throw new Error(`备份导出断言失败：${JSON.stringify(exportChecks)}`);
}

// 3. 关闭备份弹窗 → 清除全部本地数据
await clickBackupFoot('关闭');
await wait(250);
await openSettings();
await openSettingsTab('数据');
if (!(await shadowClick('.aidn-dialog--settings .aidn-btn', '清除全部本地数据'))) {
  throw new Error('找不到「清除全部本地数据」');
}
await wait(200);
if (!(await shadowClick('.aidn-dialog--settings .aidn-btn', '确认清除全部数据'))) {
  throw new Error('找不到清除确认按钮');
}
await wait(900);
const cardsAfterClear = await countCards();
console.log('[backup] cards after clear:', cardsAfterClear);
assert(cardsAfterClear === 0, `清除后卡片数应为 0，实际 ${cardsAfterClear}`);

// 4. 导入备份：覆盖恢复
await openBackupFromSettings();
await switchBackupMode('导入备份');
await waitShadow('.aidn-dialog--backup .aidn-dropzone');
await setBackupFile(backupPath);
await chooseBackupChoice('覆盖（先清空当前站点数据）');
await toggleBackupCheck('我已知晓');
await clickBackupFoot('导入备份');
await waitShadow('.aidn-dialog--backup .aidn-backup-success');
await wait(700);
const overwriteText = await readSuccessText();
const cardsAfterRestore = await countCards();
await page.screenshot({ path: path.join(SHOTS, '02-overwrite-restore.png') });
console.log('[backup] overwrite:', JSON.stringify(overwriteText), '| cards:', cardsAfterRestore);
assert(overwriteText.includes('已恢复'), `覆盖恢复没有成功文案：${overwriteText}`);
assert(overwriteText.includes('会话 1'), `覆盖恢复会话数不对：${overwriteText}`);
assert(overwriteText.includes('摘要 1'), `覆盖恢复摘要数不对：${overwriteText}`);
assert(overwriteText.includes('刷新页面后完全生效'), `覆盖恢复未提示设置写入：${overwriteText}`);
assert(cardsAfterRestore === 1, `覆盖恢复后卡片数应为 1，实际 ${cardsAfterRestore}`);

// 5. 数据统计应恢复
await clickBackupFoot('完成');
await wait(250);
await openDataDialog();
const statsRestored = await readDataStats();
await page.screenshot({ path: path.join(SHOTS, '03-stats-restored.png') });
console.log('[backup] stats after restore:', JSON.stringify(statsRestored));
assert(statsRestored.conversations === '1', `恢复后会话数应为 1：${JSON.stringify(statsRestored)}`);
assert(statsRestored.annotations === '1', `恢复后摘要数应为 1：${JSON.stringify(statsRestored)}`);
assert(Number(statsRestored.messages) > 0, `恢复后应有缓存消息：${JSON.stringify(statsRestored)}`);
await shadowClick('.aidn-dialog--wide .aidn-dialog__foot .aidn-btn', '关闭');
await wait(250);

// 6. 再次导入：合并模式应跳过已存在记录
await openSettings();
await openSettingsTab('数据');
await openBackupFromSettings();
await switchBackupMode('导入备份');
await waitShadow('.aidn-dialog--backup .aidn-dropzone');
await setBackupFile(backupPath);
await clickBackupFoot('导入备份');
await waitShadow('.aidn-dialog--backup .aidn-backup-success');
await wait(500);
const mergeText = await readSuccessText();
console.log('[backup] merge:', JSON.stringify(mergeText));
assert(mergeText.includes('跳过已存在记录'), `合并导入没有跳过提示：${mergeText}`);
const cardsAfterMerge = await countCards();
assert(cardsAfterMerge === 1, `合并后卡片数应保持 1，实际 ${cardsAfterMerge}`);

// 7. 平台不匹配：拒绝导入且数据不变
const mismatch = { ...backup, platform: 'deepseek', platformName: 'DeepSeek' };
const mismatchPath = path.join(DOWNLOADS, 'backup-mismatch.json');
fs.writeFileSync(mismatchPath, JSON.stringify(mismatch, null, 2));

await clickBackupFoot('完成');
await wait(250);
await openSettings();
await openSettingsTab('数据');
await openBackupFromSettings();
await switchBackupMode('导入备份');
await waitShadow('.aidn-dialog--backup .aidn-dropzone');
await setBackupFile(mismatchPath);
await page.waitForFunction(
  () =>
    [...(document.getElementById('ai-decision-notes-root')?.shadowRoot?.querySelectorAll('.aidn-dialog--backup .aidn-warning') ?? [])].some(
      (el) => el.textContent?.includes('该备份属于'),
    ),
  null,
  { timeout: 8000 },
);
const mismatchInfo = await shadowEval(() => {
  const root = document.getElementById('ai-decision-notes-root')?.shadowRoot;
  const warnings = [...(root?.querySelectorAll('.aidn-dialog--backup .aidn-warning') ?? [])].map(
    (el) => el.textContent ?? '',
  );
  const importBtn = [...(root?.querySelectorAll('.aidn-dialog--backup .aidn-dialog__foot .aidn-btn--solid') ?? [])].find(
    (b) => b.textContent?.includes('导入备份'),
  );
  return { warnings, disabled: Boolean(importBtn?.disabled) };
});
await page.screenshot({ path: path.join(SHOTS, '04-platform-mismatch.png') });
console.log('[backup] mismatch:', JSON.stringify(mismatchInfo));
assert(mismatchInfo.warnings.some((text) => text.includes('该备份属于 DeepSeek')), '未提示平台不匹配');
assert(mismatchInfo.disabled === true, '平台不匹配时导入按钮仍可点击');

await clickBackupFoot('关闭');
await wait(300);
const cardsAfterMismatch = await countCards();
assert(cardsAfterMismatch === 1, `平台不匹配不应改动数据，卡片数 ${cardsAfterMismatch}`);

await page.close();
await context.close();
console.log('backup scenario done');
