import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { withGeminiDropZone } from './lib/gemini-dropzone.mjs';
import { waitForPanel } from './lib/wait-panel.mjs';

/**
 * 同站点「新对话 → 挂载」验收：
 * DeepSeek / Gemini / 豆包 从已有会话点击新对话，新页面 composer 必须出现附件。
 */
const EXT = path.resolve('dist');
const OUT = './.e2e-tmp/aidn/attach-sites';
const PROFILE = './.e2e-tmp/aidn/profile-attach-sites';

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
fs.rmSync(PROFILE, { recursive: true, force: true });

const read = (name) => fs.readFileSync(path.resolve('tests/fixtures', name), 'utf8');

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
let downloads = 0;
page.on('download', () => {
  downloads += 1;
});
page.on('pageerror', (err) => console.log('[pageerror]', err.message));

const routes = [
  {
    id: 'deepseek',
    pattern: 'https://chat.deepseek.com/**',
    origin: 'https://chat.deepseek.com',
    conversationPath: '/a/chat/s/',
    conversation: 'deepseek-sample.html',
    fresh: 'deepseek-new.html',
    freshPath: '/',
    sourceUrl: 'https://chat.deepseek.com/a/chat/s/11111111-2222-3333-4444-555555555555',
    assert: async () => {
      await page.waitForFunction(
        () => {
          const input = document.querySelector('input[type="file"][multiple]');
          return Boolean(input && input.files && input.files.length === 1);
        },
        { timeout: 15000 },
      );
      return page.evaluate(() => {
        const input = document.querySelector('input[type="file"][multiple]');
        return { files: input?.files?.length ?? 0, pending: sessionStorage.getItem('aidn:pending-upload') };
      });
    },
  },
  {
    id: 'gemini',
    pattern: 'https://gemini.google.com/**',
    origin: 'https://gemini.google.com',
    conversationPath: '/app/',
    conversation: 'gemini-sample.html',
    fresh: 'gemini-new.html',
    freshPath: '/app',
    sourceUrl: 'https://gemini.google.com/app/8f6f861e7a50cd46',
    assert: async () => {
      await page.waitForSelector('.attachment-preview-wrapper', { timeout: 15000 });
      const data = await page.evaluate(() => {
        const log = window.__aidnDropLog || [];
        const fieldDrops = log.filter((entry) => entry.type === 'drop' && entry.phase === 'field');
        const allDrops = log.filter((entry) => entry.type === 'drop');
        const enter = log.find((entry) => entry.type === 'dragenter' && entry.phase === 'host');
        const chip = log.find((entry) => entry.type === 'chip');
        const field = document.querySelector('.text-input-field');
        const rect = field.getBoundingClientRect();
        const host = document.querySelector('.xap-uploader-dropzone');
        return {
          chips: document.querySelectorAll('.uploader-file-preview-container').length,
          fieldDrops: fieldDrops.length,
          dropTargets: allDrops.map((entry) => entry.target),
          gap: enter && fieldDrops[0] ? fieldDrops[0].t - enter.t : -1,
          point: fieldDrops[0] ? [fieldDrops[0].clientX, fieldDrops[0].clientY] : [0, 0],
          rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
          mime: chip?.mime ?? '',
          hostDragging: host?.classList.contains('xap-drag-in-progress') ?? false,
          indicator: document.querySelector('file-drop-indicator')?.textContent?.trim() ?? '',
          pending: sessionStorage.getItem('aidn:pending-upload'),
        };
      });
      if (data.chips !== 1) throw new Error(`gemini: chip 数量 ${data.chips}`);
      if (data.fieldDrops !== 1) throw new Error(`gemini: 内层 drop 次数 ${data.fieldDrops}`);
      if (data.dropTargets.some((t) => !String(t).includes('text-input-field'))) {
        throw new Error(`gemini: drop 落点不是内层 ${JSON.stringify(data.dropTargets)}`);
      }
      if (data.gap <= 0) throw new Error(`gemini: dragenter→drop 是同步的 (${data.gap}ms)`);
      const [x, y] = data.point;
      if (x < data.rect.left || x > data.rect.right || y < data.rect.top || y > data.rect.bottom) {
        throw new Error(`gemini: drop 坐标不在输入区内 (${x},${y})`);
      }
      if (data.mime !== '') throw new Error(`gemini: 期望空 type，实际 ${JSON.stringify(data.mime)}`);
      if (data.hostDragging) throw new Error('gemini: 拖拽态未清理');
      if (data.indicator) throw new Error('gemini: 遮罩未清理');
      return { chips: 1, mime: data.mime, pending: data.pending };
    },
  },
  {
    id: 'doubao',
    pattern: 'https://www.doubao.com/**',
    origin: 'https://www.doubao.com',
    conversation: 'doubao-chat-sample.html',
    fresh: 'doubao-new.html',
    freshPath: '/chat/',
    sourceUrl: 'https://www.doubao.com/chat/63311711316681986',
    assert: async () => {
      await page.waitForFunction(
        () => {
          const input = document.querySelector('#input-engine-container input[type="file"]');
          return Boolean(input && input.files && input.files.length === 1);
        },
        { timeout: 15000 },
      );
      return page.evaluate(() => {
        const input = document.querySelector('#input-engine-container input[type="file"]');
        return { files: input?.files?.length ?? 0, pending: sessionStorage.getItem('aidn:pending-upload') };
      });
    },
  },
];

for (const site of routes) {
  const conversation = read(site.conversation);
  const fresh = site.id === 'gemini' ? withGeminiDropZone(read(site.fresh)) : read(site.fresh);

  await page.route(site.pattern, (route) => {
    const url = new URL(route.request().url());
    const isFresh =
      site.id === 'deepseek'
        ? url.pathname === '/'
        : site.id === 'gemini'
          ? url.pathname === '/app'
          : url.pathname === '/chat' || url.pathname === '/chat/';
    const body = isFresh ? fresh : conversation;
    return route.fulfill({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: body.replace('<head>', `<head><base href="${site.origin}/">`),
    });
  });

  await page.goto(site.sourceUrl, { waitUntil: 'domcontentloaded' });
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
    [...(dialog?.querySelectorAll('.aidn-dialog__foot button') ?? [])]
      .find((btn) => btn.textContent?.includes('新开对话并挂载文件'))
      ?.click();
  });

  // 站点按钮可能不生效，扩展会整页跳转到新对话 URL；等 URL + 面板
  await page.waitForFunction(
    (freshPath) => new URL(location.href).pathname === freshPath,
    site.freshPath,
    { timeout: 25000 },
  );
  await waitForPanel(page);
  const state = await site.assert();

  if ('files' in state && state.files !== 1) throw new Error(`${site.id}: 输入框没有附件`);
  if ('chips' in state && state.chips < 1) throw new Error(`${site.id}: 没有附件 chip`);
  if (state.pending !== null) throw new Error(`${site.id}: 挂载成功后仍残留 pending`);

  await page.screenshot({ path: `${OUT}/${site.id}.png` });
  console.log(`PASS ${site.id}: 新对话挂载`, JSON.stringify(state));
}

if (downloads !== 0) throw new Error(`不应触发下载，实际 ${downloads}`);
console.log('attach-site scenarios done');
await context.close();
